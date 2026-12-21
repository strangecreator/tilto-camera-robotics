package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func testPeer(t *testing.T) *webrtc.PeerConnection {
	var se webrtc.SettingEngine
	se.SetIncludeLoopbackCandidate(true)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	pc, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
	check(t, err)
	t.Cleanup(func() { pc.Close() })
	return pc
}

func offerJSON(t *testing.T, pc *webrtc.PeerConnection) []byte {
	t.Helper()
	gather := webrtc.GatheringCompletePromise(pc)
	offer, err := pc.CreateOffer(nil)
	check(t, err)
	check(t, pc.SetLocalDescription(offer))

	select {
	case <-gather:
	case <-time.After(5 * time.Second):
		t.Fatal("ICE gathering stalled")
	}
	body, err := json.Marshal(pc.LocalDescription())
	check(t, err)
	return body
}

func accept(t *testing.T, pc *webrtc.PeerConnection, reply []byte) {
	t.Helper()
	var answer webrtc.SessionDescription
	check(t, json.Unmarshal(reply, &answer))
	if strings.Contains(answer.SDP, "video-orientation") {
		t.Fatal("rotation must be applied on capture")
	}
	check(t, pc.SetRemoteDescription(answer))
}

func testReceiver(t *testing.T) (*webrtc.PeerConnection, <-chan webrtc.RTPCodecType) {
	t.Helper()
	pc := testPeer(t)
	ready := make(chan webrtc.RTPCodecType, 2)
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		packet, _, err := track.ReadRTP()
		if err == nil && len(packet.Payload) == 4 && packet.Payload[3] == 42 {
			ready <- track.Kind()
		}
	})
	for _, media := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio} {
		_, err := pc.AddTransceiverFromKind(media, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly})
		check(t, err)
	}
	return pc, ready
}

