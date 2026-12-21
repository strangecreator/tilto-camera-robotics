package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/sdp/v3"
	"github.com/pion/webrtc/v4"
	"golang.org/x/time/rate"
)

var (
	errBusy    = errors.New("Publisher already connected")
	errMissing = errors.New("Waiting for camera video")
	errFull    = errors.New("Meeting viewer limit reached")
	errGone    = errors.New("Meeting ended")
	opus       = webrtc.RTPCodecCapability{
		MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2, SDPFmtpLine: "minptime=10;useinbandfec=1",
	}
)

// Each room has one publication. The camera controls its format, which
// receivers must negotiate as-is. No frames are decoded on the server.
type publication struct {
	trace        string
	pc           *webrtc.PeerConnection
	video, audio *webrtc.TrackLocalStaticRTP
	codec        webrtc.RTPCodecParameters
	ssrc         webrtc.SSRC
	keyframes    *rate.Limiter
}

func (s *relay) peer(source *publication) (*webrtc.PeerConnection, error) {
	engine := &webrtc.MediaEngine{}
	audio := webrtc.RTPCodecParameters{RTPCodecCapability: opus, PayloadType: 111}
	if err := engine.RegisterCodec(audio, webrtc.RTPCodecTypeAudio); err != nil {
		return nil, err
	}

	if source != nil && source.video != nil {
		if err := engine.RegisterCodec(source.codec, webrtc.RTPCodecTypeVideo); err != nil {
			return nil, err
		}
	} else {
		feedback := []webrtc.RTCPFeedback{{Type: "ccm", Parameter: "fir"}, {Type: "nack"}, {Type: "nack", Parameter: "pli"}}
		video := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000, RTCPFeedback: feedback}
		for i, profile := range []string{"", "42e01f", "42001f", "4d001f"} {
			if i > 0 {
				video.MimeType = webrtc.MimeTypeH264
				video.SDPFmtpLine = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=" + profile
			}
			codec := webrtc.RTPCodecParameters{RTPCodecCapability: video, PayloadType: webrtc.PayloadType(96 + i)}
			if err := engine.RegisterCodec(codec, webrtc.RTPCodecTypeVideo); err != nil {
				return nil, err
			}
		}
	}
	api := webrtc.NewAPI(webrtc.WithMediaEngine(engine), webrtc.WithSettingEngine(s.engine))
	return api.NewPeerConnection(webrtc.Configuration{})
}

func mediaRole(publish bool) string {
	if publish {
		return "publisher"
	}
	return "viewer"
}

func (m *room) forward(p *publication, remote *webrtc.TrackRemote) {
	m.mu.Lock()
	if m.source != p {
		m.mu.Unlock()
		return
	}
	local := p.audio
	if remote.Kind() == webrtc.RTPCodecTypeVideo {
		if p.video != nil {
			m.mu.Unlock()
			return
		}
		p.codec = remote.Codec()
		p.ssrc = remote.SSRC()
		p.video, _ = webrtc.NewTrackLocalStaticRTP(p.codec.RTPCodecCapability, "video", "camera")
		local = p.video
		if p.pc.ConnectionState() == webrtc.PeerConnectionStateConnected {
			m.setMediaPausedLocked(false)
		}
	}
	m.mu.Unlock()
	if local == nil {
		return
	}

	var traffic videoTraffic
	video := remote.Kind() == webrtc.RTPCodecTypeVideo
	log.Printf("Media room=%s source=%s track=%s event=start", m.trace, p.trace, remote.Kind())
	if video {
		finish := traffic.monitor(m.trace, p.trace, 5*time.Second)
		defer finish()
	}
	for {
		packet, _, err := remote.ReadRTP()
		if err != nil {
			reason := "read_failure"
			if errors.Is(err, io.EOF) {
				reason = "eof"
			}
			log.Printf("Media room=%s source=%s track=%s event=end reason=%s state=%s", m.trace, p.trace, remote.Kind(), reason, p.pc.ConnectionState())
			return
		}
		// Extension IDs are local to each leg. Pion writes fresh transport feedback.
		packet.Extension = false
		packet.Extensions = nil
		packet.ExtensionProfile = 0
		if video {
			err = m.sendVideo(p, packet)
			traffic.add(len(packet.Payload), packet.Marker, err)
		} else {
			_ = local.WriteRTP(packet)
		}
	}
}

