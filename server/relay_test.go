package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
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
	body := request(t, "POST", url+"/meetings/v1", key, nil, 201)
	response, ok := fields(body)
	if !ok || len(response) != 4 || response["operatorToken"] != nil {
		t.Fatal("Expected the meeting ID and three phone credentials")
	}
	check(t, json.Unmarshal(body, &keys))
	if len(keys.ID) != 12 {
		t.Fatal("invalid id length")
	}

	seen := map[string]bool{}
	for _, token := range []string{keys.Device, keys.Publish, keys.View} {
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
	request(t, "POST", stream+"/subscribe", first.Device, nil, 403)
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

func TestPageRedirects(t *testing.T) {
	root := t.TempDir()

	for _, name := range []string{"demo", "downloads", "meetings"} {
		check(t, os.MkdirAll(filepath.Join(root, "site", name), 0700))
	}

	handler := (&relay{cfg: config{root: root}}).routes()

	for _, test := range []struct {
		request, location string
		status            int
	}{
		{"/demo?lang=ru", "/demo/?lang=ru", 307},
		{"/meetings?lang=en", "/meetings/?lang=en", 307},
		{"/downloads?lang=ru&source=a%2Bb", "/downloads/?lang=ru&source=a%2Bb", 307},
		{"/download?ln=en", "/downloads/?ln=en", 308},
		{"/download/?ln=ru", "/downloads/?ln=ru", 308},
		{"/download", "/downloads/", 308},
		{"/%2Fdemo?ln=en", "/demo/?ln=en", 307},
	} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest("GET", test.request, nil))

		if location := response.Header().Get("Location"); response.Code != test.status || location != test.location {
			t.Errorf("%s returned %d %q, want %d %q", test.request, response.Code, location, test.status, test.location)
		}
	}
}

func dial(t *testing.T, url string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()

	socket, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(url, "http"), nil)
	check(t, err)
	t.Cleanup(func() { socket.CloseNow() })
	return socket
}

