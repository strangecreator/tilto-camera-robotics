const service = window.tiltoBoard
const el = (id) => document.getElementById(id)
let scanning = false
let ports = []
let testOnly = false
let valid = false
let copyTimer
let phase = 'idle'

function note(id, text) {
  el(id).textContent = text || ''
  el(id).hidden = !text
}

function badge(text, kind = '') {
  el('badge').textContent = text
  el('badge').dataset.kind = kind
}

function draw() {
  const port = el('port').value
  const demo = port === 'preview'
  el('connect').disabled = installing || !port || !valid || scanning || phase !== 'idle'
  el('permission').hidden = demo
  if (phase !== 'idle') return
  const missing = ports.length ? 'This USB adapter differs from the calibrated arm.' : 'Connect the board by USB and refresh.'
  note('hint', demo ? 'Simulated motors only. USB stays disconnected.' : !port && !scanning ? missing : '')
  if (scanning) badge('Scanning')
  else if (demo) badge('Test mode', 'demo')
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

  if (!compatible.length && !testOnly) el('port').add(new Option('No matching board', ''))
  for (const { port, label, compatible } of ports) {
    const option = new Option(label, port)
    option.disabled = !compatible
    el('port').add(option)
  }
  el('port').add(new Option('Test without USB', 'preview'))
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
    el('copy').textContent = 'Copied'
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => (el('copy').textContent = 'Copy code'), 1700)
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
    badge(state.simulated ? 'Test mode' : 'Paired', state.simulated ? 'demo' : 'ready')
    el('title').textContent = state.simulated ? 'Test arm connected' : 'Arm connected'
    if (el('control').value !== state.code) el('control').value = state.code
    el('operator').textContent = state.active ? 'In control' : state.operator ? 'Connected' : 'Waiting'
    el('holding').textContent = state.engaged + ' / 6'
    note('notice', ['In control', 'Holding', 'Torque off', 'Stopped'].includes(state.notice) ? '' : state.notice)
    el('code').value = ''
    valid = false
    note('origin', '')
  } else {
    el('control').value = ''
    el('copy').textContent = 'Copy code'
    if (phase === 'idle') {
      el('release').checked = false
      draw()
    } else {
      badge(phase === 'closing' ? 'Stopping' : 'Connecting')
      el('stage').textContent = { checking: 'Checking motors…', pairing: 'Pairing board…', closing: 'Disconnecting…' }[phase]
      el('cancel').disabled = phase === 'closing'
    }
  }
})

let saved = ''
let available = ''
let checking = false
let installing = false
let statusText = ''

function drawUpdates() {
  const clean = saved === el('feed').value.trim()
  const busy = checking || installing
  const blocked = phase !== 'idle'

  el('save').disabled = el('discard').disabled = clean || busy
  el('check').disabled = busy || !clean || !saved
  el('check').hidden = !!available
  el('update').hidden = !available
  el('update').disabled = busy || blocked || !clean
  el('feed').disabled = installing
  note('updateStatus', available && blocked ? 'Disconnect to install ' + available : statusText)
}

async function checkUpdates() {
  if (checking || installing || el('feed').value.trim() !== saved) return
  checking = true
  statusText = 'Checking…'
  drawUpdates()
  const result = await service.check()
  available = result.available || ''
  statusText = result.error || (available ? 'Version ' + available + ' available' : 'Up to date')
  checking = false
  drawUpdates()
}

function settings(open) {
  el('settings').setAttribute('aria-expanded', String(open))
  el('preferences').hidden = !open
  el('feed').value = saved
  note('settingsError', '')
  drawUpdates()
  if (open) el('feed').focus()
}

el('settings').onclick = () => settings(el('preferences').hidden)
el('feed').oninput = drawUpdates
el('discard').onclick = () => settings(false)
el('preferences').onsubmit = async (event) => {
  event.preventDefault()
  const result = await service.save(el('feed').value)
  if (result.error) return note('settingsError', result.error)

  saved = result.feed
  available = ''
  settings(false)
  await checkUpdates()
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
  el('version').textContent = data.version
  saved = data.feed
  settings(false)
  void checkUpdates()
  setInterval(checkUpdates, 6 * 60 * 60 * 1000)
  await scan()
}

load()
