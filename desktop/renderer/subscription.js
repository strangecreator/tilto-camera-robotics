import { negotiate } from '/shared/meeting.js'

// Allow the sender's 60 s recovery window plus one final round trip.
const recoveryWindow = 75000
const firstFrameTimeout = 18000
const stallTimeout = 5000

export function subscription(room, handlers) {
  let current,
    retry,
    closed = false,
    recovering = 0,
    attempts = 0
  let lastFrame = 0,
    visibleSince = performance.now()

  function fresh() {
    return (
      current?.pc.connectionState === 'connected' &&
      !document.hidden &&
      lastFrame > 0 &&
      performance.now() - lastFrame < 650
    )
  }

  function discard() {
    const old = current
    current = null
    lastFrame = 0
    if (!old) return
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
    if ([400, 401, 403, 404, 410].includes(error?.status)) return handlers.end(error.message)

    recovering ||= performance.now()
    discard()
    const delay = Math.min(500 * 2 ** attempts++, 4000)
    handlers.wait(
      'Reconnecting',
      error?.status === 409 ? 'Waiting for the camera to return.' : 'Restoring the video connection.'
    )
    retry = setTimeout(connect, delay)
  }

  async function connect() {
    if (closed) return

    let pc
    try {
      pc = new RTCPeerConnection()
    } catch {
      return handlers.end('Could not open a video connection. Restart the receiver and rejoin.')
    }

    const leg = { abort: new AbortController(), started: performance.now(), pc }
    current = leg
    const stream = new MediaStream()

    pc.ontrack = (event) => {
      if (current !== leg) return
      stream.addTrack(event.track)
      handlers.play(stream)
    }

    pc.onconnectionstatechange = () => {
      if (current !== leg) return
      if (pc.connectionState === 'disconnected') {
        handlers.wait('Paused', 'Video interrupted. Waiting for the camera.')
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
    lastFrame = now
    recovering = attempts = 0
    if (!current.live) {
      current.live = true
      handlers.live()
    }

    return true
  }

  // A minimized window can stop presenting frames while the network is healthy.
  function visibility() {
    visibleSince = performance.now()
    lastFrame = 0
    if (document.hidden && current?.live) handlers.wait('Paused', 'Waiting for the live picture.')
  }

  const watchdog = setInterval(() => {
    const now = performance.now()
    if (recovering && now - recovering > recoveryWindow) {
      return handlers.end('Could not restore the stream. Check the phone and network, then rejoin.')
    }

    if (!current) return
    if (document.hidden && current.pc.connectionState === 'connected') return

    const elapsed = now - Math.max(lastFrame, current.started, visibleSince)
    if (elapsed > (current.live ? stallTimeout : firstFrameTimeout)) return reconnect(current)
    if (current.live && elapsed > 650 && !fresh()) {
      handlers.wait('Paused', 'Video interrupted. Motion paused while the picture recovers.')
    }
  }, 150)

  document.addEventListener('visibilitychange', visibility)
  queueMicrotask(connect)
  return { close, fresh, frame }
}
