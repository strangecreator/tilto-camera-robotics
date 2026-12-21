import { api, invite, meetingCode, negotiate, parseInvite } from '/shared/meeting.js'

const el = (id) => document.getElementById(id)
const origin = location.origin
let session, wake, noticeTimer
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
  if (document.hidden || !session || !navigator.wakeLock || (wake && !wake.released)) return
  try {
    wake = await navigator.wakeLock.request('screen')
    if (!session) await wake.release()
  } catch {
    // The browser may reject the request during low power mode.
  }
}

function end(message, closing = false) {
  const active = session
  if (!active) return
  session = null
  links = {}
  active.abort.abort()
  clearTimeout(active.deadline)
  active.pc?.close()
  active.stream?.getTracks().forEach((track) => track.stop())
  wake?.release().catch(() => {})
  wake = null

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
  el('start').disabled = false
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
}

async function start() {
  if (session) return
  if (!navigator.mediaDevices?.getUserMedia) return notify('Open this page over HTTPS to share the camera.')
  const active = { abort: new AbortController(), lens: el('lens').value, height: Number(el('quality').value) }
  session = active
  el('start').disabled = true
  status('Opening camera')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: constraints(active.lens, active.height),
      audio: el('mic').checked
    })
    if (active !== session) return stream.getTracks().forEach((track) => track.stop())
    active.stream = stream
    observeVideo(stream.getVideoTracks()[0], active)
    el('local').srcObject = stream
    el('placeholder').hidden = true
    el('mute').hidden = !stream.getAudioTracks().length
    el('mute').textContent = 'Mute mic'
    status('Connecting')
    active.deadline = setTimeout(() => {
      if (session === active) end('Media timed out. Check the server address and UDP access.')
    }, 23000)

    const signal = active.abort.signal
    const room = await api('/meetings/v1', 'POST', {}, el('key').value.trim(), signal)
    if (active !== session) return
    room.origin = origin
    active.room = room
    const pc = (active.pc = new RTCPeerConnection())

    pc.onconnectionstatechange = () => {
      if (session !== active) return
      if (pc.connectionState === 'failed') return end('Camera disconnected. Start a new meeting.')
      if (pc.connectionState === 'disconnected') status('Reconnecting')
      if (pc.connectionState !== 'connected') return

      clearTimeout(active.deadline)
      status('Live', true)
      links = {
        link: invite(room, origin),
        code: meetingCode(room),
        watch: invite(room, origin, false),
        device: `${origin}/meetings/${room.id}#device=${room.deviceToken}`
      }
      el('create').hidden = true
      el('room').textContent = room.id
      el('live').hidden = el('tools').hidden = false
      document.body.classList.add('broadcast')
      stayAwake()
    }
    await negotiate(pc, room, signal, stream, active.height === 1080 ? 5000000 : active.height === 720 ? 3000000 : 1400000)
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
  if (!active) return
  el('flip').disabled = true
  const old = active.stream.getVideoTracks()[0]
  const sender = active.pc.getSenders().find((s) => s.track === old)
  const target = active.lens === 'environment' ? 'user' : 'environment'
  let replacement
  try {
    // Mobile browsers often permit only one camera at a time.
    old.stop()
    const stream = await navigator.mediaDevices.getUserMedia({ video: constraints(target, active.height) })
    replacement = stream.getVideoTracks()[0]
    if (active !== session) return replacement.stop()
    await sender.replaceTrack(replacement)
    if (active !== session) return replacement.stop()

    active.stream.removeTrack(old)
    active.stream.addTrack(replacement)
    observeVideo(replacement, active)
    active.lens = el('lens').value = target
    el('local').srcObject = active.stream
  } catch {
    replacement?.stop()
    if (active === session) end('Camera switch failed. Choose a lens and start again.')
  } finally {
    el('flip').disabled = false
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
el('end').onclick = () => end('Meeting ended')
document.addEventListener('visibilitychange', stayAwake)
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
