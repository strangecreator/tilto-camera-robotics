import russian from './ru.js'
import { cameraFlow } from './wake.js'
import { mediaMetrics } from '/shared/metrics.js'
import { diagnostics } from '/shared/diagnostics.js'
import { initLanguage, setLabel, setText, t } from '../language.js'
import { api, boardCode, meetingCode, negotiate, parseInvite } from '/shared/meeting.js'

initLanguage(russian)

const el = (id) => document.getElementById(id)
const origin = location.origin
let session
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
  wakeLock: 111,
  cameraRestart: 112,
  micPermission: 113,
  micCapture: 114,
  micSender: 115,
  cameraSwitch: 116
}

function recordError(active, reason, error) {
  active.log.event('error', { reason, code: error?.status || 0 })
}

function notify(message, temporary = false) {
  const box = el(!el('invite').hidden ? 'inviteNotice' : el('live').hidden ? 'notice' : 'liveNotice')
  clearTimeout(box.timer)
  box.classList.toggle('info', temporary)
  setText(box, message)

  if (temporary) box.timer = setTimeout(() => setText(box, ''), 3500)
}

function blocked(error) {
  return ['NotAllowedError', 'SecurityError'].includes(error.name)
}

function deviceError(device, error) {
  if (blocked(error)) return `${device} access blocked. Check this site’s permissions and your browser’s ${device.toLowerCase()} access in system settings.`
  if (error.name === 'NotFoundError') return `No ${device.toLowerCase()} found. Check the device and try again.`
  if (error.name === 'OverconstrainedError') return `${device} settings unavailable. Try a different setting.`
  if (['NotReadableError', 'AbortError'].includes(error.name)) {
    return `${device} could not start. Close other apps using the ${device.toLowerCase()} and retry.`
  }
  return `${device} unavailable. Check your device and try again.`
}

function iconButton(id, label, off) {
  const button = el(id)
  setLabel(button, label)
  button.classList.toggle('off', Boolean(off))
}

function reportMic(active, message) {
  if (active !== session) return

  setText(el('micNotice'), message)
  iconButton('mute', message ? 'Retry microphone' : 'Mute microphone', !!message)
}

async function openMic(active) {
  let track
  try {
    const audio = await navigator.mediaDevices.getUserMedia({ audio: true })
    track = audio.getAudioTracks()[0]
    if (active !== session) return track?.stop()
    if (!track || track.readyState !== 'live') throw new DOMException('Missing audio', 'NotFoundError')
  } catch (error) {
    if (active !== session) return
    recordError(active, blocked(error) ? failure.micPermission : failure.micCapture, error)
    reportMic(active, deviceError('Microphone', error) + ' Tap the microphone to retry.')
    return
  }

  const peer = active.peer
  if (active.room) {
    // The initial offer reserved an audio sender so receivers keep the same video and control connections.
    try {
      const audio = peer?.pc.getTransceivers().find((item) => item.receiver.track.kind === 'audio')
      if (!audio || peer.pc.connectionState !== 'connected') throw new Error()
      await audio.sender.replaceTrack(track)
      if (active !== session || peer !== active.peer) throw new Error()
    } catch (error) {
      track.stop()
      if (active !== session) return
      recordError(active, failure.micSender, error)
      reportMic(active, 'Microphone disconnected. Retry when the meeting reconnects.')
      return
    }
    active.log.event('unmute', { reason: 2 })
  }

  active.stream.addTrack(track)
  observeTrack(track, active)
  reportMic(active, '')
  track.addEventListener('ended', () => {
    if (active !== session || !active.stream.getAudioTracks().includes(track)) return
    active.stream.removeTrack(track)
    reportMic(active, 'Microphone disconnected. Tap the microphone to retry.')
  }, { once: true })
}

function status(message, live = false) {
  setText(el('status'), message)
  el('status').classList.toggle('live', live)
}

