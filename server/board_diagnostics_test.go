package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

const (
	boardHead   = `{"batch":1,"run":"0123456789abcdef","events":[`
	boardSample = `{"ms":1700000000000,"source":"board","event":"input","data":{"action":"acquire","seq":10}}`
	boardReport = boardHead + boardSample + `]}`
)

func TestBoardBatch(t *testing.T) {
	batch := func(count int) []byte {
		return []byte(boardHead + strings.Repeat(boardSample+",", count-1) + boardSample + "]}")
	}
	if items, ok := parseBoardBatch(batch(160)); !ok || len(items.Events) != 160 {
		t.Fatal("expected 160 board events")
	}
	if _, ok := parseBoardBatch(batch(161)); ok {
		t.Fatal("accepted oversized batch")
	}

	// All nested names and values must come from the shared vocabulary.
	for _, pair := range [][2]string{
		{`"batch":1`, `"batch":0`}, {`"batch":1`, `"batch":1.5`}, {`"batch":1`, `"batch":1,"batch":2`},
		{`"run"`, `"Run"`}, {"abcdef", "ABCDEF"}, {"abcdef", "abcd"}, {"abcdef", "abcdeZ"},
		{`"events"`, `"extra":null,"events"`}, {"1700000000000", "-1"}, {"1700000000000", "null"},
		{`"ms"`, `"ms":1,"ms"`}, {`"source"`, `"Source"`}, {`"board"`, `"operator"`},
		{`"input"`, `"unknown"`}, {`"event"`, `"other":false,"event"`}, {`"acquire"`, `"free text"`},
		{`"seq":10`, `"seq":10,"seq":20`}, {`"seq":10`, `"seq":[{"seq":null,"s\u0065q":10}]`},
		{`"seq":10`, `"seq":{"token":10}`}, {`"seq":10`, `"seq":[{"seq":"untrusted"}]`},
		{`"seq":10`, `"seq":[[[[[[[[10]]]]]]]]`}, {`"seq":10`, `"seq":NaN`},
		{`{"action":"acquire","seq":10}`, "null"}, {`{"action":"acquire","seq":10}`, "[1]"},
		{boardSample, ""}, {boardSample, "null"}, {boardReport, boardReport + "{}"},
	} {
		raw := strings.Replace(boardReport, pair[0], pair[1], 1)
		if _, ok := parseBoardBatch([]byte(raw)); ok {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestBoardDiagnosticRoute(t *testing.T) {
	journal := captureJournal(t)
	s, url := fixture(t, config{})
	keys := createTest(t, url, "")
	other := createTest(t, url, "")
	device, grant := pairBoard(t, url, keys)
	s.mu.Lock()
	m := s.rooms[keys.ID]
	s.mu.Unlock()
	endpoint := url + "/control/v1/" + keys.ID + "/diagnostics"
	for _, wrong := range []string{"", keys.View, keys.Publish, grant, other.Device} {
		request(t, "POST", endpoint, wrong, []byte(boardReport), 403)
	}
	request(t, "POST", endpoint+"?token="+keys.Device, "", []byte(boardReport), 403)
	request(t, "POST", endpoint, keys.Device, []byte(strings.Replace(boardReport, "acquire", keys.Device, 1)), 400)
	request(t, "POST", endpoint, keys.Device, bytes.Repeat([]byte(" "), (32<<10)+1), 413)

	check(t, device.CloseNow())
	waitUntil(t, func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.device == nil
	})

	// The journal retains the exact sensor readings in a single compact JSON line.
	values := `[null,true,false,-9007199254740993,0.1234567890123456789,1e-8,{"seq":[` + strings.Repeat("0,", 159) + "0]}]"
	station := strings.Replace(boardSample, `"board"`, `"station"`, 1)
	station = strings.Replace(station, `"seq":10`, `"seq":`+values, 1)
	body := boardHead + boardSample + ",\n" + station + "]}"
	padded := []byte(body + strings.Repeat(" ", (32<<10)-len(body)))
	if reply := request(t, "POST", endpoint, keys.Device, padded, 204); len(reply) != 0 {
		t.Fatal("unexpected response body")
	}
	request(t, "DELETE", url+"/meetings/v1/"+keys.ID, keys.Publish, nil, 204)
	request(t, "POST", endpoint, keys.Device, []byte(boardReport), 404)

	text := journal.text()
	prefix := "Board room=" + m.trace + " "
	if strings.Count(text, "Board room=") != 1 || !strings.Contains(text, prefix) {
		t.Fatal("expected exactly one Board journal line for the control room")
	}
	_, tail, _ := strings.Cut(text, prefix)
	line, _, _ := strings.Cut(tail, "\n")
	if !json.Valid([]byte(line)) || !strings.Contains(line, values) || strings.Contains(line, " ") {
		t.Fatal("expected compact JSON with intact sensor values")
	}
	for _, secret := range []string{keys.Device, keys.ID, keys.Publish, keys.View, grant, other.Device} {
		if strings.Contains(text, secret) {
			t.Fatal("credential or meeting ID in journal")
		}
	}
}

func TestBoardDiagnosticGzip(t *testing.T) {
	journal := captureJournal(t)
	_, url := fixture(t, config{})
	keys := createTest(t, url, "")
	endpoint := url + "/control/v1/" + keys.ID + "/diagnostics"
	post := func(body []byte, want int, encodings ...string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), "POST", endpoint, bytes.NewReader(body))
		check(t, err)
		req.Header.Set("Authorization", "Bearer "+keys.Device)
		for _, encoding := range encodings {
			req.Header.Add("Content-Encoding", encoding)
		}
		resp, err := http.DefaultClient.Do(req)
		check(t, err)
		resp.Body.Close()
		if resp.StatusCode != want {
			t.Fatalf("expected %d, got %d", want, resp.StatusCode)
		}
	}
	compress := func(text string, level int) []byte {
		t.Helper()
		var wire bytes.Buffer
		w, err := gzip.NewWriterLevel(&wire, level)
		check(t, err)
		_, err = w.Write([]byte(text))
		check(t, err)
		check(t, w.Close())
		return wire.Bytes()
	}

	padded := boardReport + strings.Repeat(" ", (32<<10)-len(boardReport))
	good := compress(padded, gzip.DefaultCompression)
	post(good, 204, "gzip")
	post(compress(padded+" ", gzip.DefaultCompression), 413, "gzip")
	post(compress(padded, gzip.NoCompression), 413, "gzip")
	post(good[:len(good)-1], 400, "gzip")
	post([]byte(boardReport), 400, "gzip")
	post(good, 415, "br")
	post(good, 415, "gzip, gzip")
	post(good, 415, "gzip", "gzip")
	good[len(good)-8] ^= 1
	post(good, 400, "gzip")

	text := journal.text()
	if strings.Count(text, "Board room=") != 1 || !strings.Contains(text, boardReport) {
		t.Fatal("only the valid gzip report should reach the journal")
	}
}

func TestBoardDiagnosticLimits(t *testing.T) {
	s, url := fixture(t, config{})
	keys := createTest(t, url, "")
	other := createTest(t, url, "")
	endpoint := func(id string) string { return url + "/control/v1/" + id + "/diagnostics" }
	s.mu.Lock()
	limiter := s.rooms[keys.ID].reports["device"]
	s.mu.Unlock()
	if limiter.Limit() != 10 || limiter.Burst() != 10 {
		t.Fatal("expected ten board reports per second per meeting")
	}

	// Freeze token refill to make the burst test independent of machine load.
	limiter.SetLimit(0)
	for range 65 {
		request(t, "POST", endpoint(keys.ID), "", nil, 403)
	}
	for range 10 {
		request(t, "POST", endpoint(keys.ID), keys.Device, []byte(boardReport), 204)
	}
	request(t, "POST", endpoint(keys.ID), keys.Device, []byte(boardReport), 429)
	request(t, "POST", endpoint(other.ID), other.Device, []byte(boardReport), 204)
	request(t, "POST", url+"/stream/v1/"+keys.ID+"/publish/diagnostics", keys.Publish, []byte(sampleBatch), 200)
	pairBoard(t, url, keys)
}
