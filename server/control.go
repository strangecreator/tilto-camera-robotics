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
	room, role    string
	operatorToken string
	timing        *controlTiming
	out           chan message
	ended         chan websocket.CloseError
	stop          context.CancelFunc
	generation    atomic.Uint64
}

type message struct {
	data       []byte
	deadline   time.Time
	generation uint64
}

// Called once while removing the client from its room. The writer handles the handshake outside the room lock.
func (c *client) end(code websocket.StatusCode, reason string) {
	c.ended <- websocket.CloseError{Code: code, Reason: reason}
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
	if c.timing != nil {
		c.timing.presence(online, time.Now())
	}
	if online {
		c.send([]byte(`{"type":"presence","online":true}`))
	} else {
		c.generation.Add(1)
		c.send([]byte(`{"type":"presence","online":false}`))
	}
}

func (c *client) ping(ctx context.Context, conn *websocket.Conn, m *room) {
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
			if c.timing != nil {
				m.reportControl(c, false)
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
		case end := <-c.ended:
			conn.Close(end.Code, end.Reason)
			return
		case msg := <-c.out:
			// End the session before processing any queued movement.
			select {
			case end := <-c.ended:
				conn.Close(end.Code, end.Reason)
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

func (m *room) readCredential(ctx context.Context, conn *websocket.Conn, role string) string {
	timeout, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	kind, data, err := conn.Read(timeout)
	if err != nil || kind != websocket.MessageText {
		return ""
	}

	auth, ok := fields(data)
	var token string
	if !ok || string(auth["type"]) != `"auth"` || json.Unmarshal(auth["token"], &token) != nil {
		return ""
	}

	// Operators need the meeting code and the control code for the same room.
	if role == "operator" {
		var view string
		if len(auth) != 3 || json.Unmarshal(auth["viewToken"], &view) != nil || !equal(view, m.keys.View) {
			return ""
		}
	} else if len(auth) != 2 {
		return ""
	}
	return token
}

// The device socket owns the only operator credential. Validate it and reserve the slot under one lock
// so a handshake started before a board reconnect cannot enter the replacement session.
func (m *room) attachControl(c *client, key string) string {
	m.mu.Lock()
	defer m.mu.Unlock()

	if key == "" {
		return "Invalid control credential"
	}

	if c.role == "device" {
		if !equal(key, m.keys.Device) {
			return "Invalid control credential"
		}
		if m.closed || m.device != nil {
			return "Control role unavailable"
		}

		c.operatorToken = token(32)
		m.device = c
		c.presence(false)
		return ""
	}

	if m.device == nil || !equal(key, m.device.operatorToken) {
		return "Invalid control credential"
	}
	if m.closed || m.operator != nil {
		return "Control role unavailable"
	}

	m.operator = c
	c.timing = &controlTiming{since: time.Now()}
	c.presence(!m.mediaPaused)
	if !m.mediaPaused {
		m.device.presence(true)
	}
	return ""
}

func (m *room) detachControl(c *client) {
	m.mu.Lock()
	defer m.mu.Unlock()

	switch c {
	case m.device:
		m.device = nil
		if m.operator != nil {
			m.operator.end(websocket.StatusPolicyViolation, "Board disconnected")
			m.operator = nil
		}
	case m.operator:
		m.operator = nil
		if m.device != nil {
			m.device.presence(false)
		}
	}
}

// Send the private grant directly to this device before the presence queue can start.
// Presence resets invalidate queued motor commands independently of the pairing grant.
func (c *client) grant(ctx context.Context, conn *websocket.Conn) error {
	timeout, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	data, _ := json.Marshal(map[string]string{"type": "paired", "token": c.operatorToken})
	return conn.Write(timeout, websocket.MessageText, data)
}

// Pairing and presence messages originate only at the relay.
func controlFrame(data []byte) ([]byte, map[string]json.RawMessage) {
	message, ok := fields(data)
	var kind string
	if !ok || json.Unmarshal(message["type"], &kind) != nil {
		return nil, nil
	}
	if kind == "" || kind == "auth" || kind == "presence" || kind == "paired" {
		return nil, nil
	}

	// Older clients may send 1.5×. Keep the control session alive at 1×.
	if raw, ok := message["speed"]; ok && kind == "input" {
		var speed float64
		if json.Unmarshal(raw, &speed) != nil || speed < 0.1 {
			if string(message["action"]) != `"stop"` {
				return nil, nil
			}
			return []byte(`{"type":"input","action":"stop"}`), message
		}
		if speed > 1 {
			message["speed"] = json.RawMessage("1")
			capped, _ := json.Marshal(message)
			return capped, message
		}
	}
	return data, message
}

func (m *room) setMediaPausedLocked(paused bool) {
	// A connected publisher can have a stopped camera and a working microphone.
	paused = paused || m.cameraOff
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

	slot, peer := &m.operator, &m.device
	switch r.PathValue("role") {
	case "device":
		slot, peer = &m.device, &m.operator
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
	c := &client{
		room: m.trace, role: r.PathValue("role"), stop: cancel,
		out: make(chan message, 12), ended: make(chan websocket.CloseError, 1),
	}
	c.event("auth_start")
	if reason := m.attachControl(c, m.readCredential(ctx, conn, c.role)); reason != "" {
		if reason == "Control role unavailable" {
			c.event("role_unavailable")
		} else {
			c.event("auth_rejected")
		}
		conn.Close(websocket.StatusPolicyViolation, reason)
		return
	}

	c.event("open")
	defer c.event("close")
	if c.role == "device" {
		defer c.event("revoked")
	} else {
		defer m.reportControl(c, true)
	}
	defer m.detachControl(c)

	if c.role == "device" {
		if err := c.grant(ctx, conn); err != nil {
			c.event("pair_failed")
			return
		}
		c.event("paired")
	}

	go c.ping(ctx, conn, m)
	go c.write(ctx, conn)
	limit := rate.NewLimiter(120, 50)
	for {
		kind, data, err := conn.Read(ctx)
		if err != nil {
			return
		}

		data, message := controlFrame(data)
		if kind != websocket.MessageText || !limit.Allow() || data == nil {
			c.event("invalid_input")
			// Revoke access before waiting for a misbehaving peer to acknowledge the close.
			m.detachControl(c)
			conn.Close(websocket.StatusPolicyViolation, "Invalid control frame or rate")
			return
		}

		m.mu.Lock()
		if *slot == c && *peer != nil && !m.mediaPaused {
			(*peer).send(data)
			m.operator.timing.add(c == m.device, message, time.Now())
		}
		m.mu.Unlock()
	}
}