async function stayAwake(retry = false) {
  const active = session
  if (!active?.stream || document.hidden || !navigator.wakeLock || active.waking) return
  if (active.wake && !active.wake.released) return

  clearTimeout(active.relock)
  active.waking = true
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (active !== session || document.hidden) return await lock.release()

    const obtained = performance.now()
    active.wake = lock
    lock.addEventListener('release', () => {
      if (active !== session || active.wake !== lock) return
      active.wake = null
      if (document.hidden) return

      // Some power-saving modes immediately revoke every new lock.
      if (retry && performance.now() - obtained < 10000) {
        recordError(active, failure.wakeLock)
        return
      }

      active.log.event('retry', { reason: failure.wakeLock })
      active.relock = setTimeout(() => {
        if (active !== session) return
        stayAwake(true)
      }, 1000)
    }, { once: true })
  } catch {
    if (active === session && !document.hidden) recordError(active, failure.wakeLock)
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
  el('meetingCode').value = el('boardCode').value = ''
  setText(el('liveNotice'), '')
  setText(el('micNotice'), '')

  active.abort.abort()
  clearTimeout(active.deadline)
  clearTimeout(active.cameraRetry)
  clearTimeout(active.retry)
  clearTimeout(active.relock)
  clearTimeout(active.cameraCheck)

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
  notify(message, message === 'Meeting ended' || message === 'Cancelled')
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
  if (camera) {
    active.log.track(track)
    active.device = track.getSettings?.().deviceId
  }

  track.onended = () => {
    if (!current()) return
    active.log.event('ended', { reason })
    if (camera) {
      if (active.peer) cameraStatus(active)
      checkCamera(active)
    }
  }
  track.onmute = track.onunmute = (event) => {
    if (!current()) return
    active.log.event(event.type, { reason })
    if (camera) {
      if (active.peer) cameraStatus(active)
      checkCamera(active)
    }
  }
}

function preview(active) {
  const video = el('local')
  const camera = active.stream.getVideoTracks()[0]
  if (active.preview !== undefined) video.cancelVideoFrameCallback(active.preview)
  video.srcObject = active.stream
  active.frames = 0

  function frame(now) {
    if (session !== active || camera !== active.stream.getVideoTracks()[0]) return
    active.frames++
    active.log.frame(now)
    active.preview = video.requestVideoFrameCallback(frame)
  }

  if (video.requestVideoFrameCallback) active.preview = video.requestVideoFrameCallback(frame)
}

async function frameSample(active) {
  const sample = { at: performance.now() }
  if (el('local').requestVideoFrameCallback) sample.rendered = active.frames
  if (!active.peer) return sample

  try {
    const report = await active.peer.pc.getStats()
    const { captured, encoded } = mediaMetrics(report, true)
    sample.captured = captured
    sample.encoded = encoded
  } catch {
    // Closing a peer can interrupt the stats request.
  }
  return sample
}

// Check once after a wake or track change. A second stall needs a user gesture
// so revoking access or throttling a tab cannot cause a repeated restart loop.
function checkCamera(active) {
  clearTimeout(active.cameraCheck)
  if (session !== active || document.hidden || active.flipping || active.cameraOff || active.needsTap) return

  const camera = active.stream.getVideoTracks()[0]
  const peer = active.peer
  const first = frameSample(active)
  const current = () =>
    active === session && !document.hidden && !active.flipping && active.cameraCheck === timer && active.peer === peer

  const timer = setTimeout(async () => {
    if (!current()) return
    if (camera?.readyState === 'live' && !camera.muted) {
      const [before, after] = await Promise.all([first, frameSample(active)])
      if (!current()) return

      const flow = cameraFlow(before, after)
      if (flow !== 'stalled') {
        if (flow === 'moving') active.restarted = false
        active.checking = false
        if (peer) cameraStatus(active)
        return
      }
    }

    active.log.event('stall', { reason: failure.cameraRestart })
    if (active.restarted) return requireCameraTap(active)
    replaceCamera(active, active.lens)
  }, camera?.readyState === 'ended' ? 250 : 2500)

  active.cameraCheck = timer
}

function requireCameraTap(active) {
  active.needsTap = true
  cameraStatus(active)
  notify('Tap the preview to retry the camera.')
}