func connect(t *testing.T, url, token string, view ...string) *websocket.Conn {
	t.Helper()
	socket := dial(t, url)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	auth := map[string]string{"type": "auth", "token": token}
	if len(view) != 0 {
		auth["viewToken"] = view[0]
	}
	data, err := json.Marshal(auth)
	check(t, err)
	check(t, socket.Write(ctx, websocket.MessageText, data))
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

func pairBoard(t *testing.T, url string, keys credentials) (*websocket.Conn, string) {
	t.Helper()
	device := connect(t, url+"/control/v1/"+keys.ID+"/device", keys.Device)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()

	kind, data, err := device.Read(ctx)
	check(t, err)
	var grant struct{ Type, Token string }
	check(t, json.Unmarshal(data, &grant))
	raw, err := base64.RawURLEncoding.Strict().DecodeString(grant.Token)
	if err != nil || len(raw) != 32 || kind != websocket.MessageText || grant.Type != "paired" {
		t.Fatal("Expected a private 32-byte operator grant before presence")
	}
	if grant.Token == keys.View || grant.Token == keys.Device || grant.Token == keys.Publish {
		t.Fatal("Expected an independent operator credential")
	}
	expect(t, device, `{"type":"presence","online":false}`)
	return device, grant.Token
}

func expectPolicy(t *testing.T, socket *websocket.Conn, reason string) {
	t.Helper()
	expectClose(t, socket, websocket.StatusPolicyViolation, reason)
}

func expectClose(t *testing.T, socket *websocket.Conn, code websocket.StatusCode, reason string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	_, _, err := socket.Read(ctx)
	var closeErr websocket.CloseError
	if !errors.As(err, &closeErr) || closeErr.Code != code || closeErr.Reason != reason {
		t.Fatalf("Expected a %d closure for %q, got %v", code, reason, err)
	}
}

func TestControl(t *testing.T) {
	s, url := fixture(t, config{})
	keys := createTest(t, url, "")
	base := url + "/control/v1/" + keys.ID
	online := `{"type":"presence","online":true}`
	offline := `{"type":"presence","online":false}`

	// Only exercise the control path here. The media tests use a real publisher.
	m := s.rooms[keys.ID]
	m.mu.Lock()
	m.setMediaPausedLocked(false)
	m.mu.Unlock()

	expectPolicy(t, connect(t, base+"/operator", keys.View, keys.View), "Invalid control credential")
	device, grant := pairBoard(t, url, keys)
	operator := connect(t, base+"/operator", grant, keys.View)
	expect(t, operator, online)
	expect(t, device, online)
	expectPolicy(t, connect(t, base+"/operator", grant, keys.View), "Control role unavailable")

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
	next := connect(t, base+"/operator", grant, keys.View)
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

func TestBoardGrantLifetime(t *testing.T) {
	journal := captureJournal(t)
	_, url := fixture(t, config{})
	keys := createTest(t, url, "")
	other := createTest(t, url, "")
	base := url + "/control/v1/" + keys.ID
	deviceURL := base + "/device"
	operatorURL := base + "/operator"
	const denied = "Invalid control credential"
	const offline = `{"type":"presence","online":false}`

	expectPolicy(t, connect(t, operatorURL, "", keys.View), denied)
	expectPolicy(t, connect(t, deviceURL, keys.View), denied)
	device, grant := pairBoard(t, url, keys)
	_, otherGrant := pairBoard(t, url, other)
	expectPolicy(t, connect(t, deviceURL, keys.Device), "Control role unavailable")
	for _, wrong := range []string{"", keys.ID, keys.View, keys.Publish, keys.Device, otherGrant} {
		expectPolicy(t, connect(t, operatorURL, wrong, keys.View), denied)
	}

	expectPolicy(t, connect(t, operatorURL, grant), denied)
	for _, wrong := range []string{"", keys.Device, other.View, keys.Publish, grant} {
		expectPolicy(t, connect(t, operatorURL, grant, wrong), denied)
	}
	operator := connect(t, operatorURL, grant, keys.View)
	expect(t, operator, offline)

	// Start a handshake while the first board is connected. Authenticate after it has left.
	pending := dial(t, operatorURL)
	check(t, device.CloseNow())
	expectPolicy(t, operator, "Board disconnected")
	expectPolicy(t, connect(t, operatorURL, grant, keys.View), denied)

	_, fresh := pairBoard(t, url, keys)
	if fresh == grant || fresh == otherGrant {
		t.Fatal("Board code was reused")
	}
	stale := `{"type":"auth","token":"` + grant + `","viewToken":"` + keys.View + `"}`
	check(t, pending.Write(t.Context(), websocket.MessageText, []byte(stale)))
	expectPolicy(t, pending, denied)
	expectPolicy(t, connect(t, operatorURL, grant, keys.View), denied)
	replacement := connect(t, operatorURL, fresh, keys.View)
	expect(t, replacement, offline)

	text := journal.text()
	for _, secret := range []string{keys.ID, keys.Device, keys.View, keys.Publish, grant, fresh, otherGrant} {
		if strings.Contains(text, secret) {
			t.Fatal("Journal contained a pairing credential or meeting ID")
		}
	}
	for _, event := range []string{"auth_start", "auth_rejected", "role_unavailable", "paired", "revoked"} {
		if !strings.Contains(text, "event="+event) {
			t.Fatalf("Expected pairing event %s", event)
		}
	}
}

func TestControlFramesAreUnambiguous(t *testing.T) {
	for _, data := range []string{
		`{"type":"paired","token":"fake"}`,
		`{"type":"\u0070aired","token":"fake"}`,
		`{"type":"presence","online":true}`,
		`{"type":"auth","token":"fake"}`,
		`{"type":"paired","type":"input"}`,
		`{"type":"input","\u0074ype":"paired"}`,
	} {
		if frame, _ := controlFrame([]byte(data)); frame != nil {
			t.Fatal("Accepted a client-supplied relay message")
		}
	}
}

func TestBoardProtocolFailureRevokesOperator(t *testing.T) {
	_, url := fixture(t, config{})
	keys := createTest(t, url, "")
	operatorURL := url + "/control/v1/" + keys.ID + "/operator"
	device, grant := pairBoard(t, url, keys)
	operator := connect(t, operatorURL, grant, keys.View)
	expect(t, operator, `{"type":"presence","online":false}`)

	fake := []byte(`{"type":"paired","token":"fake"}`)
	check(t, device.Write(t.Context(), websocket.MessageText, fake))
	expectPolicy(t, operator, "Board disconnected")
	expectPolicy(t, connect(t, operatorURL, grant, keys.View), "Invalid control credential")
	expectPolicy(t, device, "Invalid control frame or rate")
}
