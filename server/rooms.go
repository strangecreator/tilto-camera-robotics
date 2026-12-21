package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
	"golang.org/x/time/rate"
)

type credentials struct {
	ID      string `json:"id"`
	Publish string `json:"publishToken"`
	View    string `json:"viewToken"`
	Device  string `json:"deviceToken"`
}

type room struct {
	keys                credentials
	trace               string
	reports             map[string]*rate.Limiter
	mu                  sync.Mutex
	videoGate           sync.Mutex
	cameraOff           bool
	closed, mediaPaused bool
	created, idleSince  time.Time
	source              *publication
	viewers             map[*webrtc.PeerConnection]bool
	device, operator    *client
}

type relay struct {
	cfg    config
	mux    ice.UDPMux
	tcp    ice.TCPMux
	engine webrtc.SettingEngine

	mu      sync.Mutex
	rooms   map[string]*room
	creates *rate.Limiter
}

func newRelay(c config, conn net.PacketConn) (*relay, error) {
	mux := webrtc.NewICEUDPMux(nil, conn)
	engine := webrtc.SettingEngine{}
	engine.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	engine.SetLite(true)
	engine.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	engine.SetICEUDPMux(mux)
	// ICE-lite peers rely on incoming consent checks. Allow one delayed
	// browser check without declaring a transient disconnect.
	engine.SetICETimeouts(10*time.Second, 10*time.Second, 2*time.Second)
	if c.publicIP != "" {
		if net.ParseIP(c.publicIP).To4() == nil {
			mux.Close()
			return nil, net.InvalidAddrError("TILTO_PUBLIC_IP needs an IPv4 address")
		}
		err := engine.SetICEAddressRewriteRules(webrtc.ICEAddressRewriteRule{
			External:        []string{c.publicIP},
			AsCandidateType: webrtc.ICECandidateTypeHost,
			Mode:            webrtc.ICEAddressRewriteReplace,
		})
		if err != nil {
			mux.Close()
			return nil, err
		}
	} else {
		engine.SetIncludeLoopbackCandidate(true)
	}

	var tcp ice.TCPMux
	if c.tcpAddr != "" {
		listener, err := net.Listen("tcp4", c.tcpAddr)
		if err != nil {
			mux.Close()
			return nil, err
		}
		tcp = ice.NewTCPMuxDefault(ice.TCPMuxParams{
			Listener: listener, ReadBufferSize: 8192, WriteBufferSize: 1 << 20,
			FirstStunBindTimeout: 5 * time.Second, AliveDurationForConnFromStun: 5 * time.Second,
		})
		engine.SetICETCPMux(tcp)
		engine.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4, webrtc.NetworkTypeTCP4})
	}

	return &relay{cfg: c, mux: mux, tcp: tcp, engine: engine, rooms: make(map[string]*room), creates: rate.NewLimiter(1, 12)}, nil
}

func token(bytes int) string {
	data := make([]byte, bytes)
	rand.Read(data)
	return base64.RawURLEncoding.EncodeToString(data)
}

func equal(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

func authorized(r *http.Request, key string) bool {
	auth, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	return ok && equal(auth, key)
}

func jsonResponse(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}

func fail(w http.ResponseWriter, status int, msg string) {
	jsonResponse(w, status, map[string]string{"error": msg})
}

func (s *relay) create(w http.ResponseWriter, r *http.Request) {
	if s.cfg.creatorKey != "" && !authorized(r, s.cfg.creatorKey) {
		fail(w, 401, "Creator key required")
		return
	}
	if !s.creates.Allow() {
		fail(w, 429, "Too many new meetings")
		return
	}

	keys := credentials{ID: token(9), Publish: token(32), View: token(32), Device: token(32)}
	now := time.Now()
	m := &room{
		keys: keys, trace: token(8), created: now, idleSince: now, mediaPaused: true,
		viewers: make(map[*webrtc.PeerConnection]bool),
		reports: map[string]*rate.Limiter{
			"device":    rate.NewLimiter(boardReportsPerSecond, boardReportsPerSecond),
			"publish":   rate.NewLimiter(2, 8),
			"subscribe": rate.NewLimiter(rate.Limit(2*s.cfg.maxViews), 8*s.cfg.maxViews),
		},
	}

	s.mu.Lock()
	if len(s.rooms) >= s.cfg.maxRooms {
		s.mu.Unlock()
		fail(w, 503, "Meeting capacity reached")
		return
	}
	s.rooms[keys.ID] = m
	s.mu.Unlock()
	jsonResponse(w, http.StatusCreated, keys)
}

func (s *relay) lookup(r *http.Request) *room {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.rooms[r.PathValue("id")]
}

func (s *relay) end(w http.ResponseWriter, r *http.Request) {
	m := s.lookup(r)
	if m == nil {
		fail(w, 404, "Meeting ended")
		return
	}
	if !authorized(r, m.keys.Publish) {
		fail(w, 403, "Invalid publisher credential")
		return
	}

	s.remove(m)
	w.WriteHeader(204)
}

func (s *relay) remove(m *room) {
	s.mu.Lock()
	delete(s.rooms, m.keys.ID)
	s.mu.Unlock()

	m.mu.Lock()
	m.closed = true
	peers := m.clearLocked()
	m.mu.Unlock()
	closeAll(peers)
}

func (m *room) clearLocked() []*webrtc.PeerConnection {
	var peers []*webrtc.PeerConnection
	if m.source != nil {
		peers = append(peers, m.source.pc)
		m.source = nil
	}
	for pc := range m.viewers {
		peers = append(peers, pc)
	}
	clear(m.viewers)

	if m.operator != nil {
		if m.closed {
			m.operator.end(websocket.StatusNormalClosure, "Meeting ended")
		} else {
			m.operator.end(websocket.StatusInternalError, "Camera reconnecting")
		}
		m.operator = nil
	}
	if m.closed && m.device != nil {
		m.device.end(websocket.StatusNormalClosure, "Meeting ended")
		m.device = nil
	} else if !m.closed {
		// A new publisher can reuse the room. Keep the paired gateway but
		// invalidate operator input before disconnecting the viewer sockets.
		m.setMediaPausedLocked(true)
	}
	m.idleSince = time.Now()
	return peers
}

func closeAll(peers []*webrtc.PeerConnection) {
	for _, pc := range peers {
		pc.Close()
	}
}

func (s *relay) collect(now time.Time) {
	var expired []*room
	s.mu.Lock()
	for _, m := range s.rooms {
		m.mu.Lock()
		if now.Sub(m.created) > 12*time.Hour || (m.source == nil && now.Sub(m.idleSince) > 2*time.Minute) {
			m.closed = true
			expired = append(expired, m)
		}
		m.mu.Unlock()
	}
	s.mu.Unlock()
	for _, m := range expired {
		s.remove(m)
	}
}

func (s *relay) sweep(ctx context.Context) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			s.collect(now)
		}
	}
}

func (s *relay) close() {
	s.collect(time.Now().Add(24 * time.Hour))
	s.mux.Close()
	if s.tcp != nil {
		s.tcp.Close()
	}
}
