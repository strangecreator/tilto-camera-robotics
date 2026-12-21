import { diagnostics, downloadDiagnostics } from '/shared/diagnostics.js'
import { api, invite, meetingCode, negotiate, parseInvite } from '/shared/meeting.js'

const el = (id) => document.getElementById(id)
const origin = location.origin
let session, noticeTimer
let links = {}

// Stable diagnostic codes keep browser messages, device names and URLs out of logs.
const failure = {
  unavailable: 101,
  permission: 102,
  capture: 103,
  room: 104,
  timeout: 105,
  recovery: 106,
  peer: 107,
  negotiation: 108,
  flip: 109,
  preview: 110,
  wakeLock: 111
}

function recordError(active, reason, error) {
  active.log.event('error', { reason, code: error?.status || 0 })
}

function notify(message) {
  clearTimeout(noticeTimer)
  el('notice').textContent = message
  noticeTimer = setTimeout(() => {
    el('notice').textContent = ''
  }, 5600)
}

function status(message, live = false) {
  el('status').textContent = message
  el('status').classList.toggle('live', live)
}

async function stayAwake() {
  const active = session
  if (!active?.stream || document.hidden || !navigator.wakeLock || active.waking) return
  if (active.wake && !active.wake.released) return

  active.waking = true
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (active === session) active.wake = lock
    else await lock.release()
  } catch {
    if (active === session) recordError(active, failure.wakeLock)
  } finally {
    active.waking = false
  }
}

function closePeer(active) {
  const peer = active.peer
  if (!peer) return

  active.peer = null
  active.log.watch(null)
  clearTimeout(peer.timeout)
  peer.abort.abort()
  peer.pc.onconnectionstatechange = null
  peer.pc.close()
}

function removeRoom(room) {
  fetch('/meetings/v1/' + room.id, {
    method: 'DELETE',
    keepalive: true,
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + room.publishToken }
  }).catch(() => {})
}

function end(message, closing = false) {
  const active = session
  if (!active) return
  session = null
  links = {}
  active.abort.abort()
  clearTimeout(active.deadline)
  clearTimeout(active.retry)
  if (active.preview !== undefined) el('local').cancelVideoFrameCallback(active.preview)
  closePeer(active)
  active.stream?.getTracks().forEach((track) => track.stop())
  active.wake?.release().catch(() => {})

  const flushed = active.log.close()
  if (active.room) {
    // On navigation both keepalive requests must start before the document goes away.
    if (closing) removeRoom(active.room)
    else {
      const timeout = new Promise((resolve) => setTimeout(resolve, 1000))
      Promise.race([flushed, timeout]).then(() => removeRoom(active.room))
    }
  }
  if (closing) return

  document.body.classList.remove('broadcast')
  el('local').srcObject = null
  el('live').hidden = el('tools').hidden = true
  el('create').hidden = el('placeholder').hidden = false
  el('start').hidden = false
  el('cancel').hidden = true
  status('Meetings')
  notify(message)
}

function constraints(lens, height) {
  return {
    facingMode: { ideal: lens },
    width: { ideal: Math.round((height * 16) / 9) },
    height: { ideal: height },
    frameRate: { ideal: 30, max: 30 }
  }
}

function observeTrack(track, active) {
  const camera = track.kind === 'video'
  const reason = camera ? 1 : 2
  const current = () => active === session && active.stream.getTracks().includes(track)
  if (camera) active.log.track(track)

  track.onended = () => {
    if (!current()) return
    active.log.event('ended', { reason })
    if (camera) end('Camera access ended. Start a new meeting.')
  }
  track.onmute = track.onunmute = (event) => {
    if (!current()) return
    active.log.event(event.type, { reason })
    if (camera && active.peer) cameraStatus(active)
  }
}

function preview(active) {
  const video = el('local')
  if (active.preview !== undefined) video.cancelVideoFrameCallback(active.preview)
  video.srcObject = active.stream

  function frame(now) {
    if (session !== active) return
    active.log.frame(now)
    active.preview = video.requestVideoFrameCallback(frame)
  }

  if (video.requestVideoFrameCallback) active.preview = video.requestVideoFrameCallback(frame)
}

function resumePreview() {
  const active = session
  if (!active?.stream || active.flipping) return
  const video = el('local')
  if (active.peer) cameraStatus(active)
  if (document.hidden) return

  stayAwake()
  if (!video.paused || active.resuming) return
  active.resuming = true
  video
    .play()
    .catch((error) => {
      if (active !== session || document.hidden || active.flipping || error.name === 'AbortError') return
      recordError(active, failure.preview)
      notify('Tap the camera preview to resume playback.')
    })
    .finally(() => {
      active.resuming = false
    })
}

