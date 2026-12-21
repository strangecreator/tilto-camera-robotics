import { api, invite, meetingCode, negotiate, parseInvite } from '/shared/meeting.js'

const el = (id) => document.getElementById(id)
const origin = location.origin
let session, noticeTimer
let links = {}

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
    // Retry on focus or when the page becomes visible again.
  } finally {
    active.waking = false
  }
}

function closePeer(active) {
  const peer = active.peer
  if (!peer) return

  active.peer = null
  clearTimeout(peer.timeout)
  peer.abort.abort()
  peer.pc.onconnectionstatechange = null
  peer.pc.close()
}

function end(message, closing = false) {
  const active = session
  if (!active) return
  session = null
  links = {}
  active.abort.abort()
  clearTimeout(active.deadline)
  clearTimeout(active.retry)
  closePeer(active)
  active.stream?.getTracks().forEach((track) => track.stop())
  active.wake?.release().catch(() => {})

  if (active.room) {
    fetch('/meetings/v1/' + active.room.id, {
      method: 'DELETE',
      keepalive: true,
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + active.room.publishToken }
    }).catch(() => {})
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

function observeVideo(track, active) {
  track.onended = () => {
    if (session === active && active.stream.getVideoTracks().includes(track))
      end('Camera access ended. Start a new meeting.')
  }
  track.onmute = track.onunmute = () => {
    if (active === session && active.stream.getVideoTracks().includes(track)) cameraStatus(active)
  }
}

function cameraStatus(active) {
  const connected = active.peer?.pc.connectionState === 'connected'
  el('flip').disabled = !connected || active.flipping

  if (!connected) return status('Reconnecting')
  if (active.stream.getVideoTracks()[0]?.muted) return status('Camera paused')
  status('Live', true)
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
    if (session === active) end('Could not reconnect in one minute. Check the network and start a new meeting.')
  }, 60000)
}

function retry(active, peer, error) {
  if (session !== active || active.peer !== peer) return

  // The relay can still be releasing the previous publisher (409).
  if (error?.status && error.status < 500 && ![408, 409, 429].includes(error.status)) return end(error.message)

  closePeer(active)
  interrupted(active)
  const delay = Math.min(500 * 2 ** active.retries++, 4000)
  active.retry = setTimeout(() => publish(active), delay)
}

async function publish(active) {
  if (active !== session || active.peer || active.flipping) return
  if (active.stream.getVideoTracks()[0]?.readyState !== 'live') return end('Camera access ended. Start a new meeting.')

  let pc
  try {
    pc = new RTCPeerConnection()
  } catch {
    return end('The browser could not open a video connection. Reload this page and try again.')
  }

  const peer = { pc, abort: new AbortController() }
  active.peer = peer
  peer.timeout = setTimeout(() => retry(active, peer), 16000)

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
  if (!navigator.mediaDevices?.getUserMedia) return notify('Open this page over HTTPS to share the camera.')

  const active = {
    abort: new AbortController(),
    lens: el('lens').value,
    height: Number(el('quality').value),
    retries: 0,
    flipping: false
  }
  session = active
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
    observeVideo(stream.getVideoTracks()[0], active)
    stayAwake()

    el('local').srcObject = stream
    el('placeholder').hidden = true
    el('mute').hidden = !stream.getAudioTracks().length
    el('mute').textContent = 'Mute mic'
    status('Connecting')
    active.deadline = setTimeout(() => {
      if (session === active) end('Connection timed out. Check the network and try again.')
    }, 23000)

    const signal = active.abort.signal
    const room = await api('/meetings/v1', 'POST', {}, el('key').value.trim(), signal)
    if (active !== session) return

    room.origin = origin
    active.room = room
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
  el('flip').disabled = true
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
    observeVideo(replacement, active)
    active.lens = el('lens').value = target
    el('local').srcObject = active.stream

    // A handoff during the permission prompt can retire the original sender.
    if (active.peer === peer) await sender.replaceTrack(replacement).catch(() => retry(active, peer))
  } catch {
    replacement?.stop()
    if (active === session) end('Camera switch failed. Choose a lens and start again.')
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
  el('mute').textContent = track.enabled ? 'Mute mic' : 'Unmute mic'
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
document.addEventListener('visibilitychange', stayAwake)
window.addEventListener('focus', stayAwake)
window.addEventListener('pagehide', () => end('', true))
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload()
})

if (location.pathname === '/meetings/') {
  const key = new URLSearchParams(location.hash.slice(1)).get('create')
  if (key) {
    history.replaceState(null, '', location.pathname)
    el('key').value = key
    el('access').querySelector('summary').textContent = 'Server access key ready'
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
