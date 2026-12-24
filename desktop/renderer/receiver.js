import russian from './ru.js'
import { controls } from './controls.js'
import { setupArmView } from './arm-view.js'
import { videoOutput } from './stabilizer.js'
import { decimal, el, track, showToggle } from './instruments.js'
import { subscription } from './subscription.js'
import { checkRelease, updateIssue } from './update-check.js'
import { defaults, deployment, settings, save, preferences, updateDirectory } from './preferences.js'

import { parseInvite, parseControlCode } from '/shared/meeting.js'
import { initLanguage, setAttribute, setText, t } from '/shared/language.js'
import { diagnostics as startDiagnostics, downloadDiagnostics } from '/shared/diagnostics.js'

settings.language = initLanguage(russian, settings.language)

const video = el('video')
const stage = el('stage')
const desktop = window.tiltoDesktop
let diagnostics
let call,
  meeting,
  operatorToken,
  checking,
  installing = false

function showIssue(element, text) {
  const match = /^(Update server|Server) returned HTTP (\d{3})\.$/.exec(text)

  if (match) setText(element, match[1] + ' returned HTTP {code}.', { code: match[2] })
  else setText(element, text)
}

function message(text) {
  showIssue(el('message'), text)
  el('message').hidden = !text
}

function connection(text, kind = '') {
  setText(el('connection'), text)
  el('connection').className = 'tag ' + kind
}

function standby(title, hint, covered = false) {
  el('videoNotice').hidden = true
  setText(el('emptyTitle'), title)
  setText(el('emptyHint'), hint)
  stage.classList.remove('streaming')
  stage.classList.toggle('covered', covered)
  el('idle').hidden = false
}

const output = videoOutput(video, el('frame'), stage, settings, (now, size, fps, zoom, locked) => {
  if (!call?.frame(now)) return
  el('resolution').textContent = [size, fps ? fps + ' ' + t('fps') : '', decimal(zoom, 2) + '×'].filter(Boolean).join('  ·  ')
  setText(el('tracking'), locked ? 'Tracking' : 'Low detail')
})

const showArm = setupArmView(settings, () => save(message))
const arm = controls(
  settings,
  output,
  () => !!call?.fresh(),
  message,
  (name, data) => diagnostics?.event(name, data),
  unpair,
  showArm
)

function setPanelVisible(visible) {
  const panel = el('rightPanel')
  if (panel.hidden === !visible) return
  arm.hold()
  // Keep the same Stop action available over the video, outside its drag surface.
  if (visible) el('enable').after(el('stop'))
  else el('showPanel').before(el('stop'))
  panel.hidden = !visible
  el('videoControls').hidden = visible
  el(visible ? 'hidePanel' : 'showPanel').focus({ preventScroll: true })
}

el('hidePanel').onclick = () => setPanelVisible(false)
el('showPanel').onclick = () => setPanelVisible(true)
el('moveArmView').addEventListener('click', () => {
  if (el('armLeft').hidden) setPanelVisible(true)
})

function showCodes() {
  setPanelVisible(true)
  const joined = !!meeting
  el('inCall').hidden = !joined
  el('id').textContent = meeting?.id || ''
  el('joinForm').hidden = !!operatorToken
  el('join').hidden = joined
  el('link').hidden = el('link').disabled = joined
  el('link').value = el('controlCode').value = ''
  setAttribute(el('controlCode'), 'placeholder', joined ? 'Control code' : 'Control code (optional)')
  el('pairArm').hidden = !joined
  el('pairArm').disabled = true
  el('unpairArm').hidden = !operatorToken
  arm.draw()
}

function unpair(reason = '') {
  arm.disconnect()
  operatorToken = null
  showCodes()
  message(reason)
}

function leave(reason = '') {
  if (!call) return
  call.close()
  void diagnostics.close()
  diagnostics = null
  call = meeting = operatorToken = null
  showCodes()
  el('update').disabled = false
  connection('Offline')
  standby('Waiting for a camera', 'Start a meeting on the phone and paste its code in the panel.')
  message(reason)
}

function audio() {
  setText(el('audio'), video.muted ? 'Unmute' : 'Mute')
}

async function play(stream) {
  if (video.srcObject !== stream) video.srcObject = stream
  if (stream.getAudioTracks().length) el('audio').disabled = false
  try {
    await video.play()
  } catch {
    if (video.srcObject !== stream) return
    diagnostics?.event('error', { reason: 201 })
    video.muted = true
    audio()
    await video.play().catch(() => {
      if (stream === video.srcObject) message('Playback paused. Click Unmute to resume.')
    })
  }
}

