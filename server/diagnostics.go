package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	clientVersion = regexp.MustCompile(`^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$`)
	clientLabel   = regexp.MustCompile(`^[a-fA-F0-9]{12}$`)
	eventNames    = strings.Fields(`
		sample start live pause slow hidden visible mute unmute ended error retry connected disconnected failed
		connecting closed control_open control_close control_stop control_error flip leave stall stats_error
	`)
	eventNumbers = strings.Fields(`
		elapsed width height captured encoded sent received decoded dropped rendered frozen keyframes packets
		lost bytes audioPackets audioLost audioBytes audioSamples jitter rtt gap maxGap hidden muted enabled fps
		code attempt transport reason active stalled paused quality nacks plis skipped steady sampleMs trackFps
	`)
)

// Match exact keys, including case, and reject duplicate fields before logging.
func fields(raw []byte) (map[string]json.RawMessage, bool) {
	d := json.NewDecoder(bytes.NewReader(raw))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return nil, false
	}

	object := make(map[string]json.RawMessage)
	for d.More() {
		key, err := d.Token()
		name, ok := key.(string)
		var value json.RawMessage
		if err != nil || !ok || object[name] != nil || d.Decode(&value) != nil {
			return nil, false
		}
		object[name] = value
	}

	end, err := d.Token()
	return object, err == nil && end == json.Delim('}') && d.Decode(new(json.RawMessage)) == io.EOF
}

type diagnosticBatch struct {
	Client  string           `json:"client"`
	Version string           `json:"version"`
	Events  []map[string]any `json:"events"`
}

func parseDiagnostics(raw []byte) (diagnosticBatch, bool) {
	var batch diagnosticBatch
	var events []json.RawMessage

	body, ok := fields(raw)
	if !ok || len(body) != 3 ||
		json.Unmarshal(body["client"], &batch.Client) != nil || !clientLabel.MatchString(batch.Client) ||
		json.Unmarshal(body["version"], &batch.Version) != nil || !clientVersion.MatchString(batch.Version) ||
		json.Unmarshal(body["events"], &events) != nil || len(events) < 1 || len(events) > 15 {
		return batch, false
	}

	for _, rawEvent := range events {
		values, ok := fields(rawEvent)
		var name string
		if !ok || values["time"] == nil || values["seq"] == nil ||
			json.Unmarshal(values["event"], &name) != nil || !slices.Contains(eventNames, name) {
			return batch, false
		}

		event := map[string]any{"event": name}
		delete(values, "event")
		for key, rawNumber := range values {
			n, err := strconv.ParseInt(string(rawNumber), 10, 64)
			if err != nil {
				return batch, false
			}
			switch key {
			case "time", "seq":
				if n <= 0 {
					return batch, false
				}
			default:
				if !slices.Contains(eventNumbers, key) {
					return batch, false
				}
			}
			event[key] = n
		}
		batch.Events = append(batch.Events, event)
	}
	return batch, true
}

func (s *relay) diagnostics(w http.ResponseWriter, r *http.Request) {
	m := s.mediaRoom(w, r)
	if m == nil {
		return
	}

	role := r.PathValue("role")
	if !m.reports[role].Allow() {
		fail(w, 429, "Too many diagnostic reports")
		return
	}

	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
	var limit *http.MaxBytesError
	if errors.As(err, &limit) {
		fail(w, 413, "Report too large")
		return
	}

	batch, ok := parseDiagnostics(data)
	if err != nil || !ok {
		fail(w, 400, "Invalid diagnostic report")
		return
	}

	// Serialize only the validated values. Never log the request body or headers.
	clean, _ := json.Marshal(batch)
	log.Printf("Diagnostics room=%s role=%s data=%s", m.trace, mediaRole(role == "publish"), clean)
	jsonResponse(w, 200, struct{}{})
}

type videoCounts struct {
	packets, markers, bytes, writeErrors uint64
}

type videoTraffic struct {
	mu                sync.Mutex
	counts            videoCounts
	since, lastMarker time.Time
}

func (v *videoTraffic) add(size int, marker bool, err error) {
	v.mu.Lock()
	defer v.mu.Unlock()

	v.counts.packets++
	v.counts.bytes += uint64(size)
	if marker {
		v.counts.markers++
		v.lastMarker = time.Now()
	}
	if err != nil {
		v.counts.writeErrors++
	}
}

func (v *videoTraffic) report(room, source, event string) {
	v.mu.Lock()
	now := time.Now()
	counts := v.counts
	elapsed := now.Sub(v.since)
	gap := now.Sub(v.lastMarker)
	v.counts = videoCounts{}
	v.since = now
	v.mu.Unlock()

	log.Printf("Media room=%s source=%s track=video event=%s ms=%d packets=%d markers=%d bytes=%d write_errors=%d gap_ms=%d",
		room, source, event, elapsed.Milliseconds(), counts.packets, counts.markers, counts.bytes, counts.writeErrors, gap.Milliseconds())
}

// Measure silence even when the WebRTC read is blocked. Only the ticker logs.
func (v *videoTraffic) monitor(room, source string, interval time.Duration) func() {
	v.since = time.Now()
	v.lastMarker = v.since
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				v.report(room, source, "sample")
			case <-stop:
				v.report(room, source, "final")
				return
			}
		}
	}()
	return func() {
		close(stop)
		<-done
	}
}
