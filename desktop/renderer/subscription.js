import { api, negotiate } from '/shared/meeting.js'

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
    cameraSupported = true,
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
    if (!current.seen || current.phase === 'off' || current.phase === reason) return

    current.phase = reason
    diagnostics.event(reason, gap === undefined ? {} : { gap: Math.round(gap) })
    handlers.wait(
      'Paused',
      reason === 'slow'
        ? 'Video is slow. Keep the camera page in the foreground on the phone and check its preview.'
        : 'Waiting for the camera feed to resume.'
    )
  }

  function playTracks(leg) {
    // When joining during a pause, Chromium waits for a first video frame before starting audio.
    const audioOnly = leg.phase === 'off' && !leg.seen
    const stream = audioOnly ? new MediaStream(leg.stream.getAudioTracks()) : leg.stream
    if (stream.getTracks().length) handlers.play(stream)
  }

  // Camera status is optional on older relays. Live video needs no polling.
  async function checkCamera(leg) {
    const now = performance.now()
    if (!cameraSupported || leg.checking || now < leg.nextCheck) return
    leg.nextCheck = now + 1000
    leg.checking = true

    try {
      const url = room.origin + '/stream/v1/' + room.id + '/camera'
      const signal = AbortSignal.any([leg.abort.signal, AbortSignal.timeout(2500)])
      const { off } = await api(url, 'GET', null, room.viewToken, signal)
      if (current !== leg || typeof off !== 'boolean' || off === (leg.phase === 'off')) return

      leg.started = performance.now()
      leg.lastFrame = leg.streak = 0
      leg.phase = off ? 'off' : 'joining'
      if (off) {
        if (!leg.seen) playTracks(leg)
        diagnostics.event('pause', { reason: 202 })
        handlers.wait('Camera off', 'The sender turned off the camera. Motion is paused.')
      } else if (leg.video?.readyState !== 'live') {
        // A late join may have negotiated only audio. Obtain the video track once.
        reconnect(leg)
      } else {
        if (!leg.seen) playTracks(leg)
        handlers.wait('Resuming', 'Waiting for fresh video from the phone.')
      }
    } catch (error) {
      if (current !== leg) return
      if ([404, 405].includes(error.status) && leg.phase !== 'off') cameraSupported = false
      else diagnostics.event('error', { reason: 202, code: error.status || 0 })
    } finally {
      leg.checking = false
    }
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
      nextCheck: 0,
      stream: new MediaStream(),
      pc,
      phase: 'joining',
      seen: false,
      lastFrame: 0,
      streak: 0
    }
    current = leg
    diagnostics.watch(pc)

    pc.ontrack = (event) => {
      if (current !== leg) return
      if (event.track.kind === 'video') leg.video = event.track
      leg.stream.addTrack(event.track)
      playTracks(leg)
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
      await Promise.all([negotiate(pc, room, leg.abort.signal), checkCamera(leg)])
      if (leg === current) handlers.start()
    } catch (error) {
      reconnect(leg, error)
    }
  }

  function frame(now) {
    if (current?.pc.connectionState !== 'connected' || current.phase === 'off' || document.hidden) return false
    if (now < current.started) return false
    diagnostics.frame(now)

    // A delayed watchdog can miss the gap when a new frame and the timer run together.
    const gap = current.lastFrame ? now - current.lastFrame : 0
    if (gap >= staleAfter || (current.phase === 'joining' && gap >= recoveryGap)) pause('slow', gap)
    if (!current.lastFrame) {
      handlers.picture(!current.seen)
      current.seen = true
      recovering = attempts = 0
    }
    current.lastFrame = now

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
    const now = performance.now()
    const connected = current?.pc.connectionState === 'connected'
    if (connected && current.phase === 'off') {
      recovering = attempts = 0
      current.started = now
      if (!document.hidden) void checkCamera(current)
      return
    }
    if (document.hidden && connected) return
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
    if (connected && elapsed >= staleAfter && current.lastFrame) pause('slow', elapsed)
    if (connected && (elapsed >= staleAfter || current.phase === 'slow')) void checkCamera(current)
  }, 150)

  document.addEventListener('visibilitychange', visibility)
  queueMicrotask(connect)
  return { close, fresh, frame }
}
