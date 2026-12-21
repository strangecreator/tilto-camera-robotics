package main

import (
	"bytes"
	"errors"
	"log"
	"strings"
	"sync"
	"testing"
	"time"
)

const sampleBatch = `{"client":"cf03afdc1234","version":"0.1.5","events":[{"event":"sample","time":100000,"seq":1,"lost":-1,"fps":1}]}`

func TestDiagnosticSchema(t *testing.T) {
	batch, ok := parseDiagnostics([]byte(sampleBatch))
	if !ok || batch.Events[0]["lost"] != int64(-1) {
		t.Fatalf("failed to parse signed counters: %v", batch)
	}

	single := `{"event":"live","time":100000,"seq":10}`
	head := `{"client":"cf03afdc1234","version":"2.32.45","events":[`
	body := head + strings.Repeat(single+",", 14) + single
	if _, ok := parseDiagnostics([]byte(body + "]}")); !ok {
		t.Fatal("expected 15 events from newer client")
	}
	if _, ok := parseDiagnostics([]byte(body + "," + single + "]}")); ok {
		t.Fatal("accepted oversized batch")
	}

	for _, replacement := range [][2]string{
		{"cf03afdc1234", "comment\ntext"}, {"cf03afdc1234", "0123456789xz"},
		{"0.1.5", "dev"}, {"0.1.5", "12345.0.0"}, {"sample", "unknown"},
		{`"lost":-1`, `"url":0`}, {`"lost":-1`, `"lost":null`}, {`"lost":-1`, `"lost":"1"`},
		{`"fps":1`, `"fps":1.1`}, {`"seq":1`, `"seq":0`}, {`"time":100000,`, ""},
		{`"lost":-1`, `"lost":-1,"lost":3`}, {`"events"`, `"address":0,"events"`}, {`"events"`, `"Events"`},
	} {
		raw := strings.Replace(sampleBatch, replacement[0], replacement[1], 1)
		if _, ok := parseDiagnostics([]byte(raw)); ok {
			t.Fatalf("accepted %s", raw)
		}
	}
	for _, raw := range []string{head + "]}", sampleBatch + sampleBatch, "null", sampleBatch + " {"} {
		if _, ok := parseDiagnostics([]byte(raw)); ok {
			t.Fatalf("accepted %s", raw)
		}
	}
}

type testJournal struct {
	mu     sync.Mutex
	buffer bytes.Buffer
}

func (j *testJournal) Write(data []byte) (int, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.buffer.Write(data)
}

func (j *testJournal) text() string {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.buffer.String()
}

func captureJournal(t *testing.T) *testJournal {
	t.Helper()
	journal := &testJournal{}
	previous := log.Writer()
	log.SetOutput(journal)
	t.Cleanup(func() { log.SetOutput(previous) })
	return journal
}

func TestDiagnosticRoutes(t *testing.T) {
	journal := captureJournal(t)
	s, url := fixture(t, config{})
	keys := createTest(t, url, "")
	_, grant := pairBoard(t, url, keys)
	s.mu.Lock()
	trace := s.rooms[keys.ID].trace
	s.mu.Unlock()

	base := url + "/stream/v1/" + keys.ID
	publish := base + "/publish/diagnostics"
	subscribe := base + "/subscribe/diagnostics"
	body := []byte(sampleBatch)
	request(t, "POST", publish, keys.View, body, 403)
	request(t, "POST", subscribe, keys.Publish, body, 403)
	request(t, "POST", subscribe, grant, body, 403)
	request(t, "POST", subscribe, "", body, 403)
	request(t, "POST", base+"/other/diagnostics", keys.View, body, 404)
	request(t, "POST", subscribe, keys.View, bytes.Repeat([]byte(" "), (16<<10)+1), 413)
	request(t, "POST", subscribe, keys.View, []byte(strings.Replace(sampleBatch, "sample", keys.Device, 1)), 400)
	request(t, "POST", publish, keys.Publish, body, 200)
	request(t, "POST", subscribe, keys.View, body, 200)
	request(t, "POST", base+"/publish", keys.Publish, []byte(grant), 400)

	text := journal.text()
	for _, secret := range []string{keys.ID, keys.Device, grant, keys.Publish, keys.View} {
		if strings.Contains(text, secret) {
			t.Fatal("credential or meeting ID in journal")
		}
	}
	for _, match := range []string{"room=" + trace + " role=publisher data=", "room=" + trace + " role=viewer data=", "reason=invalid_offer", `"lost":-1`} {
		if !strings.Contains(text, match) {
			t.Fatalf("missing diagnostic %q", match)
		}
	}
	request(t, "DELETE", url+"/meetings/v1/"+keys.ID, keys.Publish, nil, 204)
	request(t, "POST", publish, keys.Publish, body, 404)
}

func TestDiagnosticLimits(t *testing.T) {
	s, url := fixture(t, config{})
	keys := createTest(t, url, "")
	base := url + "/stream/v1/" + keys.ID

	// Exceed the shared handshake burst without spending that budget.
	for i := 0; i < 65; i++ {
		request(t, "POST", base+"/publish/diagnostics", "", nil, 403)
	}

	s.mu.Lock()
	s.rooms[keys.ID].reports["publish"].SetLimit(0)
	s.mu.Unlock()
	for i := 0; i < 8; i++ {
		request(t, "POST", base+"/publish/diagnostics", keys.Publish, []byte(sampleBatch), 200)
	}
	request(t, "POST", base+"/publish/diagnostics", keys.Publish, []byte(sampleBatch), 429)
	request(t, "POST", base+"/subscribe/diagnostics", keys.View, []byte(sampleBatch), 200)
	request(t, "POST", base+"/subscribe", keys.View, []byte("{}"), 400)
}

func TestVideoTrafficSilence(t *testing.T) {
	journal := captureJournal(t)
	var traffic videoTraffic
	stop := traffic.monitor("test-room", "test-source", 15*time.Millisecond)
	t.Cleanup(func() {
		stop()
		if !strings.Contains(journal.text(), "room=test-room source=test-source track=video event=final") {
			t.Error("missing final counters")
		}
	})

	waitUntil(t, func() bool {
		return strings.Contains(journal.text(), "packets=0 markers=0 bytes=0 write_errors=0")
	})
	traffic.add(400, true, errors.New("private error"))
	waitUntil(t, func() bool {
		return strings.Contains(journal.text(), "packets=1 markers=1 bytes=400 write_errors=1")
	})
	if strings.Contains(journal.text(), "private error") {
		t.Fatal("raw write error in journal")
	}
}
