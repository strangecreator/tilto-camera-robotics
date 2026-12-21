package main

import (
	"io"
	"log"
	"net/http"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func (s *relay) camera(w http.ResponseWriter, r *http.Request) {
	m := s.lookup(r)
	if m == nil {
		fail(w, 404, "Meeting ended")
		return
	}

	write := r.Method == http.MethodPost
	key := m.keys.View
	if write {
		key = m.keys.Publish
	}
	if !authorized(r, key) {
		fail(w, 403, "Invalid media credential")
		return
	}

	if write {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 128))
		input, ok := fields(data)
		off := string(input["off"])
		if err != nil || !ok || len(input) != 1 || (off != "true" && off != "false") {
			fail(w, 400, "Expected a boolean camera setting")
			return
		}
		m.switchCamera(off == "true")
	}

	m.mu.Lock()
	off := m.cameraOff
	m.mu.Unlock()
	jsonResponse(w, 200, map[string]bool{"off": off})
}

func (m *room) switchCamera(off bool) {
	// Serialize transitions with video writes without holding the room lock during network I/O.
	m.videoGate.Lock()
	m.mu.Lock()
	changed := m.cameraOff != off
	var request *publication
	if changed {
		m.cameraOff = off
		m.awaitingVideo = true
		m.setMediaPausedLocked(true)
		if !off && m.source != nil && m.source.video != nil {
			request = m.source
		}
	}
	m.mu.Unlock()
	m.videoGate.Unlock()

	if changed {
		log.Printf("Media room=%s role=publisher event=camera off=%t", m.trace, off)
	}
	if request != nil {
		request.requestKeyframe()
	}
}

func (m *room) sendVideo(p *publication, packet *rtp.Packet) error {
	m.videoGate.Lock()
	defer m.videoGate.Unlock()
	if m.cameraOff {
		return nil
	}

	err := p.video.WriteRTP(packet)
	if m.awaitingVideo && err == nil && packet.Marker && len(packet.Payload) > 0 {
		// Restore presence only after forwarding a complete frame boundary from the current publisher.
		m.mu.Lock()
		if m.source == p {
			m.awaitingVideo = false
			m.setMediaPausedLocked(p.pc.ConnectionState() != webrtc.PeerConnectionStateConnected)
		}
		m.mu.Unlock()
	}
	return err
}
