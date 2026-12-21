package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/time/rate"
)

type client struct {
	room, role string
	out        chan message
	ended      chan struct{}
	stop       context.CancelFunc
	generation atomic.Uint64
}

type message struct {
	data       []byte
	deadline   time.Time
	generation uint64
}

func (c *client) event(name string) {
	log.Printf("Control room=%s role=%s event=%s", c.room, c.role, name)
}

// Disconnect a stalled peer instead of replaying old motion commands.
func (c *client) send(b []byte) {
	select {
	case c.out <- message{b, time.Now().Add(300 * time.Millisecond), c.generation.Load()}:
	default:
		c.event("queue_full")
		c.stop()
	}
}

func (c *client) presence(online bool) {
	if online {
		c.send([]byte(`{"type":"presence","online":true}`))
	} else {
		c.generation.Add(1)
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
					c.event("no_ping_reply")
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
			if msg.generation != c.generation.Load() {
				continue
			}
			if time.Now().After(msg.deadline) {
				c.event("expired")
				return
			}
			send, cancel := context.WithDeadline(ctx, msg.deadline)
			err := conn.Write(send, websocket.MessageText, msg.data)
			if send.Err() == context.DeadlineExceeded {
				c.event("write_deadline")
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
func controlFrame(data []byte) []byte {
	var message map[string]json.RawMessage
	var kind string
	if json.Unmarshal(data, &message) != nil || json.Unmarshal(message["type"], &kind) != nil {
		return nil
	}
	if kind == "" || kind == "auth" || kind == "presence" {
		return nil
	}

	// Older clients may send 1.5×. Keep the control session alive at 1×.
	if raw, ok := message["speed"]; ok && kind == "input" {
		var speed float64
		if json.Unmarshal(raw, &speed) != nil || speed < 0.1 {
			if string(message["action"]) != `"stop"` {
				return nil
			}
			return []byte(`{"type":"input","action":"stop"}`)
		}
		if speed > 1 {
			message["speed"] = json.RawMessage("1")
			capped, _ := json.Marshal(message)
			return capped
		}
	}
	return data
}

func (m *room) setMediaPausedLocked(paused bool) {
	// A connected publisher can have a stopped camera and a working microphone.
	paused = paused || m.cameraOff || m.awaitingVideo
	if m.mediaPaused == paused {
		return
	}
	m.mediaPaused = paused
	if m.device != nil {
		m.device.presence(!paused && m.operator != nil)
	}
	if m.operator != nil {
		m.operator.presence(!paused && m.device != nil)
	}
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

	c := &client{room: m.trace, role: r.PathValue("role"), out: make(chan message, 12), ended: make(chan struct{}), stop: cancel}
	m.mu.Lock()
	if m.closed || *slot != nil {
		m.mu.Unlock()
		conn.Close(websocket.StatusPolicyViolation, "Control role unavailable")
		return
	}
	*slot = c
	c.presence(*peer != nil && !m.mediaPaused)
	if *peer != nil && !m.mediaPaused {
		(*peer).presence(true)
	}
	m.mu.Unlock()

	c.event("open")
	defer c.event("close")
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

		if data = controlFrame(data); kind != websocket.MessageText || !limit.Allow() || data == nil {
			c.event("invalid_input")
			conn.Close(websocket.StatusPolicyViolation, "Invalid control frame or rate")
			return
		}

		m.mu.Lock()
		if *slot == c && *peer != nil && !m.mediaPaused {
			(*peer).send(data)
		}
		m.mu.Unlock()
	}
}