func (p *publication) requestKeyframe() {
	if !p.keyframes.Allow() {
		return
	}
	req := &rtcp.PictureLossIndication{MediaSSRC: uint32(p.ssrc)}
	_ = p.pc.WriteRTCP([]rtcp.Packet{req})
}

func (p *publication) feedback(sender *webrtc.RTPSender, isVideo bool) {
	for {
		packets, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		if !isVideo {
			continue
		}

		for _, pkt := range packets {
			switch pkt.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				p.requestKeyframe()
			}
		}
	}
}

func (m *room) detach(pc *webrtc.PeerConnection) {
	m.mu.Lock()
	var closing []*webrtc.PeerConnection
	if m.source != nil && m.source.pc == pc {
		closing = m.clearLocked()
	} else if m.viewers[pc] {
		delete(m.viewers, pc)
		closing = append(closing, pc)
	}
	m.mu.Unlock()
	closeAll(closing)
}

func unfinishedOffer(state webrtc.PeerConnectionState) bool {
	return state == webrtc.PeerConnectionStateNew || state == webrtc.PeerConnectionStateConnecting
}

func replaceable(state webrtc.PeerConnectionState) bool {
	switch state {
	case webrtc.PeerConnectionStateDisconnected, webrtc.PeerConnectionStateClosed, webrtc.PeerConnectionStateFailed:
		return true
	}
	return false
}

func (m *room) watch(pc *webrtc.PeerConnection, p *publication, publish bool) {
	role := mediaRole(publish)
	hasVideo := p.video != nil
	started := time.Now()

	// The deadline belongs to the initial handshake only. A peer can be
	// reconnecting when this callback runs, long after the handshake finished.
	deadline := time.AfterFunc(25*time.Second, func() {
		if unfinishedOffer(pc.ConnectionState()) {
			log.Printf("Media room=%s source=%s role=%s event=handshake_timeout", m.trace, p.trace, role)
			m.detach(pc)
		}
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if !unfinishedOffer(state) {
			deadline.Stop()
		}
		log.Printf("Media room=%s source=%s role=%s state=%s elapsed=%s", m.trace, p.trace, role, state, time.Since(started).Round(time.Millisecond))
		switch state {
		case webrtc.PeerConnectionStateConnected, webrtc.PeerConnectionStateDisconnected:
			if publish {
				m.mu.Lock()
				// Pion may dispatch callbacks out of order or after a replacement.
				if m.source == p && p.video != nil {
					m.setMediaPausedLocked(pc.ConnectionState() != webrtc.PeerConnectionStateConnected)
				}
				m.mu.Unlock()
			} else if hasVideo && state == webrtc.PeerConnectionStateConnected {
				p.requestKeyframe()
			}
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			go m.detach(pc)
		}
	})
}

func (s *relay) reserve(m *room, publish, hasAudio bool) (*webrtc.PeerConnection, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.closed {
		return nil, errGone
	}
	p := m.source
	switch {
	case publish && p != nil:
		if !replaceable(p.pc.ConnectionState()) {
			return nil, errBusy
		}
		log.Printf("Media room=%s source=%s role=publisher event=replace state=%s", m.trace, p.trace, p.pc.ConnectionState())
		// Only a valid publisher token reaches reserve. Clear under the lock so
		// late callbacks from the old peer cannot remove the replacement.
		closing := m.clearLocked()
		go closeAll(closing)
		p = nil
	case !publish && p == nil:
		return nil, errMissing
	case !publish && p.video == nil && (!m.cameraOff || !hasAudio || p.audio == nil):
		return nil, errMissing
	case !publish && len(m.viewers) >= s.cfg.maxViews:
		return nil, errFull
	}

	pc, err := s.peer(p)
	if err != nil {
		return nil, err
	}

	if publish {
		p = &publication{trace: token(6), pc: pc, keyframes: rate.NewLimiter(3, 2)}
		// A muted microphone may start sending only after the viewer has joined.
		if hasAudio {
			p.audio, _ = webrtc.NewTrackLocalStaticRTP(opus, "audio", "camera")
		}
		m.source = p
		pc.OnTrack(func(t *webrtc.TrackRemote, _ *webrtc.RTPReceiver) { m.forward(p, t) })
	} else {
		for _, track := range []*webrtc.TrackLocalStaticRTP{p.video, p.audio} {
			if track == nil || (!hasAudio && track == p.audio) {
				continue
			}
			sender, err := pc.AddTrack(track)
			if err != nil {
				pc.Close()
				return nil, err
			}
			go p.feedback(sender, track == p.video)
		}
		m.viewers[pc] = true
	}

	m.watch(pc, p, publish)
	return pc, nil
}