function resumePreview(event) {
  const active = session
  if (!active?.stream) return
  const video = el('local')
  if (document.hidden) active.checking = true
  if (active.peer) cameraStatus(active)
  if (document.hidden) {
    clearTimeout(active.cameraCheck)
    clearTimeout(active.relock)
    return
  }

  stayAwake()
  if (active.flipping || active.cameraOff) return
  if (active.needsTap) {
    if (event?.type === 'click') replaceCamera(active, active.lens)
    return
  }

  checkCamera(active)
  if (!video.paused || active.resuming) return
  active.resuming = true
  video
    .play()
    .catch((error) => {
      if (active !== session || document.hidden || active.flipping || error.name === 'AbortError') return
      recordError(active, failure.preview)
      notify('Tap the camera preview to resume playback.', true)
    })
    .finally(() => {
      active.resuming = false
    })
}

function cameraStatus(active) {
  const connected = active.peer?.pc.connectionState === 'connected'
  el('flip').disabled = !connected || active.flipping || active.cameraOff || active.needsTap
  el('videoToggle').disabled = active.flipping || (!connected && active.cameraOff)
  const off = active.cameraOff || active.needsTap
  iconButton('videoToggle', off ? 'Turn camera on' : 'Turn camera off', off)

  const camera = active.stream.getVideoTracks()[0]
  const paused =
    document.hidden || el('local').paused || active.flipping || active.needsTap ||
    camera?.readyState !== 'live' || !camera.enabled || camera.muted
  const live = connected && !paused && !active.checking
  if (active.live !== live) active.log.event(live ? 'live' : 'pause')
  active.live = live

  if (active.needsTap) status('Tap to retry')
  else if (!connected) status(active.peer && el('live').hidden && !active.retries ? 'Connecting' : 'Reconnecting')
  else if (active.cameraOff) status('Camera off')
  else if (paused) status('Camera paused')
  else if (active.checking) status('Resuming camera')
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
  resumePreview()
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

function serverError(error) {
  if (!error.status) return 'Meeting server unavailable. Check your connection and retry.'
  if (error.message.startsWith('Server returned HTTP ')) return 'HTTP ' + error.status

  return error.message
}

function retry(active, peer, error) {
  if (session !== active || active.peer !== peer) return
  if (error) recordError(active, failure.negotiation, error)

  // The relay can still be releasing the previous publisher (409).
  if (error?.status && error.status < 500 && ![408, 409, 429].includes(error.status)) return end(serverError(error))

  closePeer(active)
  interrupted(active)
  const delay = Math.min(500 * 2 ** active.retries++, 4000)
  active.log.event('retry', { attempt: active.retries, code: error?.status || 0 })
  active.retry = setTimeout(() => publish(active), delay)
}

async function publish(active) {
  if (active !== session || active.peer || active.flipping) return
  if (!active.cameraOff && active.stream.getVideoTracks()[0]?.readyState !== 'live') return checkCamera(active)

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
    // Keep an empty sender across a reconnect so only the operator can reopen the camera.
    if (active.cameraOff) {
      pc.addTransceiver('video', {
        direction: 'sendonly',
        streams: [active.stream],
        sendEncodings: [{ maxBitrate: rate, maxFramerate: 30 }]
      })
    }

    // Reserve an audio sender so Retry mic can attach without renegotiating.
    if (!active.stream.getAudioTracks().length) {
      pc.addTransceiver('audio', { direction: 'sendonly', streams: [active.stream] })
    }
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
    useMic: el('mic').checked,
    height: Number(el('quality').value),
    retries: 0,
    flipping: false,
    cameraOff: false,
    needsTap: false,
    live: false
  }
  session = active
  if (!navigator.mediaDevices?.getUserMedia) {
    recordError(active, failure.unavailable)
    return end('Open this page over HTTPS to share the camera.')
  }

  notify('')
  el('start').hidden = true
  el('cancel').hidden = false
  status('Opening camera')

  try {
    const video = constraints(active.lens, active.height)
    const stream = await navigator.mediaDevices.getUserMedia({ video })
    if (active !== session) return stream.getTracks().forEach((track) => track.stop())

    active.stream = stream
    observeTrack(stream.getVideoTracks()[0], active)
    stayAwake()
    preview(active)
    el('placeholder').hidden = true
    iconButton('mute', 'Unmute microphone', true)
    el('mute').disabled = false
    if (active.useMic) {
      status('Opening mic')
      await openMic(active)
      if (active !== session) return
    }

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
    links = { code: meetingCode(room), device: boardCode(room) }
    el('meetingCode').value = links.code
    el('boardCode').value = links.device

    await publish(active)
  } catch (error) {
    if (session !== active) return
    if (!active.stream) {
      recordError(active, blocked(error) ? failure.permission : failure.capture, error)
      return end(deviceError('Camera', error))
    }

    recordError(active, failure.room, error)
    if (error.status === 401 || error.status === 403) {
      end('Check the server access key and try again.')
      el('key').focus()
    } else {
      end(serverError(error))
    }
  }
}

