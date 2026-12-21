package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/time/rate"
)

type client struct {
	out   chan message
	ended chan struct{}
	stop  context.CancelFunc
}

type message struct {
	data     []byte
	deadline time.Time
}

// Disconnect a stalled peer instead of replaying old motion commands.
func (c *client) send(b []byte) {
	select {
	case c.out <- message{b, time.Now().Add(300 * time.Millisecond)}:
	default:
		log.Print("Control transport closed: peer queue full")
		c.stop()
	}
}

func (c *client) presence(online bool) {
	if online {
		c.send([]byte(`{"type":"presence","online":true}`))
	} else {
		c.send([]byte(`{"type":"presence","online":false}`))
	}
}

func (c *client) ping(ctx context.Context, conn *websocket.Conn) {
	defer c.stop()
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			ping, cancel := context.WithTimeout(ctx, 2*time.Second)
			err := conn.Ping(ping)
			cancel()
			if err != nil {
				if ctx.Err() == nil {
					log.Print("Control transport closed: no ping reply")
				}
				return
			}
		}
	}
}

func (c *client) write(ctx context.Context, conn *websocket.Conn) {
	defer c.stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-c.ended:
			conn.Close(websocket.StatusNormalClosure, "Meeting ended")
			return
		case msg := <-c.out:
			// End the session before processing any queued movement.
			select {
			case <-c.ended:
				conn.Close(websocket.StatusNormalClosure, "Meeting ended")
				return
			default:
			}
			if time.Now().After(msg.deadline) {
				log.Print("Control transport closed: frame expired")
				return
			}
			send, cancel := context.WithDeadline(ctx, msg.deadline)
			err := conn.Write(send, websocket.MessageText, msg.data)
			if send.Err() == context.DeadlineExceeded {
				log.Print("Control transport closed: write deadline")
			}
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func authenticate(conn *websocket.Conn, ctx context.Context, key string) bool {
	timeout, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	var auth struct{ Type, Token string }
	kind, data, err := conn.Read(timeout)
	return err == nil && kind == websocket.MessageText && json.Unmarshal(data, &auth) == nil && auth.Type == "auth" && equal(auth.Token, key)
}

// Only the relay announces peer presence. Decode the exact lowercase key
// that the controller uses, even for JSON with similarly spelled keys.
func validMessage(data []byte) bool {
	var message map[string]json.RawMessage
	var kind string
	if json.Unmarshal(data, &message) != nil || json.Unmarshal(message["type"], &kind) != nil {
		return false
	}
	return kind != "" && kind != "auth" && kind != "presence"
}

func (s *relay) control(w http.ResponseWriter, r *http.Request) {
	m := s.lookup(r)
	if m == nil {
		fail(w, 404, "Meeting ended")
		return
	}

	slot, peer, key := &m.operator, &m.device, m.keys.Operator
	switch r.PathValue("role") {
	case "device":
		slot, peer, key = &m.device, &m.operator, m.keys.Device
	case "operator":
	default:
		fail(w, 404, "Unknown role")
		return
	}

	// routes checks the complete origin, including the desktop app scheme.
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(16 << 10)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if !authenticate(conn, ctx, key) {
		conn.Close(websocket.StatusPolicyViolation, "Invalid control credential")
		return
	}

	c := &client{out: make(chan message, 12), ended: make(chan struct{}), stop: cancel}
	m.mu.Lock()
	if m.closed || *slot != nil {
		m.mu.Unlock()
		conn.Close(websocket.StatusPolicyViolation, "Control role unavailable")
		return
	}
	*slot = c
	c.presence(*peer != nil)
	if *peer != nil {
		(*peer).presence(true)
	}
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if *slot != c {
			return
		}
		*slot = nil
		if *peer != nil {
			(*peer).presence(false)
		}
	}()

	go c.ping(ctx, conn)
	go c.write(ctx, conn)
	limit := rate.NewLimiter(120, 50)
	for {
		kind, data, err := conn.Read(ctx)
		if err != nil {
			return
		}

		if kind != websocket.MessageText || !limit.Allow() || !validMessage(data) {
			log.Print("Control transport closed: invalid frame or rate")
			conn.Close(websocket.StatusPolicyViolation, "Invalid control frame or rate")
			return
		}

		m.mu.Lock()
		if *slot == c && *peer != nil {
			(*peer).send(data)
		}
		m.mu.Unlock()
	}
}
