package main

import (
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func TestCameraState(t *testing.T) {
	_, url := fixture(t, config{})
	keys := createTest(t, url, "")
	endpoint := url + "/stream/v1/" + keys.ID + "/camera"
	_, grant := pairBoard(t, url, keys)

	for _, token := range []string{"", keys.Publish, grant, keys.Device} {
		request(t, "GET", endpoint, token, nil, 403)
	}
	for _, token := range []string{"", keys.View, grant, keys.Device} {
		request(t, "POST", endpoint, token, []byte(`{"off":true}`), 403)
	}
	for _, body := range []string{
		`{}`, `{"off":null}`, `{"off":0}`, `{"off":"true"}`, `{"off":true}{}`, `{"off":true,"off":false}`,
		`{"off":true,"extra":false}`, `{"off":true}` + strings.Repeat(" ", 128),
	} {
		request(t, "POST", endpoint, keys.Publish, []byte(body), 400)
	}

	read := func(want string) {
		t.Helper()
		if got := strings.TrimSpace(string(request(t, "GET", endpoint, keys.View, nil, 200))); got != want {
			t.Fatalf("Expected %s, got %s", want, got)
		}
	}

	read(`{"off":false}`)
	for _, body := range []string{`{"off":true}`, `{"off":true}`, `{"off":false}`} {
		if got := strings.TrimSpace(string(request(t, "POST", endpoint, keys.Publish, []byte(body), 200))); got != body {
			t.Fatalf("Expected %s, got %s", body, got)
		}
		read(body)
	}

	request(t, "DELETE", url+"/meetings/v1/"+keys.ID, keys.Publish, nil, 204)
	request(t, "GET", endpoint, keys.View, nil, 404)
	request(t, "POST", endpoint, keys.Publish, []byte(`{"off":false}`), 404)
}

func TestCameraOffKeepsAudio(t *testing.T) {
	s, url := fixture(t, config{})
	keys := createTest(t, url, "")
	base := url + "/stream/v1/" + keys.ID
	controls := url + "/control/v1/" + keys.ID
	s.mu.Lock()
	m := s.rooms[keys.ID]
	s.mu.Unlock()

	online := `{"type":"presence","online":true}`
	offline := `{"type":"presence","online":false}`
	device, grant := pairBoard(t, url, keys)
	operator := connect(t, controls+"/operator", grant, keys.View)
	expect(t, operator, offline)

	// Commands issued before a complete frame or during a camera pause must never reach the board.
	sendInput := func(sequence string) string {
		t.Helper()
		data := `{"type":"input","seq":` + sequence + `}`
		check(t, operator.Write(t.Context(), websocket.MessageText, []byte(data)))
		return data
	}
	sendInput("1")

	off := func() {
		t.Helper()
		request(t, "POST", base+"/camera", keys.Publish, []byte(`{"off":true}`), 200)
	}
	on := func() {
		t.Helper()
		request(t, "POST", base+"/camera", keys.Publish, []byte(`{"off":false}`), 200)
		m.mu.Lock()
		defer m.mu.Unlock()
		if !m.mediaPaused {
			t.Fatal("Control resumed before the first frame")
		}
	}

	// A publisher returning with the camera off has reserved video but sent no video RTP.
	off()
	source := testPeer(t)
	vp8 := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}
	camera, err := webrtc.NewTrackLocalStaticRTP(vp8, "video", "source")
	check(t, err)
	mic, err := webrtc.NewTrackLocalStaticRTP(opus, "audio", "source")
	check(t, err)
	for _, track := range []*webrtc.TrackLocalStaticRTP{camera, mic} {
		_, err = source.AddTrack(track)
		check(t, err)
	}

	accept(t, source, request(t, "POST", base+"/publish", keys.Publish, offerJSON(t, source), 200))
	waitUntil(t, func() bool { return source.ConnectionState() == webrtc.PeerConnectionStateConnected })

	join := func() (*webrtc.PeerConnection, <-chan webrtc.RTPCodecType) {
		t.Helper()
		viewer, received := testReceiver(t)
		accept(t, viewer, request(t, "POST", base+"/subscribe", keys.View, offerJSON(t, viewer), 200))
		waitUntil(t, func() bool { return viewer.ConnectionState() == webrtc.PeerConnectionStateConnected })
		return viewer, received
	}

	var seq uint16
	send := func(track *webrtc.TrackLocalStaticRTP) {
		t.Helper()
		seq++
		payload := []byte{0x10, 0, 9, 42}
		if track == mic {
			payload = []byte{0xf8, 0xff, 0xfe, 42}
		}
		check(t, track.WriteRTP(&rtp.Packet{
			Header:  rtp.Header{Version: 2, Marker: true, SequenceNumber: seq, Timestamp: uint32(seq) * 960},
			Payload: payload,
		}))
	}

	listener, first := join()
	section := strings.Split(listener.RemoteDescription().SDP, "m=video ")
	if len(section) != 2 || !strings.Contains(strings.Split(section[1], "\r\nm=")[0], "a=inactive") {
		t.Fatal("Audio-only subscriber should receive an inactive video section")
	}
	waitUntil(t, func() bool {
		send(mic)
		select {
		case kind := <-first:
			return kind == webrtc.RTPCodecTypeAudio
		default:
			return false
		}
	})

	on()
	waitUntil(t, func() bool {
		send(camera)
		m.mu.Lock()
		defer m.mu.Unlock()
		return !m.mediaPaused
	})
	expect(t, operator, online)
	expect(t, device, online)
	expect(t, device, sendInput("2"))

	// Once the codec is known a subscriber keeps the same video track through a pause.
	off()
	expect(t, operator, offline)
	expect(t, device, offline)
	sendInput("3")
	viewer, second := join()
	waitUntil(t, func() bool {
		send(camera)
		send(mic)
		select {
		case kind := <-second:
			if kind != webrtc.RTPCodecTypeAudio {
				t.Fatal("Video leaked while the camera was off")
			}
			return true
		default:
			return false
		}
	})
	select {
	case <-second:
		t.Fatal("Video leaked while the camera was off")
	case <-time.After(100 * time.Millisecond):
	}

	on()
	waitUntil(t, func() bool {
		send(camera)
		select {
		case kind := <-second:
			return kind == webrtc.RTPCodecTypeVideo
		default:
			return false
		}
	})
	expect(t, operator, online)
	expect(t, device, online)
	expect(t, device, sendInput("4"))
	if viewer.ConnectionState() != webrtc.PeerConnectionStateConnected {
		t.Fatal("Viewer disconnected during a pause")
	}
}