function videoSender(peer) {
  return peer?.pc.getTransceivers().find((item) => item.receiver.track.kind === 'video')?.sender
}

async function signalCamera(active, off) {
  const url = '/stream/v1/' + active.room.id + '/camera'
  const timeout = new AbortController()
  const cancel = () => timeout.abort()
  const timer = setTimeout(cancel, 4000)
  active.abort.signal.addEventListener('abort', cancel, { once: true })
  try {
    await api(url, 'POST', { off }, active.room.publishToken, timeout.signal)
    return true
  } catch (error) {
    if (active === session) recordError(active, failure.cameraSwitch, error)
    return false
  } finally {
    clearTimeout(timer)
    active.abort.signal.removeEventListener('abort', cancel)
  }
}

function announceOff(active) {
  // A retry can still be in flight when the user asks to turn video back on.
  active.offRequest = signalCamera(active, true).then((accepted) => {
    if (accepted || session !== active || !active.cameraOff) return
    active.cameraRetry = setTimeout(() => announceOff(active), 3000)
  })
  return active.offRequest
}

async function turnOffCamera(active) {
  const peer = active.peer
  active.cameraOff = true
  active.flipping = true
  active.checking = active.needsTap = false
  clearTimeout(active.cameraCheck)
  active.log.event('mute', { reason: failure.cameraSwitch })

  const video = el('local')
  if (active.preview !== undefined) video.cancelVideoFrameCallback(active.preview)
  active.preview = undefined
  video.srcObject = null
  el('placeholder').hidden = false

  for (const track of active.stream.getVideoTracks()) {
    active.stream.removeTrack(track)
    track.stop()
  }
  active.log.track(null)
  cameraStatus(active)

  // Hardware capture is already stopped. The microphone stays on the same connection.
  const sent = announceOff(active)
  try {
    await videoSender(peer)?.replaceTrack(null)
  } catch (error) {
    if (active === session) recordError(active, failure.cameraSwitch, error)
  }
  await sent
  active.flipping = false
  if (active !== session) return
  cameraStatus(active)
  if (!active.peer) publish(active)
}

el('videoToggle').onclick = () => {
  const active = session
  if (!active?.room || active.flipping) return
  notify('')
  if (active.cameraOff || active.needsTap) replaceCamera(active, active.lens, true)
  else turnOffCamera(active)
}

el('flip').onclick = () => {
  const active = session
  if (active?.peer?.pc.connectionState === 'connected' && !active.cameraOff) {
    replaceCamera(active, active.lens === 'environment' ? 'user' : 'environment')
  }
}

