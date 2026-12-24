import russian from './ru.js'
import { preview } from './arm.js'
import { createMotion } from './motion.js'
import { initLanguage, setLabel, setText, t } from '../language.js'

initLanguage(russian)

function fixed(digits) {
  return new Intl.NumberFormat(document.documentElement.lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format
}

const el = (id) => document.getElementById(id)
const clamp = (x, low, high) => Math.max(low, Math.min(high, x))
const degrees = (value) => tenths(Math.abs(value) < 0.05 ? 0 : value).replace('-', '−') + '°'
const motion = createMotion()
const canvas = el('room')
const showArm = preview(el('armModel'), el('recenter'))
const held = new Map()
const keys = new Map()

let tenths = fixed(1)
let hundredths = fixed(2)
let pose = motion.pose()
let zoom = 1
let autoRoll = true
let drag
let room
let frame
let previous
let pan = 0,
  tilt = 0

function ticks(id, count) {
  return Array.from({ length: count }, () => {
    const tick = document.createElement('i')
    el(id).prepend(tick)
    return tick
  })
}

ticks('heightScale', 31)
ticks('pitchScale', 31)
const ruler = ticks('ruler', 41)
for (const tick of ruler) tick.append(document.createElement('span'))

function update() {
  room?.draw(pose, zoom)
  showArm(pose)
  const reason = t(pose.issue || '')

  if (el('limit').textContent !== reason) el('limit').textContent = reason

  el('magnification').textContent = hundredths(zoom) + '×'

  for (const axis of ['pan', 'tilt', 'roll']) el(axis).textContent = degrees(pose[axis])

  pose.delta.forEach((value, i) => (el('xyz'[i]).textContent = Math.round(value)))
  el('gap').textContent = Math.floor(pose.gap)

  const height = el('heightScale').lastElementChild
  const pitch = el('pitchScale').lastElementChild
  height.style.top = clamp(100 * (1 - pose.height / 660), 0, 100) + '%'
  pitch.style.top = clamp(100 * (0.5 - pose.tilt / 180), 0, 100) + '%'
  height.textContent = '◂ ' + Math.round(pose.height) + ' ' + t('mm')
  pitch.textContent = degrees(pose.tilt) + ' ▸'

  const base = Math.round(pose.pan / 2)
  ruler.forEach((tick, i) => {
    const angle = 2 * (base + i - 20)
    tick.style.left = 50 + (angle - pose.pan) * 1.32 + '%'
    tick.classList.toggle('long', angle % 10 === 0)
    tick.firstElementChild.textContent = angle % 10 === 0 ? (((angle % 360) + 540) % 360) - 180 + '°' : ''
  })
}

function remove(key) {
  const button = held.get(key)
  held.delete(key)
  if (![...held.values()].includes(button)) button?.classList.remove('pressed')
}

function changeLift(shift) {
  for (const key of ['KeyW', 'KeyS']) {
    if (!held.has(key)) continue
    const button = keys.get(shift ? 'Shift' + key : key)
    if (held.get(key) === button) continue
    remove(key)
    held.set(key, button)
    button.classList.add('pressed')
  }
}

function stop() {
  for (const key of held.keys()) remove(key)
  drag = null
  pan = tilt = 0
  cancelAnimationFrame(frame)
  frame = 0
}

function reset() {
  stop()
  pose = motion.reset()
  zoom = 1
  update()
}

function apply(input, dt) {
  zoom = clamp(zoom * Math.exp((input.zoom || 0) * dt), 1, 4)
  pose = motion.step({ ...input, autoRoll, speed: Number(el('speed').value) }, dt)
  update()
}

// Consume drag distances in degrees at the same maximum rates as the Board.
function tick(now) {
  frame = 0
  if (!held.size && Math.abs(pan) + Math.abs(tilt) < 0.01) return
  const dt = clamp((now - previous) / 1000, 1 / 240, 0.1)
  previous = now
  const input = {}
  for (const button of new Set(held.values())) {
    const { axis, direction } = button.dataset
    input[axis] = (input[axis] || 0) + Number(direction)
  }
  const elapsed = dt * Number(el('speed').value)
  if (pan) {
    input.pan = clamp(pan / (39 * elapsed), -1, 1)
    pan -= input.pan * 39 * elapsed
  }
  if (tilt) {
    input.tilt = clamp(tilt / (29 * elapsed), -1, 1)
    tilt -= input.tilt * 29 * elapsed
  }
  apply(input, dt)
  frame = held.size || Math.abs(pan) + Math.abs(tilt) > 0.01 ? requestAnimationFrame(tick) : 0
}

function schedule() {
  if (frame) return
  previous = performance.now()
  frame = requestAnimationFrame(tick)
}

function start(key, button) {
  if (!button || button.disabled || held.has(key)) return
  held.set(key, button)
  button.classList.add('pressed')

  // Give taps a small visible step even when release comes before the next frame.
  const { axis, direction } = button.dataset
  apply({ [axis]: Number(direction) }, 0.05)
  schedule()
}

const layout = [
  ['Travel', 'forward', ['S', 'Move back', 'KeyS'], ['W', 'Move forward', 'KeyW']],
  ['Slide', 'right', ['A', 'Slide left', 'KeyA'], ['D', 'Slide right', 'KeyD']],
  ['Lift', 'up', ['⇧S', 'Lower camera', 'ShiftKeyS'], ['⇧W', 'Raise camera', 'ShiftKeyW']],
  ['Roll', 'roll', ['←', 'Roll left', 'ArrowLeft'], ['→', 'Roll right', 'ArrowRight']],
  ['Pan', 'pan', ['←', 'Pan left'], ['→', 'Pan right']],
  ['Tilt', 'tilt', ['↓', 'Tilt down', 'ArrowDown'], ['↑', 'Tilt up', 'ArrowUp']],
  ['Zoom', 'zoom', ['−', 'Zoom out', 'Minus'], ['+', 'Zoom in', 'Equal']],
  ['Motion', 'hold', ['Hold', 'Hold position', 'Space']]
]

for (const [label, axis, ...actions] of layout) {
  const group = document.createElement('div')
  group.className = 'bank'
  const title = document.createElement('span')
  setText(title, label)
  group.append(title)

  for (const [index, [symbol, name, key]] of actions.entries()) {
    const button = document.createElement('button')
    setText(button, symbol)
    setLabel(button, name)
    group.append(button)

    if (axis === 'hold') {
      button.id = 'hold'
      button.onclick = button.onpointerdown = stop
      continue
    }

    button.dataset.axis = axis
    button.dataset.direction = (index === 1 ? 1 : -1) * (axis === 'roll' ? -1 : 1)

    if (key) keys.set(key, button)
    if (axis === 'roll') button.disabled = autoRoll

    button.onpointerdown = (event) => {
      if (event.button !== 0) return

      button.setPointerCapture(event.pointerId)
      start(event.pointerId, button)
    }
    button.onlostpointercapture = button.onpointercancel = button.onpointerup = (event) => remove(event.pointerId)
    button.onclick = (event) => {
      if (event.detail !== 0) return

      start('action', button)
      remove('action')
    }
  }

  el('keys').append(group)
}

window.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || el('languages')?.hidden === false) return

  const code = event.code

  if (code === 'Escape') return stop()
  if (event.key === 'Shift') return changeLift(true)
  if (event.target.matches('input') && code.startsWith('Arrow')) return
  if (code === 'Space' && !event.target.matches('button,a')) {
    event.preventDefault()
    return stop()
  }
  if (code === 'KeyR' && !event.repeat) return reset()
  const elevate = event.shiftKey && (code === 'KeyS' || code === 'KeyW')
  const button = keys.get(elevate ? 'Shift' + code : code)
  if (!button) return
  event.preventDefault()
  if (!event.repeat) start(code, button)
})
window.addEventListener('keyup', (event) => {
  if (event.key === 'Shift') changeLift(event.shiftKey)
  remove(event.code)
})
window.addEventListener('blur', stop)
document.addEventListener('visibilitychange', stop)
window.addEventListener('pagehide', (event) => {
  stop()
  if (!event.persisted) room?.dispose()
})
window.addEventListener('pageshow', (event) => {
  if (event.persisted) update()
})