function cameraStatus(active) {
  const connected = active.peer?.pc.connectionState === 'connected'
  el('flip').disabled = !connected || active.flipping

  const camera = active.stream.getVideoTracks()[0]
  const paused = document.hidden || el('local').paused || active.flipping || !camera?.enabled || camera.muted
  const live = connected && !paused
  if (active.live !== live) active.log.event(live ? 'live' : 'pause')
  active.live = live

  if (!connected) status(active.peer && el('live').hidden && !active.retries ? 'Connecting' : 'Reconnecting')
  else if (paused) status('Camera paused')
  else status('Live', true)
}

function connected(active) {
  clearTimeout(active.peer.timeout)
  clearTimeout(active.deadline)
  active.deadline = null
  active.retries = 0

  el('create').hidden = true
  el('live').hidden = el('tools').hidden = false
  document.body.classList.add('broadcast')
  cameraStatus(active)
  stayAwake()
}

function interrupted(active) {
  cameraStatus(active)
  if (active.deadline) return

  // Keep the room and the original camera tracks for one minute per interruption.
  active.deadline = setTimeout(() => {
    if (session !== active) return
    recordError(active, failure.recovery)
    end('Could not reconnect in one minute. Check the network and start a new meeting.')
  }, 60000)
}

function retry(active, peer, error) {
  if (session !== active || active.peer !== peer) return
  if (error) recordError(active, failure.negotiation, error)

  // The relay can still be releasing the previous publisher (409).
  if (error?.status && error.status < 500 && ![408, 409, 429].includes(error.status)) return end(error.message)

  closePeer(active)
  interrupted(active)
  const delay = Math.min(500 * 2 ** active.retries++, 4000)
  active.log.event('retry', { attempt: active.retries, code: error?.status || 0 })
  active.retry = setTimeout(() => publish(active), delay)
}

async function publish(active) {
  if (active !== session || active.peer || active.flipping) return
  if (active.stream.getVideoTracks()[0]?.readyState !== 'live') return end('Camera access ended. Start a new meeting.')

  let pc
  try {
    pc = new RTCPeerConnection()
  } catch {
    recordError(active, failure.peer)
    return end('The browser could not open a video connection. Reload this page and try again.')
  }

  const peer = { pc, abort: new AbortController() }
  active.peer = peer
  active.log.watch(pc)
  peer.timeout = setTimeout(() => {
    recordError(active, failure.timeout)
    retry(active, peer)
  }, 16000)

  pc.onconnectionstatechange = () => {
    if (active !== session || active.peer !== peer) return
    if (pc.connectionState === 'connected') return connected(active)
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') return retry(active, peer)

    // Give WebRTC time to recover a brief network handoff on its own.
    if (pc.connectionState === 'disconnected') {
      interrupted(active)
      clearTimeout(peer.timeout)
      peer.timeout = setTimeout(() => retry(active, peer), 6000)
    }
  }

  try {
    const rate = active.height === 1080 ? 5000000 : active.height === 720 ? 3000000 : 1400000
    await negotiate(pc, active.room, peer.abort.signal, active.stream, rate)
  } catch (error) {
    retry(active, peer, error)
  }
}

async function start() {
  if (session) return

  const active = {
    log: diagnostics('publish'),
    abort: new AbortController(),
    lens: el('lens').value,
    height: Number(el('quality').value),
    retries: 0,
    flipping: false,
    live: false
  }
  session = active
  if (!navigator.mediaDevices?.getUserMedia) {
    recordError(active, failure.unavailable)
    return end('Open this page over HTTPS to share the camera.')
  }

  el('start').hidden = true
  el('cancel').hidden = false
  status('Opening camera')

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: constraints(active.lens, active.height),
      audio: el('mic').checked
    })
    if (active !== session) return stream.getTracks().forEach((track) => track.stop())

    active.stream = stream
    stream.getTracks().forEach((track) => observeTrack(track, active))
    stayAwake()

    preview(active)
    el('placeholder').hidden = true
    el('mute').hidden = !stream.getAudioTracks().length
    el('mute').textContent = 'Mute mic'
    status('Connecting')
    active.deadline = setTimeout(() => {
      if (session !== active) return
      recordError(active, failure.timeout)
      end('Connection timed out. Check the network and try again.')
    }, 23000)

    const signal = active.abort.signal
    const room = await api('/meetings/v1', 'POST', {}, el('key').value.trim(), signal)
    if (active !== session) return

    room.origin = origin
    active.room = room
    active.log.attach(room)
    el('room').textContent = room.id
    links = {
      link: invite(room, origin),
      code: meetingCode(room),
      watch: invite(room, origin, false),
      device: `${origin}/meetings/${room.id}#device=${room.deviceToken}`
    }

    await publish(active)
  } catch (error) {
    if (session !== active) return
    const reason = active.stream
      ? failure.room
      : error.name === 'NotAllowedError'
        ? failure.permission
        : failure.capture
    recordError(active, reason, error)
    if (error.status === 401 || error.status === 403) el('access').open = true
    end(
      error.name === 'NotAllowedError'
        ? 'Allow camera and microphone access, or disable the microphone and retry.'
        : error.message
    )
  }
}

