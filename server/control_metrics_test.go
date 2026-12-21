package main

import (
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestControlTiming(t *testing.T) {
	start := time.Unix(100, 0)
	at := func(ms int) time.Time { return start.Add(time.Duration(ms) * time.Millisecond) }
	metrics := controlTiming{since: start}
	metrics.presence(true, start)
	add := func(ms int, device bool, frame string) {
		t.Helper()
		if payload, message := controlFrame([]byte(frame)); string(payload) == frame {
			metrics.add(device, message, at(ms))
		} else {
			t.Fatal("Unexpected frame change")
		}
	}

	add(20, true, `{"type":"state","tick":11,"signalExpired":false}`)
	add(110, false, `{"type":"input","tick":11,"action":"acquire"}`)
	add(200, true, `{"type":"state","tick":12,"arming":true,"signalExpired":false}`)
	add(250, false, `{"type":"input","tick":12}`)
	add(275, true, `{"type":"state","tick":13,"active":true,"signalExpired":false}`)
	metrics.gaps(at(680))
	if metrics.counts.activeGap != 430*time.Millisecond || metrics.counts.stateGap != 405*time.Millisecond {
		t.Fatal("Silence before the next packet should contribute to the current interval")
	}

	add(700, true, `{"type":"state","tick":14,"signalExpired":true}`)
	add(710, true, `{"type":"state","tick":15,"signalExpired":true}`)
	add(770, false, `{"type":"input","tick":14,"action":"stop"}`)
	add(800, true, `{"type":"state","tick":16}`)
	want := controlCounts{
		states: 6, inputs: 3, active: 1, arming: 1, signals: 5, expiries: 1, acquire: 1, stop: 1, echoes: 3,
		stateGap: 425 * time.Millisecond, inputGap: 520 * time.Millisecond, activeGap: 450 * time.Millisecond,
		echoTotal: 210 * time.Millisecond, echoMax: 90 * time.Millisecond,
	}
	if metrics.counts != want {
		t.Fatalf("Unexpected control timings %+v", metrics.counts)
	}

	metrics.counts = controlCounts{}
	add(850, true, `{"type":"state","tick":17,"signalExpired":true}`)
	add(900, true, `{"type":"state","tick":18,"signalExpired":false}`)
	add(950, true, `{"type":"state","tick":19,"signalExpired":true}`)
	metrics.presence(false, at(1000))
	metrics.presence(true, at(9000))
	add(9010, false, `{"type":"input","tick":19}`)
	if metrics.counts.expiries != 1 || metrics.counts.echoes != 0 || metrics.counts.inputGap != 230*time.Millisecond {
		t.Fatalf("Pause or interval boundary corrupted the counters %+v", metrics.counts)
	}
}

func TestControlTimingJournal(t *testing.T) {
	journal := captureJournal(t)
	s, url := fixture(t, config{})
	keys := createTest(t, url, "")
	m := s.rooms[keys.ID]
	m.mu.Lock()
	m.setMediaPausedLocked(false)
	m.mu.Unlock()

	device, grant := pairBoard(t, url, keys)
	operator := connect(t, url+"/control/v1/"+keys.ID+"/operator", grant, keys.View)
	const online = `{"type":"presence","online":true}`
	expect(t, operator, online)
	expect(t, device, online)
	state := `{"type":"state","tick":34050123123,"status":"private status","active":true,"joints":[-542.89]}`
	input := `{"type":"input","tick":34050123123,"action":"private action","keys":["KeyW"],"dx":2468.1}`
	for range 3 {
		check(t, device.Write(t.Context(), websocket.MessageText, []byte(state)))
		expect(t, operator, state)
		check(t, operator.Write(t.Context(), websocket.MessageText, []byte(input)))
		expect(t, device, input)
	}

	m.mu.Lock()
	c := m.operator
	m.mu.Unlock()
	m.reportControl(c, false)
	check(t, operator.CloseNow())
	expect(t, device, `{"type":"presence","online":false}`)
	waitUntil(t, func() bool { return strings.Contains(journal.text(), "role=operator event=final") })
	text := journal.text()
	for _, field := range []string{"event=sample", "event=final", "states=3 inputs=3", "states=0 inputs=0", "echoes=3", "active=3 arming=0 signals=0"} {
		if strings.Count(text, field) != 1 {
			t.Fatalf("Expected one %s", field)
		}
	}
	for _, secret := range []string{keys.ID, keys.View, keys.Device, grant, "34050123123", "private status", "private action", "-542.89", "KeyW", "2468.1"} {
		if strings.Contains(text, secret) {
			t.Fatal("Control journal leaked a credential, tick, raw string or movement")
		}
	}
}
