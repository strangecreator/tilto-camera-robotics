package main

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
)

const boardReportsPerSecond = 10

//go:embed board_fields.json
var boardFields []byte

var (
	boardRun    = regexp.MustCompile(`^[a-f0-9]{16}$`)
	boardSchema = loadBoardSchema()
)

type boardVocabulary struct {
	fields, events, values map[string]bool
}

func loadBoardSchema() boardVocabulary {
	var names struct{ Fields, Events, Values []string }
	if err := json.Unmarshal(boardFields, &names); err != nil {
		panic(err)
	}

	index := func(list []string) map[string]bool {
		allowed := make(map[string]bool, len(list))
		for _, name := range list {
			allowed[name] = true
		}
		return allowed
	}
	return boardVocabulary{index(names.Fields), index(names.Events), index(names.Values)}
}

type boardBatch struct {
	Batch  int64        `json:"batch"`
	Run    string       `json:"run"`
	Events []boardEvent `json:"events"`
}

type boardEvent struct {
	MS     int64          `json:"ms"`
	Source string         `json:"source"`
	Event  string         `json:"event"`
	Data   map[string]any `json:"data"`
}

// A station sample can contain nested telemetry, but only known fields and
// enum strings. Check each key before inserting it so duplicates fail closed.
func boardValue(d *json.Decoder, depth int) (any, bool) {
	value, err := d.Token()
	if err != nil || depth > 8 {
		return nil, false
	}
	switch v := value.(type) {
	case nil, bool, json.Number:
		return v, true
	case string:
		return v, boardSchema.values[v]
	case json.Delim:
		switch v {
		case '{':
			object := make(map[string]any)
			for d.More() {
				key, err := d.Token()
				name, ok := key.(string)
				if err != nil || !ok || !boardSchema.fields[name] {
					return nil, false
				}
				if _, exists := object[name]; exists {
					return nil, false
				}
				item, ok := boardValue(d, depth+1)
				if !ok {
					return nil, false
				}
				object[name] = item
			}
			end, err := d.Token()
			return object, err == nil && end == json.Delim('}')
		case '[':
			items := []any{}
			for d.More() {
				item, ok := boardValue(d, depth+1)
				if !ok {
					return nil, false
				}
				items = append(items, item)
			}
			end, err := d.Token()
			return items, err == nil && end == json.Delim(']')
		}
	}
	return nil, false
}

func parseBoardBatch(raw []byte) (boardBatch, bool) {
	var batch boardBatch
	var events []json.RawMessage
	body, ok := fields(raw)
	if !ok || len(body) != 3 ||
		json.Unmarshal(body["batch"], &batch.Batch) != nil || batch.Batch < 1 ||
		json.Unmarshal(body["run"], &batch.Run) != nil || !boardRun.MatchString(batch.Run) ||
		json.Unmarshal(body["events"], &events) != nil || len(events) < 1 || len(events) > 160 {
		return batch, false
	}

	for _, row := range events {
		var event boardEvent
		values, ok := fields(row)
		if !ok || len(values) != 4 ||
			json.Unmarshal(values["ms"], &event.MS) != nil || event.MS < 1 ||
			json.Unmarshal(values["source"], &event.Source) != nil || (event.Source != "board" && event.Source != "station") ||
			json.Unmarshal(values["event"], &event.Event) != nil || !boardSchema.events[event.Event] {
			return batch, false
		}

		// Preserve the original precision of counters and fractional angles.
		d := json.NewDecoder(bytes.NewReader(values["data"]))
		d.UseNumber()
		data, valid := boardValue(d, 0)
		event.Data, ok = data.(map[string]any)
		if !valid || !ok {
			return batch, false
		}
		batch.Events = append(batch.Events, event)
	}
	return batch, true
}

func readBoardReport(w http.ResponseWriter, r *http.Request, compressed bool) ([]byte, error) {
	const limit = 32 << 10
	wire := http.MaxBytesReader(w, r.Body, limit)
	if !compressed {
		return io.ReadAll(wire)
	}

	reader, err := gzip.NewReader(wire)
	if err != nil {
		return nil, err
	}
	defer reader.Close()

	// Reading to EOF checks the gzip trailer, even if the JSON is already complete.
	return io.ReadAll(http.MaxBytesReader(w, reader, limit))
}

func (s *relay) boardDiagnostics(w http.ResponseWriter, r *http.Request) {
	// The final batch may arrive after the device WebSocket has disconnected.
	m := s.lookup(r)
	if m == nil {
		fail(w, 404, "Meeting ended")
		return
	}
	if len(r.Header.Values("Authorization")) != 1 || !authorized(r, m.keys.Device) {
		fail(w, 403, "Invalid board credential")
		return
	}
	if !m.reports["device"].Allow() {
		fail(w, 429, "Too many board reports")
		return
	}

	encodings := r.Header.Values("Content-Encoding")
	if len(encodings) > 1 || (len(encodings) == 1 && !strings.EqualFold(encodings[0], "gzip")) {
		fail(w, 415, "Unsupported board report encoding")
		return
	}
	data, err := readBoardReport(w, r, len(encodings) == 1)
	var limit *http.MaxBytesError
	if errors.As(err, &limit) {
		fail(w, 413, "Report too large")
		return
	}
	batch, ok := parseBoardBatch(data)
	if err != nil || !ok {
		fail(w, 400, "Invalid board report")
		return
	}
	if s.lookup(r) != m {
		fail(w, 404, "Meeting ended")
		return
	}

	clean, _ := json.Marshal(batch)
	log.Printf("Board room=%s %s", m.trace, clean)
	w.WriteHeader(http.StatusNoContent)
}