func answer(ctx context.Context, pc *webrtc.PeerConnection, offer webrtc.SessionDescription, publish bool) (*webrtc.SessionDescription, error) {
	if err := pc.SetRemoteDescription(offer); err != nil {
		return nil, err
	}
	// After a publisher reconnects with its camera off, the first packet has yet to select a codec.
	// Signal an inactive video section so this audio-only subscriber can rejoin when the camera starts.
	if !publish {
		for _, t := range pc.GetTransceivers() {
			if t.Kind() == webrtc.RTPCodecTypeVideo && t.Sender() == nil {
				if err := t.Stop(); err != nil {
					return nil, err
				}
			}
		}
	}

	desc, err := pc.CreateAnswer(nil)
	if err != nil {
		return nil, err
	}

	gathered := webrtc.GatheringCompletePromise(pc)
	if err = pc.SetLocalDescription(desc); err != nil {
		return nil, err
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-gathered:
		local := pc.LocalDescription()
		if local == nil || !strings.Contains(local.SDP, "a=candidate:") || strings.Contains(local.SDP, "m=video 0 ") {
			return nil, errors.New("no usable video candidate")
		}
		return local, nil
	}
}

func parseOffer(body io.Reader) (webrtc.SessionDescription, bool, error) {
	var offer webrtc.SessionDescription
	data, err := io.ReadAll(body)
	if err != nil {
		return offer, false, err
	}
	if err = json.Unmarshal(data, &offer); err != nil {
		return offer, false, err
	}

	var desc sdp.SessionDescription
	if err = desc.UnmarshalString(offer.SDP); err != nil {
		return offer, false, err
	}
	var video, audio int
	for _, section := range desc.MediaDescriptions {
		switch section.MediaName.Media {
		case "video":
			video++
		case "audio":
			audio++
		default:
			return offer, false, errors.New("unsupported media")
		}
	}
	if offer.Type != webrtc.SDPTypeOffer || video != 1 || audio > 1 {
		return offer, false, errors.New("expected one camera")
	}
	return offer, audio == 1, nil
}

func (s *relay) mediaRoom(w http.ResponseWriter, r *http.Request) *room {
	m := s.lookup(r)
	if m == nil {
		fail(w, 404, "Meeting ended")
		return nil
	}

	role := r.PathValue("role")
	publish := role == "publish"
	key := m.keys.View
	if publish {
		key = m.keys.Publish
	} else if role != "subscribe" {
		fail(w, 404, "Unknown role")
		return nil
	}
	if !authorized(r, key) {
		fail(w, 403, "Invalid media credential")
		return nil
	}
	return m
}

func (s *relay) negotiate(w http.ResponseWriter, r *http.Request) {
	m := s.mediaRoom(w, r)
	if m == nil {
		return
	}
	publish := r.PathValue("role") == "publish"
	reject := func(status int, reason, message string) {
		log.Printf("Media room=%s role=%s event=negotiation_failed status=%d reason=%s", m.trace, mediaRole(publish), status, reason)
		fail(w, status, message)
	}

	offer, hasAudio, err := parseOffer(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		reject(400, "invalid_offer", "Invalid camera offer")
		return
	}

	pc, err := s.reserve(m, publish, hasAudio)
	switch err {
	case nil:
	case errFull:
		reject(429, "viewer_limit", err.Error())
		return
	case errBusy:
		reject(409, "publisher_busy", err.Error())
		return
	case errMissing:
		reject(409, "waiting_for_camera", err.Error())
		return
	case errGone:
		reject(404, "meeting_ended", err.Error())
		return
	default:
		reject(500, "prepare_session", "Could not prepare session")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	desc, err := answer(ctx, pc, offer, publish)
	if err != nil {
		m.detach(pc)
		reason := "answer_failed"
		if errors.Is(err, context.DeadlineExceeded) {
			reason = "answer_timeout"
		} else if errors.Is(err, context.Canceled) {
			reason = "client_cancelled"
		}
		reject(400, reason, "Offer negotiation failed. Use VP8 or H.264 video and Opus audio.")
		return
	}
	jsonResponse(w, 200, desc)
}
