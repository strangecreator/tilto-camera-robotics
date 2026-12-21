import { controls } from './controls.js'
import { el, track } from './instruments.js'
import { videoOutput } from './stabilizer.js'
import { negotiate, parseInvite, serverAddress } from '/shared/meeting.js'

const defaults = {
  speed: 1,
  path: 'best',
  response: 'smooth',
  steady: 'steady',
  strength: 90,
  smoothing: 180,
  margin: 7,
  server: '',
  feed: '',
  instruments: true,
  fill: false,
  volume: 80,
  sensitivity: 1
}
const preferences = 'tilto.receiver.v1'
const settings = { ...defaults }
try {
  const saved = JSON.parse(localStorage.getItem(preferences))
  for (const key of Object.keys(defaults)) if (typeof saved?.[key] === typeof defaults[key]) settings[key] = saved[key]
} catch {
  // A fresh profile can always open a pasted meeting URL.
}

const video = el('video')
const stage = el('stage')
const desktop = window.tiltoDesktop
let call,
  lastFrame = 0,
  checking = false,
  installing = false

function message(text) {
  el('message').textContent = text
  el('message').hidden = !text
}

function save() {
  try {
    localStorage.setItem(preferences, JSON.stringify(settings))
  } catch {
    message('Settings are available for this session only.')
  }
}

function connection(text, kind = '') {
  el('connection').textContent = text
  el('connection').className = 'tag ' + kind
}

function standby(title, hint) {
  el('emptyTitle').textContent = title
  el('emptyHint').textContent = hint
  el('idle').hidden = false
  stage.classList.remove('streaming')
}

const fresh = () =>
  !!call && call.pc?.connectionState === 'connected' && lastFrame > 0 && performance.now() - lastFrame < 650
const output = videoOutput(video, el('frame'), stage, settings, (now, size, fps, zoom, locked) => {
  if (!call) return
  lastFrame = now
  if (!el('idle').hidden) {
    el('idle').hidden = true
    stage.classList.add('streaming')
    connection('Live', 'live')
    arm.draw()
  }
  el('resolution').textContent = [size, fps ? fps + ' fps' : '', zoom.toFixed(2) + '×'].filter(Boolean).join('  ·  ')
  el('tracking').textContent = locked ? 'Tracking' : 'Low detail'
})
const arm = controls(settings, output, fresh, message)

function leave(reason = '') {
  const old = call
  if (!old) return
  arm.disconnect()
  call = null
  old.abort.abort()
  clearInterval(old.watchdog)
  old.pc?.close()
  output.stop()
  video.srcObject = null
  lastFrame = 0
  el('inCall').hidden = true
  el('joinForm').hidden = false
  el('resolution').textContent = ''
  el('tracking').textContent = 'Waiting for video'
  el('id').textContent = ''
  el('update').disabled = false
  connection('Offline')
  standby('Waiting for a camera', 'Start a meeting on the phone and paste its link in the panel.')
  message(reason)
}

function audio() {
  el('audio').textContent = video.muted ? 'Unmute' : 'Mute'
}

async function play() {
  try {
    await video.play()
  } catch {
    if (!call) return
    video.muted = true
    audio()
    await video.play().catch(() => message('Playback paused. Click Unmute to resume.'))
  }
}

async function subscribe(room) {
  const active = (call = { abort: new AbortController() })
  el('joinForm').hidden = true
  el('inCall').hidden = false
  el('id').textContent = room.id
  el('update').disabled = true
  el('link').value = ''
  connection('Joining', 'busy')
  standby('Connecting…', 'Waiting for the first video frame.')
  message('')
  video.muted = false
  audio()

  const start = performance.now()
  active.watchdog = setInterval(() => {
    if (active !== call) return
    const elapsed = performance.now() - (lastFrame || start)
    if (elapsed > (lastFrame ? 10000 : 23000)) return leave('No video received. Check the phone and rejoin.')
    if (lastFrame && !fresh() && el('idle').hidden) {
      arm.stop()
      connection('Paused', 'busy')
      standby('Video interrupted', 'Motion control paused. Waiting for the camera.')
    }
  }, 150)

  try {
    while (call === active) {
      const pc = (active.pc = new RTCPeerConnection())
      const stream = new MediaStream()
      video.srcObject = stream
      pc.ontrack = (event) => {
        if (call !== active || pc !== active.pc) return
        stream.addTrack(event.track)
        play()
      }
      pc.onconnectionstatechange = () => {
        if (call !== active || active.pc !== pc) return
        if (['failed', 'closed'].includes(pc.connectionState)) leave('Meeting ended or connection lost.')
        if (pc.connectionState === 'disconnected') arm.stop()
      }

      try {
        await negotiate(pc, room, active.abort.signal)
      } catch (error) {
        if (error.status !== 409 || performance.now() - start > 12000) throw error
        active.pc = null
        pc.close()
        await new Promise((resolve) => setTimeout(resolve, 550))
        continue
      }
      if (call !== active) return
      output.start()
      arm.connect(room)
      break
    }
  } catch (error) {
    if (call === active) leave(error.message)
  }
}