el('flip').onclick = async () => {
  const active = session
  const peer = active?.peer
  if (peer?.pc.connectionState !== 'connected' || active.flipping) return

  active.flipping = true
  active.log.event('flip')
  cameraStatus(active)
  const old = active.stream.getVideoTracks()[0]
  const sender = peer.pc.getSenders().find((s) => s.track === old)
  const target = active.lens === 'environment' ? 'user' : 'environment'
  let replacement
  try {
    // Mobile browsers often permit only one camera at a time.
    old.onended = old.onmute = old.onunmute = null
    old.stop()
    const stream = await navigator.mediaDevices.getUserMedia({ video: constraints(target, active.height) })
    replacement = stream.getVideoTracks()[0]
    if (active !== session) return replacement.stop()

    active.stream.removeTrack(old)
    active.stream.addTrack(replacement)
    observeTrack(replacement, active)
    active.lens = el('lens').value = target
    preview(active)

    // A handoff during the permission prompt can retire the original sender.
    if (active.peer === peer)
      await sender.replaceTrack(replacement).catch(() => {
        if (active !== session || active.peer !== peer) return
        recordError(active, failure.flip)
        retry(active, peer)
      })
  } catch {
    replacement?.stop()
    if (active === session) {
      recordError(active, failure.flip)
      end('Camera switch failed. Choose a lens and start again.')
    }
  } finally {
    active.flipping = false
    if (active === session) {
      cameraStatus(active)
      if (!active.peer) {
        clearTimeout(active.retry)
        publish(active)
      }
    }
  }
}

el('mute').onclick = () => {
  const track = session?.stream.getAudioTracks()[0]
  if (!track) return
  track.enabled = !track.enabled
  session.log.event(track.enabled ? 'unmute' : 'mute', { reason: 2 })
  el('mute').textContent = track.enabled ? 'Mute mic' : 'Unmute mic'
}

for (const button of document.querySelectorAll('[data-diagnostics]')) {
  button.onclick = async () => {
    button.disabled = true
    try {
      const count = await downloadDiagnostics()
      notify(count ? 'Saved ' + count + ' diagnostic events.' : 'No diagnostic events yet.')
    } catch {
      notify('Could not save diagnostics. Check browser download permissions.')
    } finally {
      button.disabled = false
    }
  }
}

for (const button of document.querySelectorAll('[data-copy]')) {
  button.onclick = async () => {
    const value = links[button.dataset.copy]
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      notify('Copied to clipboard')
    } catch {
      window.prompt('Copy this private link or code', value)
    }
  }
}

el('start').onclick = start
el('cancel').onclick = () => end('Cancelled')
el('end').onclick = () => end('Meeting ended')
el('local').onclick = resumePreview
el('local').onplaying = el('local').onpause = () => {
  if (session?.peer) cameraStatus(session)
}
document.addEventListener('visibilitychange', resumePreview)
window.addEventListener('focus', resumePreview)
window.addEventListener('pagehide', () => end('', true))
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload()
})

if (location.pathname === '/meetings/') {
  const key = new URLSearchParams(location.hash.slice(1)).get('create')
  if (key) {
    history.replaceState(null, '', location.pathname)
    el('key').value = key
    el('access').querySelector('summary').textContent = 'Server access key ready · Diagnostics'
  }
}

if (location.hash || location.pathname.split('/')[2]) {
  el('capture').hidden = true
  el('invite').hidden = false
  try {
    const room = parseInvite(location.href)
    el('inviteId').textContent = room.id
    links.link = invite(room, origin)
  } catch {
    el('inviteId').textContent = 'Incomplete invitation'
    el('invite').querySelector('p').textContent = 'Ask the sender for a new private meeting link.'
    el('invite').querySelector('button').hidden = true
  }
}
