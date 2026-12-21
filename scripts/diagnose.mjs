import { readFileSync } from 'node:fs'

// Go timestamps follow the relay host clock. Set TZ to that host's zone for a non-UTC relay.
process.env.TZ ||= 'UTC'
const input = readFileSync(0, 'utf8').trim()
const rows = []
const clients = new Map()
const phases = new Set(`
  sample start live pause slow hidden visible mute unmute ended error retry connected disconnected failed
  connecting closed control_open control_close control_stop control_error flip leave stall stats_error
`.trim().split(/\s+/))
const relayWords = new Set(`
  publisher viewer device operator audio video start end eof read_failure sample final connected disconnected
  connecting closed failed handshake_timeout replace negotiation_failed invalid_offer viewer_limit publisher_busy
  waiting_for_camera meeting_ended prepare_session answer_failed answer_timeout client_cancelled
  open close queue_full no_ping_reply expired write_deadline invalid_input
  auth_start auth_rejected role_unavailable pair_failed paired revoked
`.trim().split(/\s+/))
const integer = Number.isSafeInteger
const failures = new Map([
  [1, 'script'], [2, 'promise'], [101, 'unavailable'], [102, 'permission'], [103, 'capture'], [104, 'room'],
  [105, 'timeout'], [106, 'recovery'], [107, 'peer'], [108, 'negotiation'], [109, 'flip'], [110, 'preview'],
  [111, 'wake-lock'], [112, 'camera-restart'], [113, 'microphone-permission'], [114, 'microphone-capture'],
  [115, 'microphone-sender'], [116, 'camera-switch'], [202, 'camera-off'], [201, 'playback']
])

function json(value) {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function add(time, tags) {
  if (integer(time) && time > 0 && time <= 8640000000000000) rows.push([time, tags.join(' ')])
}

function collect(room, role, client, events) {
  if (!['publish', 'subscribe', 'publisher', 'viewer'].includes(role) || !Array.isArray(events)) return
  if (typeof client !== 'string' || !/^[0-9a-f]{12}$/i.test(client)) return
  const label = [room, role.startsWith('publish') ? 'phone' : 'receiver', client].join(' ')
  if (!clients.has(label)) clients.set(label, new Map())

  for (const e of events) {
    if (phases.has(e?.event) && integer(e.seq) && e.seq > 0 && integer(e.time)) clients.get(label).set(e.seq, e)
  }
}

function journal(line) {
  const match = line.match(/^(\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d) (Diagnostics|Media|Control) room=([\w-]{11}) (.*)$/)
  if (!match) return
  const [, stamp, kind, room, rest] = match
  if (kind === 'Diagnostics') {
    const [, role, raw] = rest.match(/^role=(publisher|viewer) data=(.+)$/) || []
    const batch = json(raw)
    return collect(room, role, batch?.client, batch?.events)
  }

  // Never replay raw log lines, exception text or invitation data.
  const fields = Object.fromEntries(rest.split(' ').map(part => part.split('=')))
  const tags = [room, kind.toLowerCase()]
  if (/^[\w-]{8}$/.test(fields.source || '')) tags.push(fields.source)
  for (const key of ['role', 'track', 'event', 'state', 'reason']) {
    if (relayWords.has(fields[key])) tags.push(fields[key])
  }

  for (const key of ['status', 'ms', 'packets', 'markers', 'write_errors', 'gap_ms']) {
    if (/^\d{1,15}$/.test(fields[key])) tags.push(key + '=' + fields[key])
  }
  if (fields.ms > 0 && integer(+fields.ms) && integer(+fields.markers)) {
    tags.push((1000 * fields.markers / fields.ms).toFixed(1) + ' markers/s')
  }
  add(Date.parse(stamp.replaceAll('/', '-').replace(' ', 'T')), tags)
}

function summarize(label, events) {
  let prev
  for (const e of [...events.values()].sort((a, b) => a.seq - b.seq)) {
    const tags = [label, e.event]
    if (['start', 'retry', 'connecting', 'closed', 'failed', 'flip'].includes(e.event)) prev = undefined
    if (e.event === 'sample') {
      if (integer(e.width) && integer(e.height)) tags.push(e.width + '×' + e.height)
      const elapsed = prev && (integer(e.elapsed) && integer(prev.elapsed) ? e.elapsed - prev.elapsed : e.time - prev.time)
      const counters = ['captured', 'encoded', 'sent', 'received', 'decoded', 'rendered', 'dropped', 'bytes', 'audioBytes']
      const known = counters.filter(k => integer(e[k]) && integer(prev?.[k]))
      if (known.some(k => e[k] < prev[k])) tags.push('counter-reset')
      else if (elapsed > 0) {
        for (const k of known) {
          const rate = (e[k] - prev[k]) / elapsed
          if (k === 'bytes') tags.push('video=' + (rate * 8).toFixed(1) + 'kbps')
          else if (k === 'audioBytes') tags.push('audio=' + (rate * 8).toFixed(1) + 'kbps')
          else tags.push(k + '=' + (rate * 1000).toFixed(1) + 'fps')
        }
      } else tags.push('baseline')
      prev = e
    }

    for (const key of ['trackFps', 'fps', 'gap', 'maxGap', 'rtt', 'jitter', 'lost', 'code', 'reason', 'attempt', 'skipped']) {
      if (integer(e[key])) tags.push(key + '=' + e[key] + (['gap', 'maxGap', 'rtt', 'jitter'].includes(key) ? 'ms' : ''))
    }
    if (e.hidden === 1 && e.event !== 'hidden') tags.push('hidden')
    if (e.muted === 1) tags.push('muted')
    if (e.enabled === 0) tags.push('disabled')
    if (e.paused === 1) tags.push('playback-paused')
    if (e.active === 1) tags.push('in-control')
    if (e.event === 'error' && failures.has(e.reason)) tags.push(failures.get(e.reason))
    if ([1, 2, 3].includes(e.quality)) tags.push('limited=' + ['none', 'bandwidth', 'cpu', 'other'][e.quality])
    add(e.time, tags)
  }
}

const entries = input.startsWith('[') ? json(input) : null
if (Array.isArray(entries)) {
  for (const e of entries) collect('local', e?.role, e?.client, [e])
} else {
  for (const line of input.split(/\r?\n/)) journal(line)
}

for (const [label, events] of clients) summarize(label, events)
rows.sort(([a], [b]) => a - b)
for (const [time, text] of rows) console.log(new Date(time).toISOString(), text)
if (!rows.length) {
  console.error('No Tilto diagnostics found. Pipe journalctl -u tilto -o cat or a diagnostics JSON export into this command.')
  process.exitCode = 1
}