el('joinForm').onsubmit = (event) => {
  event.preventDefault()
  if (call || installing) return
  try {
    subscribe(parseInvite(el('link').value, settings.server))
  } catch (error) {
    message(error.message)
  }
}
el('leave').onclick = () => leave()
window.addEventListener('pagehide', () => leave())
el('audio').onclick = () => {
  video.muted = !video.muted
  audio()
  play()
}

function sliders() {
  for (const [key, unit] of Object.entries({ speed: '×', strength: '%', smoothing: ' ms', margin: '%' })) {
    const input = el(key)
    input.value = settings[key]
    const paint = () => {
      input.nextElementSibling.textContent = Number(input.value).toFixed(key === 'speed' ? 1 : 0) + unit
      track(input)
    }
    input.oninput = () => {
      settings[key] = Number(input.value)
      paint()
      save()
    }
    paint()
  }
}

function choices() {
  for (const key of ['path', 'response', 'steady']) {
    for (const button of el(key).querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(settings[key] === button.dataset.value))
      button.onclick = () => {
        settings[key] = button.dataset.value
        choices()
        arm.draw()
        save()
        if (key === 'steady') output.reset()
      }
    }
  }
  el('filters').hidden = settings.steady === 'raw'
}

el('defaults').onclick = () => {
  for (const key of ['strength', 'smoothing', 'margin']) settings[key] = defaults[key]
  sliders()
  output.reset()
  save()
}

function apply() {
  el('hud').hidden = !settings.instruments
  video.volume = settings.volume / 100
  output.resize()
}

const fields = ['server', 'feed', 'instruments', 'fill', 'volume', 'sensitivity']
function panel(open) {
  if (open) arm.stop()
  el('controls').hidden = open
  el('preferences').hidden = !open
  el('settings').setAttribute('aria-pressed', String(open))
  el('error').textContent = ''
  if (open) {
    for (const key of fields) {
      const prop = typeof defaults[key] === 'boolean' ? 'checked' : 'value'
      el(key)[prop] = settings[key]
    }
  }
  arm.draw()
}

el('settings').onclick = () => panel(el('preferences').hidden)
el('cancel').onclick = () => panel(false)
el('preferences').onsubmit = (event) => {
  event.preventDefault()
  const next = {}
  for (const key of fields) {
    const input = el(key)
    next[key] =
      input.type === 'checkbox' ? input.checked : input.type === 'range' ? Number(input.value) : input.value.trim()
  }
  try {
    if (next.server) next.server = serverAddress(next.server)
    if (next.feed) next.feed = serverAddress(next.feed, true)
  } catch (error) {
    el('error').textContent = error.message
    return
  }
  const changed = next.server !== settings.server || next.feed !== settings.feed
  Object.assign(settings, next)
  save()
  apply()
  panel(false)
  if (changed) check()
}

function feed() {
  if (settings.feed) return serverAddress(settings.feed, true)
  if (settings.server) return serverAddress(settings.server) + '/updates/'
  return ''
}

async function check() {
  if (!desktop || installing) return
  const serial = (checking = Symbol())
  el('update').hidden = true
  el('check').disabled = true
  try {
    const url = feed()
    if (!url) {
      el('updateStatus').textContent = 'Save a server or update directory to check for releases.'
      return
    }
    el('updateStatus').textContent = 'Checking for updates…'
    const result = await desktop.checkUpdate(url)
    if (serial !== checking) return
    el('updateStatus').textContent = result
      ? 'Version ' + result.version + ' available. Leave any active call to update.'
      : 'Up to date'
    el('update').hidden = !result
    el('update').title = result ? 'Install ' + result.version : ''
  } catch (error) {
    if (serial === checking) el('updateStatus').textContent = error.message
  } finally {
    if (serial === checking) el('check').disabled = false
  }
}

el('check').onclick = check
el('update').onclick = async () => {
  if (call || installing) return
  installing = el('update').disabled = el('join').disabled = true
  el('update').textContent = 'Updating…'
  try {
    if (await desktop.installUpdate()) return
  } catch (error) {
    panel(true)
    el('updateStatus').textContent = error.message
  }
  installing = el('update').disabled = el('join').disabled = false
  el('update').textContent = 'Update'
}
el('version').textContent = desktop ? 'Tilto ' + desktop.version : 'Browser receiver'
el('check').hidden = !desktop
el('feed').disabled = !desktop
sliders()
choices()
apply()
check()
setInterval(check, 6 * 60 * 60 * 1000)