function subscribe(room) {
  meeting = room
  showCodes()
  el('update').disabled = true
  connection('Joining', 'busy')
  standby('Connecting…', 'Waiting for the first video frame.')
  message('')
  video.muted = false
  audio()

  el('audio').disabled = true
  diagnostics = startDiagnostics('subscribe', () => ({
    steady: Number(settings.steady === 'steady'),
    active: Number(stage.classList.contains('active')),
    paused: Number(video.paused)
  }))
  diagnostics.attach(room)
  call = subscription(
    room,
    {
      play,
      start: output.start,
      picture() {
        el('idle').hidden = true
        stage.classList.remove('covered')
        stage.classList.add('streaming')
      },
      live() {
        el('videoNotice').hidden = true
        connection('Live', 'live')
        arm.connect(room, operatorToken)
        arm.draw()
      },
      end: leave,
      wait(state, hint) {
        arm.stop()
        connection(state, 'busy')
        if (state === 'Paused') {
          setText(el('videoHint'), hint)
          el('videoNotice').hidden = false
        } else if (state === 'Camera off' || state === 'Resuming') {
          standby(state, hint, true)
          el('resolution').textContent = ''
          setText(el('tracking'), 'Waiting for video')
          output.reset()
        } else {
          standby('Reconnecting…', hint)
        }
      },
      detach() {
        arm.disconnect()
        output.stop()
        el('audio').disabled = true
        video.srcObject = null
        el('resolution').textContent = ''
        setText(el('tracking'), 'Waiting for video')
      }
    },
    diagnostics
  )
}

el('controlCode').oninput = () => {
  el('pairArm').disabled = !el('controlCode').value.trim()
}

el('joinForm').onsubmit = (event) => {
  event.preventDefault()
  const code = el('controlCode').value.trim()
  if (installing || operatorToken || (call && !code)) return

  try {
    // Stay bound to the joined meeting even if the user edits Settings during the call.
    const room = meeting || parseInvite(el('link').value, settings.server)
    operatorToken = code ? parseControlCode(code, room, deployment) : null

    if (!call) return subscribe(room)
    showCodes()
    message('')
    arm.connect(room, operatorToken)
  } catch (error) {
    diagnostics?.event('control_error', { reason: 3 })
    message(error.message)
  }
}

el('unpairArm').onclick = () => unpair()
el('leave').onclick = () => leave()
window.addEventListener('pagehide', () => leave())
el('audio').onclick = () => {
  video.muted = !video.muted
  diagnostics?.event(video.muted ? 'mute' : 'unmute', { reason: 2 })
  audio()
  if (video.srcObject) play(video.srcObject)
}

function sliders() {
  for (const [key, unit] of Object.entries({ speed: '×', strength: '%', smoothing: ' ' + t('ms'), margin: '%' })) {
    const input = el(key)
    input.value = settings[key]
    const paint = () => {
      input.nextElementSibling.textContent = decimal(Number(input.value), key === 'speed' ? 1 : 0) + unit
      track(input)
    }
    input.oninput = () => {
      settings[key] = Number(input.value)
      paint()
      save(message)
    }
    paint()
  }
}

for (const key of ['flippedPhone', 'levelHorizon']) {
  el(key).onclick = () => {
    arm.toggleMotion(key)
    save(message)
  }
}

function showStabilization() {
  const enabled = settings.steady === 'steady'
  showToggle('steady', enabled)
  el('filters').hidden = !enabled
}

el('steady').onclick = () => {
  settings.steady = settings.steady === 'steady' ? 'raw' : 'steady'
  showStabilization()
  save(message)
  output.reset()
}

el('defaults').onclick = () => {
  for (const key of ['strength', 'smoothing', 'margin']) settings[key] = defaults[key]
  sliders()
  output.reset()
  save(message)
}

function apply(changed) {
  el('hud').hidden = !settings.instruments
  video.volume = settings.volume / 100
  output.resize()
  if (changed) check()
}

document.addEventListener('tilto:language', sliders)

const panel = preferences(arm, apply, message)

async function check() {
  if (!desktop || installing) return
  const serial = (checking = Symbol())
  el('update').hidden = true
  el('check').disabled = true
  try {
    const url = updateDirectory()
    if (!url) {
      setText(el('updateStatus'), '')
      return
    }
    setText(el('updateStatus'), 'Checking…')
    const result = await checkRelease(
      () => desktop.checkUpdate(url),
      () => serial === checking,
      () => setText(el('updateStatus'), 'Retrying…')
    )

    if (serial !== checking) return
    setText(el('updateStatus'), result ? 'Version {version} available' : 'Up to date', result)
    el('update').hidden = !result
    setAttribute(el('update'), 'title', result ? 'Install {version}' : '', result)
  } catch (error) {
    if (serial === checking) showIssue(el('updateStatus'), updateIssue(error).message)
  } finally {
    if (serial === checking) el('check').disabled = !updateDirectory()
  }
}

el('export').onclick = async () => {
  const hint = el('exportStatus')
  setText(hint, '')
  try {
    const count = await downloadDiagnostics()
    if (!count) setText(hint, 'No sessions recorded yet.')
  } catch {
    setText(hint, 'Could not export the local log.')
  }
}

el('check').onclick = check
el('update').onclick = async () => {
  if (call || installing) return
  el('check').disabled = true
  installing = el('update').disabled = el('join').disabled = true
  setText(el('update'), 'Updating…')
  try {
    if (await desktop.installUpdate(document.documentElement.lang)) return
  } catch (error) {
    setPanelVisible(true)
    panel(true)
    showIssue(el('updateStatus'), updateIssue(error, true).message)
  }
  el('check').disabled = !updateDirectory()
  installing = el('update').disabled = el('join').disabled = false
  setText(el('update'), 'Update')
}
setText(el('version'), desktop ? 'TILTO {version}' : 'Browser receiver', desktop && { version: desktop.version })
el('updates').hidden = !desktop
el('feed').disabled = !desktop
sliders()
showStabilization()
apply()
check()
setInterval(check, 6 * 60 * 60 * 1000)
