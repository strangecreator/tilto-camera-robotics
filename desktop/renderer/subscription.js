import { negotiate } from '/shared/meeting.js'

// Allow the sender's 60 s recovery window plus one final round trip.
const recoveryWindow = 75000
const firstFrameTimeout = 18000
const stallTimeout = 5000
const staleAfter = 650
const recoveryGap = 350
const recoveryFrames = 3

export function subscription(room, handlers, diagnostics) {
  let current,
    retry,
    closed = false,
    recovering = 0,
    attempts = 0
  let visibleSince = performance.now()

  function fresh() {
    return (
      current?.phase === 'live' &&
      current.pc.connectionState === 'connected' &&
      !document.hidden &&
      performance.now() - current.lastFrame < staleAfter
    )
  }

  function pause(reason, gap) {
    current.streak = 0
    if (!current.seen || current.phase === reason) return

    current.phase = reason
    diagnostics.event(reason, gap === undefined ? {} : { gap: Math.round(gap) })
    handlers.wait(
      'Paused',
      reason === 'slow'
        ? 'Video is slow. Keep the camera page in the foreground on the phone and check its preview.'
        : 'Waiting for the camera feed to resume.'
    )
  }

  function discard() {
    const old = current
    current = null
    if (!old) return
    diagnostics.watch(null)
    old.abort.abort()
    old.pc.close()
    handlers.detach()
  }

  function close() {
    closed = true
    clearTimeout(retry)
    clearInterval(watchdog)
    document.removeEventListener('visibilitychange', visibility)
    discard()
  }

  function reconnect(leg, error) {
    if (closed || current !== leg) return
    if ([400, 401, 403, 404, 410].includes(error?.status)) {
      diagnostics.event('error', { code: error.status })
      return handlers.end(error.message)
    }

    recovering ||= performance.now()
    discard()
    const delay = Math.min(500 * 2 ** attempts++, 4000)
    diagnostics.event('retry', { attempt: attempts, code: error?.status || 0 })
    handlers.wait('Reconnecting', error?.status === 409 ? 'Waiting for the camera to return.' : 'Restoring the video connection.')
    retry = setTimeout(connect, delay)
  }

  async function connect() {
    if (closed) return

    let pc
    try {
      pc = new RTCPeerConnection()
    } catch {
      diagnostics.event('error', {})
      return handlers.end('Could not open a video connection. Restart the receiver and rejoin.')
    }

    const leg = {
      abort: new AbortController(),
      started: performance.now(),
      pc,
      phase: 'joining',
      seen: false,
      lastFrame: 0,
      streak: 0
    }
    current = leg
    diagnostics.watch(pc)
    const stream = new MediaStream()

    pc.ontrack = (event) => {
      if (current !== leg) return
      stream.addTrack(event.track)
      handlers.play(stream)
    }

    pc.onconnectionstatechange = () => {
      if (current !== leg) return
      if (pc.connectionState === 'disconnected') {
        pause('pause')
      } else if (['failed', 'closed'].includes(pc.connectionState)) {
        reconnect(leg)
      }
    }

    try {
      await negotiate(pc, room, leg.abort.signal)
      if (leg === current) handlers.start()
    } catch (error) {
      reconnect(leg, error)
    }
  }

  function frame(now) {
    if (current?.pc.connectionState !== 'connected' || document.hidden) return false
    diagnostics.frame(now)

    // A delayed watchdog can miss the gap when a new frame and the timer run together.
    const gap = current.lastFrame ? now - current.lastFrame : 0
    if (gap >= staleAfter || (current.phase === 'joining' && gap >= recoveryGap)) pause('slow', gap)
    current.lastFrame = now
    if (!current.seen) {
      current.seen = true
      recovering = attempts = 0
      handlers.picture()
    }

    // Keep displaying sparse video while waiting for a steady sequence before accepting control.
    if (current.phase === 'live') return true
    current.streak = gap < recoveryGap ? current.streak + 1 : 1
    if (current.streak >= recoveryFrames) {
      current.phase = 'live'
      diagnostics.event('live', { gap: Math.round(gap) })
      handlers.live()
    }

    return true
  }

  // A minimized window can stop presenting frames while the network is healthy.
  function visibility() {
    visibleSince = performance.now()
    if (!current) return

    current.lastFrame = 0
    if (document.hidden) pause('pause')
    else if (recovering && current.pc.connectionState === 'connected') recovering = visibleSince
  }

  const watchdog = setInterval(() => {
    if (document.hidden && current?.pc.connectionState === 'connected') return
    const now = performance.now()
    if (recovering && now - recovering > recoveryWindow) {
      diagnostics.event('error', { attempt: attempts })
      return handlers.end('Could not restore the stream. Check the phone and network, then rejoin.')
    }

    if (!current) return
    const elapsed = now - Math.max(current.lastFrame, current.started, visibleSince)
    if (elapsed > (current.seen ? stallTimeout : firstFrameTimeout)) {
      diagnostics.event('stall', { gap: Math.round(elapsed) })
      return reconnect(current)
    }
    if (current.lastFrame && elapsed >= staleAfter && current.pc.connectionState === 'connected') pause('slow', elapsed)
  }, 150)

  document.addEventListener('visibilitychange', visibility)
  queueMicrotask(connect)
  return { close, fresh, frame }
}
