package main

import (
	"encoding/json"
	"log"
	"strconv"
	"time"
)

type controlCounts struct {
	states, inputs, active, arming, signals, expiries, acquire, stop, echoes int
	stateGap, inputGap, activeGap, echoTotal, echoMax                        time.Duration
}

type controlTick struct {
	id uint64
	at time.Time
}

// One pairing owns both directions. The room lock protects these counters.
// Only numeric tick IDs and relay times survive processing a frame.
type controlTiming struct {
	since, state, input, watching time.Time
	recent                        [64]controlTick
	expired                       bool
	counts                        controlCounts
}

func (t *controlTiming) gaps(now time.Time) {
	if !t.state.IsZero() {
		t.counts.stateGap = max(t.counts.stateGap, now.Sub(t.state))
		t.counts.inputGap = max(t.counts.inputGap, now.Sub(t.input))
	}
	if !t.watching.IsZero() {
		t.counts.activeGap = max(t.counts.activeGap, now.Sub(t.watching))
	}
}

func (t *controlTiming) presence(online bool, now time.Time) {
	t.gaps(now)
	*t = controlTiming{since: t.since, counts: t.counts}
	if online {
		t.state, t.input = now, now
	}
}

func (t *controlTiming) add(device bool, message map[string]json.RawMessage, now time.Time) {
	counts := &t.counts
	t.gaps(now)
	id, err := strconv.ParseUint(string(message["tick"]), 10, 64)
	slot := &t.recent[id%uint64(len(t.recent))]
	if device && string(message["type"]) == `"state"` {
		t.state = now
		counts.states++
		if err == nil && id > 0 {
			*slot = controlTick{id, now}
		}

		active := string(message["active"]) == "true"
		arming := string(message["arming"]) == "true"
		if active {
			counts.active++
		}
		if arming {
			counts.arming++
		}
		if !active && !arming {
			t.watching = time.Time{}
		} else if t.watching.IsZero() {
			t.watching = now
		}

		switch string(message["signalExpired"]) {
		case "true", "false":
			counts.signals++
			expired := string(message["signalExpired"]) == "true"
			if expired && !t.expired {
				counts.expiries++
			}
			t.expired = expired
		}
	}

	if !device && string(message["type"]) == `"input"` {
		t.input = now
		counts.inputs++
		if !t.watching.IsZero() {
			t.watching = now
		}
		switch string(message["action"]) {
		case `"acquire"`:
			counts.acquire++
		case `"stop"`:
			counts.stop++
		}
		if err == nil && id > 0 && slot.id == id {
			elapsed := now.Sub(slot.at)
			counts.echoes++
			counts.echoTotal += elapsed
			counts.echoMax = max(counts.echoMax, elapsed)
		}
	}
}

func (m *room) reportControl(c *client, final bool) {
	m.mu.Lock()
	if !final && m.operator != c {
		m.mu.Unlock()
		return
	}
	now := time.Now()
	t := c.timing
	t.gaps(now)
	duration, counts := now.Sub(t.since), t.counts
	t.since, t.counts = now, controlCounts{}
	m.mu.Unlock()

	event := "sample"
	if final {
		event = "final"
	}
	avg := counts.echoTotal / time.Duration(max(1, counts.echoes))
	log.Printf("Control room=%s role=operator event=%s ms=%d states=%d inputs=%d state_gap_ms=%d input_gap_ms=%d active_gap_ms=%d "+
		"echoes=%d echo_avg_ms=%d echo_max_ms=%d active=%d arming=%d signals=%d expiries=%d acquire=%d stop=%d",
		c.room, event, duration.Milliseconds(), counts.states, counts.inputs,
		counts.stateGap.Milliseconds(), counts.inputGap.Milliseconds(), counts.activeGap.Milliseconds(),
		counts.echoes, avg.Milliseconds(), counts.echoMax.Milliseconds(), counts.active, counts.arming, counts.signals, counts.expiries, counts.acquire, counts.stop)
}
