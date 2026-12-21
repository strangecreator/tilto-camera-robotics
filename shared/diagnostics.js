import { remember } from './history.js'
import { mediaMetrics } from './metrics.js'

export { downloadDiagnostics } from './history.js'

const webVersion = '0.1.8'
const fields = new Set(
  `
  width height captured encoded sent received decoded dropped rendered frozen keyframes packets
  lost bytes audioPackets audioLost audioBytes audioSamples jitter rtt gap maxGap hidden muted enabled fps
  code attempt transport reason active stalled paused quality nacks plis skipped steady sampleMs trackFps
`
    .trim()
    .split(/\s+/)
)

// Project onto a fixed numeric schema before local storage or upload. Browser
// exception messages, track labels, SDP and invitation URLs can contain secrets.
export function measurements(values) {
  const result = {}
  for (const [name, value] of Object.entries(values)) {
    if (fields.has(name) && Number.isFinite(value)) result[name] = Math.round(value)
  }
  return result
}

export function diagnostics(role, extra = () => ({})) {
  const version = role === 'subscribe' ? globalThis.tiltoDesktop?.version || webVersion : webVersion
  const client = Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const started = performance.now()
  const pending = []
  const listeners = new AbortController()
  let address, credential, pc, camera, samplePeer, lastFrame, sending, timer
  let seq = 0,
    skipped = 0,
    lastSample = started,
    rendered = 0,
    maxGap = 0,
    closed = false
  let delay = 0,
    retryAt = 0

  function event(name, values = {}) {
    if (closed) return

    const now = performance.now()
    const item = {
      seq: ++seq,
      time: Date.now(),
      elapsed: Math.round(now - started),
      event: name,
      hidden: Number(document.hidden),
      ...measurements(values)
    }
    if (skipped) item.skipped = skipped
    skipped = 0

    void remember({ client, version, role, ...item })
    if (pending.length >= 300) {
      pending.shift()
      skipped++
    }
    pending.push(item)
  }

  function flush() {
    if (sending) return sending
    if (!address || !pending.length || (!closed && performance.now() < retryAt)) return

    const events = pending.slice(0, 15)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 4500)
    sending = fetch(address, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
      body: JSON.stringify({ client, version, events }),
      redirect: 'error',
      credentials: 'omit',
      keepalive: true,
      signal: controller.signal
    })
      .then((response) => {
        if (!response.ok) throw Error()
        const through = events.at(-1).seq
        while (pending.length && pending[0].seq <= through) pending.shift()
        delay = retryAt = 0
      })
      .catch(() => {
        delay = Math.min(30000, delay * 2 || 2000)
        retryAt = performance.now() + delay
      })
      .finally(() => {
        clearTimeout(timeout)
        sending = null
      })

    return sending
  }

  function attach(room) {
    address = room.origin + '/stream/v1/' + room.id + '/' + role + '/diagnostics'
    credential = role === 'publish' ? room.publishToken : room.viewToken
    void flush()
  }

  function state() {
    if (pc && pc.connectionState !== 'new') event(pc.connectionState)
  }

  function watch(peer) {
    pc?.removeEventListener('connectionstatechange', state)
    pc = peer
    pc?.addEventListener('connectionstatechange', state)
    lastFrame = undefined
    rendered = maxGap = 0
    lastSample = performance.now()
  }

  function frame(now) {
    if (lastFrame !== undefined) maxGap = Math.max(maxGap, now - lastFrame)
    lastFrame = now
    rendered++
  }

  async function sample() {
    const peer = pc
    if (!peer || peer === samplePeer || closed) return
    samplePeer = peer
    try {
      const report = await peer.getStats()
      if (pc !== peer || closed) return

      const now = performance.now()
      const track = camera || peer.getReceivers().find((r) => r.track?.kind === 'video')?.track
      const gap = now - (lastFrame ?? lastSample)
      event('sample', {
        ...extra(),
        ...mediaMetrics(report, role === 'publish'),
        enabled: track ? Number(track.enabled) : undefined,
        muted: track ? Number(track.muted) : undefined,
        trackFps: track?.getSettings?.().frameRate,
        sampleMs: now - lastSample,
        rendered,
        gap,
        maxGap: Math.max(gap, maxGap)
      })
      lastSample = now
      maxGap = 0
    } catch {
      if (peer === pc) event('stats_error')
    } finally {
      if (samplePeer === peer) samplePeer = null
    }
  }

  function listen(target, type, fn) {
    target.addEventListener(type, fn, { signal: listeners.signal })
  }

  listen(document, 'visibilitychange', () => {
    event(document.hidden ? 'hidden' : 'visible')
    void flush()
  })
  listen(window, 'error', () => event('error', { reason: 1 }))
  listen(window, 'unhandledrejection', () => event('error', { reason: 2 }))

  async function close() {
    if (closed) return
    event('leave')
    closed = true
    listeners.abort()
    clearInterval(timer)
    watch(null)
    camera = null
    if (sending) await sending
    // Close the normal session in one request. A larger offline backlog remains exportable.
    if (address && pending.length) await flush()
  }

  event('start')
  let ticks = 0
  timer = setInterval(() => {
    void sample()
    if (++ticks % 3 === 0 || pending.length >= 10) void flush()
  }, 1000)

  return {
    event,
    watch,
    frame,
    attach,
    close,
    track(value) {
      camera = value
    }
  }
}
