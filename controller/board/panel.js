import russian from './ru.js'
import { armStatus } from '../../shared/arm-language.js'
import { initLanguage, setLanguage, setText } from '../../shared/language.js'

const service = window.tiltoBoard
const el = (id) => document.getElementById(id)
let scanning = false
let ports = []
let testOnly = false
let valid = false
let copyTimer
let phase = 'idle'
let notice = ''

function note(id, text) {
  setText(el(id), text || '')
  el(id).hidden = !text
}

function badge(text, kind = '') {
  setText(el('badge'), text)
  el('badge').dataset.kind = kind
}

function drawNotice() {
  el('notice').textContent = armStatus(notice)
  el('notice').hidden = !notice
}

function option(text, value) {
  const item = new Option('', value)
  setText(item, text)
  return item
}

function draw() {
  const port = el('port').value
  const demo = port === 'preview'
  el('connect').disabled = installing || !port || !valid || scanning || phase !== 'idle'
  el('permission').hidden = demo
  if (phase !== 'idle') return
  const missing = ports.length ? 'Connect the USB adapter paired with this arm.' : 'Connect the board by USB and refresh.'
  note('hint', demo ? 'The simulator leaves the arm disconnected.' : !port && !scanning ? missing : '')
  if (scanning) badge('Scanning')
  else if (demo) badge('Simulation', 'demo')
  else if (port) badge('Detected', 'ready')
  else badge('No board')
}

async function scan() {
  if (scanning) return
  scanning = true
  el('port').disabled = el('scan').disabled = true
  draw()
  const previous = el('port').value
  const result = await service.scan()
  ports = result.ports
  testOnly = result.testOnly
  el('port').replaceChildren()
  const compatible = ports.filter((item) => item.compatible)

  if (!compatible.length && !testOnly) el('port').add(option('No matching board', ''))

  for (const { port, label, compatible } of ports) {
    const item = new Option(label, port)
    item.disabled = !compatible
    el('port').add(item)
  }

  el('port').add(option('Arm simulator', 'preview'))
  const selected = compatible.find((item) => item.port === previous) || compatible[0]
  el('port').value = testOnly ? 'preview' : selected?.port || ''
  scanning = false
  el('port').disabled = testOnly
  el('scan').disabled = false
  note('error', result.error)
  draw()
}

el('port').onchange = draw
el('scan').onclick = scan
el('code').oninput = async () => {
  const value = el('code').value
  valid = false
  draw()
  const origin = value.trim() && (await service.inspect(value))
  if (el('code').value !== value) return
  valid = !!origin
  note('origin', origin)
  note('error', value.trim() && !valid ? 'Use the Arm board code from the phone.' : '')
  draw()
}

el('setup').onsubmit = (event) => {
  event.preventDefault()
  if (el('connect').disabled) return
  el('connect').disabled = true
  void service.connect({ code: el('code').value, port: el('port').value, release: el('release').checked })
}

el('stop').onclick = el('cancel').onclick = () => service.disconnect()
el('copy').onclick = async () => {
  if (await service.copy()) {
    setText(el('copy'), 'Copied')
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => setText(el('copy'), 'Copy code'), 1700)
  }
}
el('logs').onclick = async () => {
  if (await service.logs()) note('error', 'Could not open the log folder.')
}

service.listen((state) => {
  phase = state.phase
  drawUpdates()
  el('setup').hidden = phase !== 'idle'
  el('progress').hidden = !['checking', 'pairing', 'closing'].includes(phase)
  el('connected').hidden = phase !== 'paired'
  el('failedLog').hidden = !state.failedLog
  note('error', state.message)

  if (phase === 'paired') {
    badge(state.simulated ? 'Simulation' : 'Paired', state.simulated ? 'demo' : 'ready')
    setText(el('title'), state.simulated ? 'Simulator connected' : 'Arm connected')

    if (el('control').value !== state.code) el('control').value = state.code

    setText(el('operator'), state.active ? 'In control' : state.operator ? 'Connected' : 'Waiting')
    el('holding').textContent = state.engaged + ' / 6'
    notice = ['In control', 'Holding', 'Torque off', 'Stopped'].includes(state.notice) ? '' : state.notice || ''
    drawNotice()
    el('code').value = ''
    valid = false
    note('origin', '')
  } else {
    el('control').value = ''
    setText(el('copy'), 'Copy code')

    if (phase === 'idle') {
      draw()
    } else {
      badge(phase === 'closing' ? 'Stopping' : 'Connecting')
      setText(el('stage'), { checking: 'Checking motors…', pairing: 'Pairing board…', closing: 'Disconnecting…' }[phase])
      el('cancel').disabled = phase === 'closing'
    }
  }
})

let saved = ''
let savedLanguage
let available = ''
let checking = false
let installing = false
let saving = false
let statusText = ''

function drawUpdates() {
  const changedFeed = saved !== el('feed').value.trim()
  const clean = !changedFeed && savedLanguage === el('language').value
  const busy = checking || installing || saving
  const blocked = phase !== 'idle'

  el('discard').disabled = clean || installing || saving
  el('save').disabled = el('discard').disabled || (checking && changedFeed)
  el('check').disabled = busy || !clean || !saved
  el('check').hidden = !!available
  el('update').hidden = !available
  el('update').disabled = busy || blocked || !clean
  el('feed').disabled = el('language').disabled = el('settings').disabled = installing || saving

  const message = available && blocked ? 'Disconnect to install {version}' : statusText
  setText(el('updateStatus'), message, { version: available })
}

async function checkUpdates() {
  if (checking || installing || saving || el('feed').value.trim() !== saved) return

  checking = true
  statusText = 'Checking…'
  drawUpdates()
  const result = await service.check()
  available = result.available || ''
  statusText = result.error || (available ? 'Tilto Board {version} available' : 'Up to date')
  checking = false
  drawUpdates()
}

function settings(open) {
  el('settings').setAttribute('aria-expanded', String(open))
  el('preferences').hidden = !open
  el('feed').value = saved
  el('language').value = savedLanguage
  setLanguage(savedLanguage)
  note('settingsError', '')
  drawUpdates()

  if (open) {
    el('language').focus({ preventScroll: true })
    el('preferences').scrollIntoView({ block: 'nearest' })
  } else {
    window.scrollTo(0, 0)
  }
}

el('settings').onclick = () => settings(el('preferences').hidden)
document.addEventListener('tilto:language', drawNotice)
el('language').onchange = () => {
  setLanguage(el('language').value)
  drawUpdates()
}
el('feed').oninput = drawUpdates
el('discard').onclick = () => settings(false)
el('preferences').onsubmit = async (event) => {
  event.preventDefault()

  if (el('save').disabled) return

  saving = true
  drawUpdates()
  const result = await service.save({ feed: el('feed').value.trim(), language: el('language').value })
  saving = false
  drawUpdates()

  if (result.error) return note('settingsError', result.error)

  const changedFeed = saved !== result.feed
  saved = result.feed
  savedLanguage = result.language

  if (changedFeed) available = ''

  settings(false)

  if (changedFeed) await checkUpdates()
}

el('check').onclick = checkUpdates
el('update').onclick = async () => {
  installing = true
  draw()
  drawUpdates()
  const result = await service.install(available)
  installing = !!result.restarting
  if (result.error) statusText = result.error
  draw()
  drawUpdates()
}

async function load() {
  const data = await service.settings()
  savedLanguage = initLanguage(russian, data.language)
  el('version').textContent = data.version
  saved = data.feed
  settings(false)
  void checkUpdates()
  setInterval(checkUpdates, 6 * 60 * 60 * 1000)
  await scan()
}

load()