async function replaceCamera(active, target, manual = false) {
  if (active !== session || document.hidden || active.flipping || (active.cameraOff && !manual)) return

  const peer = active.peer
  const old = active.stream.getVideoTracks()[0]
  const sender = videoSender(peer)
  const same = target === active.lens
  const reason = active.cameraOff ? failure.cameraSwitch : same ? failure.cameraRestart : failure.flip
  const video = constraints(target, active.height)
  if (same && active.device) video.deviceId = { exact: active.device }

  clearTimeout(active.cameraCheck)
  if (active.needsTap) notify('')
  active.restarted = same
  active.checking = same
  active.needsTap = false
  active.flipping = true
  active.log.event(same ? 'retry' : 'flip', { reason })
  cameraStatus(active)

  let replacement
  try {
    // Mobile browsers often permit only one camera. Keep the mic and its mute state.
    if (old) {
      old.onended = old.onmute = old.onunmute = null
      old.stop()
    }

    const stream = await navigator.mediaDevices.getUserMedia({ video })
    replacement = stream.getVideoTracks()[0]
    if (active !== session) return replacement.stop()

    if (active.cameraOff) {
      await active.offRequest
      if (active !== session) return replacement.stop()
      clearTimeout(active.cameraRetry)
      const accepted = await signalCamera(active, false)
      if (active !== session) return replacement.stop()
      if (!accepted) {
        replacement.stop()
        notify('Camera is off. Check the connection and tap the camera to retry.')
        void announceOff(active)
        return
      }
      active.cameraOff = false
      active.log.event('unmute', { reason: failure.cameraSwitch })
    }

    if (old) active.stream.removeTrack(old)
    active.stream.addTrack(replacement)
    observeTrack(replacement, active)
    active.lens = el('lens').value = target
    el('placeholder').hidden = true
    preview(active)

    // A handoff during the permission prompt can retire the original sender.
    if (peer && active.peer === peer) {
      try {
        if (!sender) throw new Error('Video sender unavailable')
        await sender.replaceTrack(replacement)
      } catch {
        if (active !== session || active.peer !== peer) return
        recordError(active, reason)
        retry(active, peer)
      }
    }
  } catch (error) {
    replacement?.stop()
    if (active === session) {
      recordError(active, reason, error)
      if (active.cameraOff) notify(deviceError('Camera', error))
      else requireCameraTap(active)
    }
  } finally {
    active.flipping = false
    if (active === session) {
      resumePreview()
      if (!active.needsTap && active.room && !active.peer) {
        clearTimeout(active.retry)
        publish(active)
      }
    }
  }
}

el('mute').onclick = async () => {
  const active = session
  if (!active?.stream) return

  const track = active.stream.getAudioTracks()[0]
  if (!track) {
    el('mute').disabled = true
    try {
      await openMic(active)
    } finally {
      if (active === session) el('mute').disabled = false
    }
    return
  }

  track.enabled = !track.enabled
  active.log.event(track.enabled ? 'unmute' : 'mute', { reason: 2 })
  iconButton('mute', track.enabled ? 'Mute microphone' : 'Unmute microphone', !track.enabled)
}

for (const button of document.querySelectorAll('[data-copy]')) {
  const input = button.parentElement.querySelector('input')

  if (input) input.onclick = () => input.select()

  button.onclick = async () => {
    const field = button.dataset.copy
    const value = links[field]

    if (!value) return

    try {
      await navigator.clipboard.writeText(value)

      if (links[field] !== value) return

      clearTimeout(button.timer)
      setText(button, 'Copied')
      button.timer = setTimeout(() => setText(button, 'Copy code'), 1600)
    } catch {
      if (links[field] !== value) return
      if (!input) return window.prompt(t('Copy the meeting code'), value)

      input.focus()
      input.select()
      notify('Use Copy on the selected code.', true)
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
    history.replaceState(history.state, '', location.pathname + location.search)
    el('key').value = key
  }
}

if (location.hash || location.pathname.split('/')[2]) {
  el('capture').hidden = true
  el('invite').hidden = false

  try {
    const invitation = new URL(location.href)
    invitation.searchParams.delete('lang')
    invitation.searchParams.delete('ln')
    const room = parseInvite(invitation.href)
    el('inviteId').textContent = room.id
    links.code = meetingCode(room)
  } catch {
    setText(el('inviteId'), 'Incomplete invitation')
    setText(el('invite').querySelector('p'), 'Ask the sender for a new meeting code.')
    el('invite').querySelector('button').hidden = true
  }
}
