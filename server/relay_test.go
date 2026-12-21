package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func fixture(t *testing.T, c config) (*relay, string) {
	t.Helper()
	if c.maxRooms == 0 {
		c.maxRooms = 3
	}
	if c.maxViews == 0 {
		c.maxViews = 2
	}
	c.origins = map[string]bool{"tilto://app": true}

	udp, err := net.ListenUDP("udp4", &net.UDPAddr{})
	check(t, err)
	s, err := newRelay(c, udp)
	check(t, err)

	h := httptest.NewServer(s.routes())
	t.Cleanup(func() { h.Close(); s.close() })
	return s, h.URL
}

func request(t *testing.T, method, url, token string, body []byte, status int) []byte {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, url, bytes.NewReader(body))
	check(t, err)
	req.Header.Set("Origin", "tilto://app")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := http.DefaultClient.Do(req)
	check(t, err)
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	check(t, err)

	if resp.StatusCode != status {
		t.Fatalf("%s %s expected %d got %d: %s", method, url, status, resp.StatusCode, data)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "tilto://app" {
		t.Fatal("missing desktop CORS")
	}
	return data
}

func createTest(t *testing.T, url, key string) credentials {
	t.Helper()
	var keys credentials
	check(t, json.Unmarshal(request(t, "POST", url+"/meetings/v1", key, nil, 201), &keys))
	if len(keys.ID) != 12 {
		t.Fatal("invalid id length")
	}

	seen := map[string]bool{}
	for _, token := range []string{keys.Device, keys.Operator, keys.Publish, keys.View} {
		if len(token) != 43 || seen[token] {
			t.Fatal("invalid role token")
		}
		seen[token] = true
	}
	return keys
}

func TestLifecycle(t *testing.T) {
	s, url := fixture(t, config{creatorKey: "pilot", maxRooms: 1})
	request(t, "POST", url+"/meetings/v1", "", nil, 401)
	first := createTest(t, url, "pilot")
	request(t, "POST", url+"/meetings/v1", "pilot", nil, 503)

	stream := url + "/stream/v1/" + first.ID
	request(t, "POST", stream+"/publish", first.View, nil, 403)
	request(t, "POST", stream+"/subscribe", first.Operator, nil, 403)
	request(t, "POST", stream+"/subscribe", first.View, []byte("{}"), 400)
	request(t, "DELETE", url+"/meetings/v1/"+first.ID, first.Device, nil, 403)

	s.collect(time.Now().Add(3 * time.Minute))
	request(t, "DELETE", url+"/meetings/v1/"+first.ID, first.Publish, nil, 404)
	next := createTest(t, url, "pilot")
	request(t, "DELETE", url+"/meetings/v1/"+next.ID, next.Publish, nil, 204)
}

func TestStatic(t *testing.T) {
	root := t.TempDir()
	for _, file := range []string{
		"site/index.html", "site/meetings/index.html", "site/meetings/phone.js", "shared/meeting.js",
		"desktop/renderer/index.html", "releases/latest.yml", "site/.env",
	} {
		name := filepath.Join(root, file)
		check(t, os.MkdirAll(filepath.Dir(name), 0700))
		check(t, os.WriteFile(name, []byte(file), 0600))
	}

	_, url := fixture(t, config{root: root, updates: filepath.Join(root, "releases")})
	for path, want := range map[string]string{
		"/": "site/index.html", "/meetings/": "site/meetings/index.html", "/meetings/abcdefghijkl": "site/meetings/index.html",
		"/meetings/phone.js": "site/meetings/phone.js", "/shared/meeting.js": "shared/meeting.js", "/updates/latest.yml": "releases/latest.yml",
	} {
		got := request(t, "GET", url+path, "", nil, 200)
		if string(got) != want {
			t.Fatalf("%s got %s", path, got)
		}
	}
	for _, path := range []string{"/.env", "/shared/", "/updates/", "/receiver/"} {
		request(t, "GET", url+path, "", nil, 404)
	}

	req, err := http.NewRequestWithContext(t.Context(), "POST", url+"/meetings/v1", nil)
	check(t, err)
	req.Header.Set("Origin", "https://unrelated.example")
	resp, err := http.DefaultClient.Do(req)
	check(t, err)
	resp.Body.Close()
	if resp.StatusCode != 403 {
		t.Fatal("accepted foreign origin")
	}

	_, dev := fixture(t, config{dev: true, root: root})
	request(t, "GET", dev+"/receiver/", "", nil, 200)
}

func connect(t *testing.T, url, token string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()

	socket, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(url, "http"), nil)
	check(t, err)
	t.Cleanup(func() { socket.CloseNow() })
	check(t, socket.Write(ctx, websocket.MessageText, []byte(`{"type":"auth","token":"`+token+`"}`)))
	return socket
}

func expect(t *testing.T, socket *websocket.Conn, want string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()

	_, data, err := socket.Read(ctx)
	if want == "" {
		if err == nil || ctx.Err() != nil {
			t.Fatalf("expected socket to close, got %s (%v)", data, err)
		}
		return
	}
	check(t, err)
	if string(data) != want {
		t.Fatalf("expected %s, got %s", want, data)
	}
}

func TestControl(t *testing.T) {
	_, url := fixture(t, config{})
	keys := createTest(t, url, "")
	base := url + "/control/v1/" + keys.ID
	online := `{"type":"presence","online":true}`
	offline := `{"type":"presence","online":false}`

	expect(t, connect(t, base+"/operator", keys.View), "")
	device := connect(t, base+"/device", keys.Device)
	expect(t, device, offline)

	operator := connect(t, base+"/operator", keys.Operator)
	expect(t, operator, online)
	expect(t, device, online)
	expect(t, connect(t, base+"/operator", keys.Operator), "")

	state := `{"type":"state","pan":42}`
	input := `{"type":"input","seq":10}`
	check(t, device.Write(t.Context(), websocket.MessageText, []byte(state)))
	expect(t, operator, state)
	check(t, operator.Write(t.Context(), websocket.MessageText, []byte(input)))
	expect(t, device, input)

	check(t, operator.Write(t.Context(), websocket.MessageText, []byte(`{"type":"input","seq":11,"speed":1.5}`)))
	expect(t, device, `{"seq":11,"speed":1,"type":"input"}`)
	slow := `{"type":"input","seq":12,"speed":0.5}`
	check(t, operator.Write(t.Context(), websocket.MessageText, []byte(slow)))
	expect(t, device, slow)

	check(t, operator.Write(t.Context(), websocket.MessageText, []byte(offline)))
	expect(t, operator, "")
	expect(t, device, offline)
	next := connect(t, base+"/operator", keys.Operator)
	expect(t, next, online)
	expect(t, device, online)

	request(t, "DELETE", url+"/meetings/v1/"+keys.ID, keys.Publish, nil, 204)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	for _, socket := range []*websocket.Conn{device, next} {
		_, _, err := socket.Read(ctx)
		if websocket.CloseStatus(err) != websocket.StatusNormalClosure {
			t.Fatalf("Meeting ended with %v", err)
		}
	}
}
