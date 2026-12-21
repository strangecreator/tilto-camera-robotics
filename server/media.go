package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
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

	if source != nil {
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
	}
	m.mu.Unlock()
	if local == nil {
		return
	}

	for {
		packet, _, err := remote.ReadRTP()
		if err != nil {
			return
		}
		// Extension IDs are local to each leg. Pion writes fresh transport feedback.
		packet.Extension = false
		packet.Extensions = nil
		packet.ExtensionProfile = 0
		_ = local.WriteRTP(packet)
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

func (s *relay) reserve(m *room, publish, hasAudio bool) (*webrtc.PeerConnection, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.closed {
		return nil, errGone
	}
	p := m.source
	switch {
	case publish && p != nil:
		return nil, errBusy
	case !publish && (p == nil || p.video == nil):
		return nil, errMissing
	case !publish && len(m.viewers) >= s.cfg.maxViews:
		return nil, errFull
	}

	pc, err := s.peer(p)
	if err != nil {
		return nil, err
	}

	if publish {
		p = &publication{pc: pc, keyframes: rate.NewLimiter(3, 2)}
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

	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			if !publish {
				p.requestKeyframe()
			}
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			go m.detach(pc)
		}
	})

	// Bound abandoned offers, including a client that never completes DTLS.
	time.AfterFunc(25*time.Second, func() {
		if pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
			m.detach(pc)
		}
	})
	return pc, nil
}

func answer(ctx context.Context, pc *webrtc.PeerConnection, offer webrtc.SessionDescription) (*webrtc.SessionDescription, error) {
	if err := pc.SetRemoteDescription(offer); err != nil {
		return nil, err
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

func (s *relay) negotiate(w http.ResponseWriter, r *http.Request) {
	m := s.lookup(r)
	if m == nil {
		fail(w, 404, "Meeting ended")
		return
	}

	role := r.PathValue("role")
	publish := role == "publish"
	key := m.keys.View
	if publish {
		key = m.keys.Publish
	} else if role != "subscribe" {
		fail(w, 404, "Unknown role")
		return
	}
	if !authorized(r, key) {
		fail(w, 403, "Invalid media credential")
		return
	}

	offer, hasAudio, err := parseOffer(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		fail(w, 400, "Invalid camera offer")
		return
	}

	pc, err := s.reserve(m, publish, hasAudio)
	switch err {
	case nil:
	case errFull:
		fail(w, 429, err.Error())
		return
	case errBusy, errMissing:
		fail(w, 409, err.Error())
		return
	case errGone:
		fail(w, 404, err.Error())
		return
	default:
		fail(w, 500, "Could not prepare session")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	desc, err := answer(ctx, pc, offer)
	if err != nil {
		m.detach(pc)
		fail(w, 400, "Offer negotiation failed. Use VP8 or H.264 video and Opus audio.")
		return
	}
	jsonResponse(w, 200, desc)
}