func waitUntil(t *testing.T, ready func() bool) {
	t.Helper()
	until := time.Now().Add(5 * time.Second)
	for !ready() {
		if time.Now().After(until) {
			t.Fatal("timed out")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestWebRTC(t *testing.T) {
	s, url := fixture(t, config{maxViews: 2})
	keys := createTest(t, url, "")
	base := url + "/stream/v1/" + keys.ID
	s.mu.Lock()
	meeting := s.rooms[keys.ID]
	s.mu.Unlock()

	device, grant := pairBoard(t, url, keys)
	operator := connect(t, url+"/control/v1/"+keys.ID+"/operator", grant, keys.View)
	online := `{"type":"presence","online":true}`
	offline := `{"type":"presence","online":false}`
	expect(t, operator, offline)

	viewer, received := testReceiver(t)
	offer := offerJSON(t, viewer)
	request(t, "POST", base+"/subscribe", keys.View, offer, 409)

	source := testPeer(t)
	vp8 := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}
	camera, err := webrtc.NewTrackLocalStaticRTP(vp8, "camera", "source")
	check(t, err)
	microphone, err := webrtc.NewTrackLocalStaticRTP(opus, "mic", "source")
	check(t, err)
	for _, track := range []*webrtc.TrackLocalStaticRTP{camera, microphone} {
		_, err = source.AddTrack(track)
		check(t, err)
	}

	body := offerJSON(t, source)
	accept(t, source, request(t, "POST", base+"/publish", keys.Publish, body, 200))
	request(t, "POST", base+"/publish", keys.Publish, body, 409)

	// Even a connected camera with a known codec may have sent just a fragment.
	waitUntil(t, func() bool { return source.ConnectionState() == webrtc.PeerConnectionStateConnected })
	var seq uint16
	waitUntil(t, func() bool {
		seq++
		check(t, camera.WriteRTP(&rtp.Packet{
			Header:  rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: 900},
			Payload: []byte{0x10, 0, 9, 42},
		}))
		meeting.mu.Lock()
		defer meeting.mu.Unlock()
		if !meeting.mediaPaused {
			t.Fatal("Control resumed on a partial video frame")
		}
		return meeting.source != nil && meeting.source.video != nil
	})

	// Deliver known RTP payloads and simulate a microphone unmuted after both subscribers arrive.
	unmute := make(chan struct{})
	done := make(chan struct{})
	stop := make(chan struct{})
	defer func() { close(stop); <-done }()
	go func() {
		ticker := time.NewTicker(20 * time.Millisecond)
		defer ticker.Stop()
		defer close(done)
		for n := uint32(seq) + 1; ; n++ {
			select {
			case <-stop:
				return
			case <-ticker.C:
			}
			h := rtp.Header{Version: 2, Marker: true, SequenceNumber: uint16(n), Timestamp: n * 1800}
			camera.WriteRTP(&rtp.Packet{Header: h, Payload: []byte{0x10, 0, 9, 42}})
			select {
			case <-unmute:
				h.Timestamp = n * 960
				microphone.WriteRTP(&rtp.Packet{Header: h, Payload: []byte{0xf8, 0xff, 0xfe, 42}})
			default:
			}
		}
	}()

	waitUntil(t, func() bool {
		meeting.mu.Lock()
		defer meeting.mu.Unlock()
		return !meeting.mediaPaused
	})

	accept(t, viewer, request(t, "POST", base+"/subscribe", keys.View, offer, 200))
	other, otherReceived := testReceiver(t)
	accept(t, other, request(t, "POST", base+"/subscribe", keys.View, offerJSON(t, other), 200))
	request(t, "POST", base+"/subscribe", keys.View, offer, 429)

	await := func(events <-chan webrtc.RTPCodecType, kind webrtc.RTPCodecType) {
		t.Helper()
		select {
		case got := <-events:
			if got != kind {
				t.Fatalf("expected %v, got %v", kind, got)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("no %v packets", kind)
		}
	}
	await(received, webrtc.RTPCodecTypeVideo)
	await(otherReceived, webrtc.RTPCodecTypeVideo)
	close(unmute)
	await(received, webrtc.RTPCodecTypeAudio)
	await(otherReceived, webrtc.RTPCodecTypeAudio)

	check(t, viewer.Close())
	waitUntil(t, func() bool {
		meeting.mu.Lock()
		defer meeting.mu.Unlock()
		return len(meeting.viewers) == 1
	})

	replaced, next := testReceiver(t)
	accept(t, replaced, request(t, "POST", base+"/subscribe", keys.View, offerJSON(t, replaced), 200))
	waitUntil(t, func() bool { return len(next) == 2 })

	expect(t, device, online)
	expect(t, operator, online)

	meeting.mu.Lock()
	previous := meeting.source.pc
	meeting.mu.Unlock()
	check(t, source.Close())
	expectClose(t, operator, 1011, "Camera reconnecting")
	expect(t, device, offline)
	request(t, "POST", base+"/subscribe", keys.View, offer, 409)

	// Operator may reconnect before the camera. It must see the gateway
	// offline until a new connection starts sending video.
	rejoined := connect(t, url+"/control/v1/"+keys.ID+"/operator", grant, keys.View)
	expect(t, rejoined, offline)
	replacement := testPeer(t)
	_, err = replacement.AddTrack(camera)
	check(t, err)
	accept(t, replacement, request(t, "POST", base+"/publish", keys.Publish, offerJSON(t, replacement), 200))
	meeting.detach(previous)
	expect(t, device, online)
	expect(t, rejoined, online)

	back, first := testReceiver(t)
	accept(t, back, request(t, "POST", base+"/subscribe", keys.View, offerJSON(t, back), 200))
	await(first, webrtc.RTPCodecTypeVideo)

	request(t, "DELETE", url+"/meetings/v1/"+keys.ID, keys.Publish, nil, 204)
	expect(t, device, "")
	expect(t, rejoined, "")
}

func TestPublicICE(t *testing.T) {
	const publicIP = "203.0.113.42"
	_, url := fixture(t, config{publicIP: publicIP, tcpAddr: ":0"})
	keys := createTest(t, url, "")
	source := testPeer(t)
	_, err := source.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
	check(t, err)
	var reply webrtc.SessionDescription
	data := request(t, "POST", url+"/stream/v1/"+keys.ID+"/publish", keys.Publish, offerJSON(t, source), 200)
	check(t, json.Unmarshal(data, &reply))
	ice := map[string]bool{}
	for _, line := range strings.Split(reply.SDP, "\r\n") {
		if !strings.HasPrefix(line, "a=candidate:") {
			continue
		}
		values := strings.Fields(line)
		if values[4] != publicIP {
			t.Fatalf("expected public IP, got %s", line)
		}
		ice[strings.ToLower(values[2])] = true
	}
	if !ice["udp"] || !ice["tcp"] {
		t.Fatalf("incomplete set of candidates %v", ice)
	}
}

func TestHandshakeDeadline(t *testing.T) {
	for _, state := range []webrtc.PeerConnectionState{webrtc.PeerConnectionStateNew, webrtc.PeerConnectionStateConnecting} {
		if !unfinishedOffer(state) || replaceable(state) {
			t.Fatalf("expected handshake in progress for %s", state)
		}
	}
	for _, state := range []webrtc.PeerConnectionState{webrtc.PeerConnectionStateConnected, webrtc.PeerConnectionStateDisconnected} {
		if unfinishedOffer(state) {
			t.Fatalf("handshake timeout must ignore %s", state)
		}
	}
	if replaceable(webrtc.PeerConnectionStateConnected) || !replaceable(webrtc.PeerConnectionStateDisconnected) {
		t.Fatal("allow replacement only after losing connectivity")
	}
}