canvas.onpointerdown = (event) => {
  if (event.button || !event.isPrimary) return
  canvas.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
}
canvas.onpointermove = (event) => {
  if (drag?.id !== event.pointerId) return
  const factor = 65 / Math.max(canvas.clientWidth, canvas.clientHeight) / zoom
  pan = clamp(pan + (drag.x - event.clientX) * factor, -9, 9)
  tilt = clamp(tilt + (event.clientY - drag.y) * factor, -7, 7)
  drag.x = event.clientX
  drag.y = event.clientY
  schedule()
}
canvas.onlostpointercapture = () => {
  drag = null
}
canvas.onwheel = (event) => {
  if (event.ctrlKey || event.metaKey) return
  event.preventDefault()
  zoom = clamp(zoom * Math.exp(-event.deltaY * (event.deltaMode ? 0.04 : 0.002)), 1, 4)
  update()
}

el('autoRoll').onclick = () => {
  stop()
  autoRoll = !autoRoll
  el('autoRoll').setAttribute('aria-checked', String(autoRoll))
  setText(el('autoRoll'), autoRoll ? 'On' : 'Off')

  for (const button of document.querySelectorAll('[data-axis=roll]')) button.disabled = autoRoll
}

function showSpeed() {
  el('rate').value = tenths(el('speed').valueAsNumber) + '×'
}

document.addEventListener('tilto:language', () => {
  tenths = fixed(1)
  hundredths = fixed(2)
  showSpeed()
  update()
})

showSpeed()
el('speed').oninput = showSpeed
el('home').onclick = reset

function setCollapsed(hidden) {
  el('assembly').hidden = hidden
  const button = el('visibility')
  button.setAttribute('aria-expanded', String(!hidden))
  setLabel(button, hidden ? 'Show 3D view' : 'Hide 3D view')
}

el('visibility').onclick = () => {
  setCollapsed(!el('assembly').hidden)
  if (!el('assembly').hidden) el('arm').scrollIntoView({ block: 'nearest' })
}
if (getComputedStyle(el('arm')).order === '2') setCollapsed(true)

function failed(message) {
  stop()
  setText(el('status'), message)
  el('loading').hidden = false
  el('hud').hidden = true
  el('retry').hidden = false
  el('retry').onclick = () => location.reload()
}

async function setup() {
  setText(el('status'), 'Loading the studio…')
  update()

  if (!canvas.getContext('webgl2', { antialias: true, powerPreference: 'low-power' })) {
    return failed('The studio needs WebGL 2. Enable hardware acceleration or try a different browser.')
  }

  try {
    const { createRoom } = await import('./room.js')
    room = await createRoom(canvas)
    update()
    el('hud').hidden = false
    el('loading').hidden = true
    canvas.addEventListener('webglcontextlost', () => failed('Graphics paused. Reload the studio to continue.'))
    new ResizeObserver(() => room.draw(pose, zoom)).observe(canvas)
  } catch (error) {
    console.error(error)
    failed('The studio could not load. Check your connection and try again.')
  }
}

setup()
