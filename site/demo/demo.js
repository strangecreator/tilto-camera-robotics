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
const taps = new Map()
const keys = new Map()
const captured = () => document.pointerLockElement === canvas
const looking = () => captured() || hoverAim

let tenths = fixed(1)
let hundredths = fixed(2)
let pose = motion.pose()
let zoom = 1
let autoRoll = true
let drag
let room
let frame
let previous
let dx = 0
let dy = 0
let hoverAim = false
let requestingMouse = false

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

  if (!button) return

  if (frame) advance(performance.now())

  held.delete(key)

  if (![...held.values()].includes(button)) button?.classList.remove('pressed')
}

function changeLift(shift) {
  for (const key of ['KeyW', 'KeyS']) {
    if (!held.has(key)) continue

    const button = keys.get(shift ? 'Shift' + key : key)

    if (held.get(key) === button) continue

    taps.delete(held.get(key))
    remove(key)
    held.set(key, button)
    button.classList.add('pressed')
  }
}

function stop() {
  cancelAnimationFrame(frame)
  frame = 0

  for (const key of held.keys()) remove(key)

  taps.clear()
  motion.hold()
  drag = null
  dx = dy = 0
  document.body.dataset.moving = 'false'
}

function reset() {
  stop()
  apply({ action: 'reset' }, 0)
  update()

  if (motion.moving()) schedule()
}

function apply(input, dt) {
  zoom = clamp(zoom * Math.exp((input.zoom || 0) * dt), 1, 4)
  pose = motion.step({ ...input, autoRoll, speed: Number(el('speed').value) }, dt)
}

// Integrate key transitions on their actual timestamps. A short tap still gets one 50 ms command.
function advance(now) {
  previous = Math.max(previous, now - 500)

  while (previous < now) {
    let end = now

    for (const [button, until] of taps) {
      if (previous >= until) taps.delete(button)
      else end = Math.min(end, until)
    }

    const input = { dx, dy, look: looking() }
    dx = dy = 0

    for (const button of new Set([...held.values(), ...taps.keys()])) {
      const { axis, direction } = button.dataset
      input[axis] = (input[axis] || 0) + Number(direction)
    }

    apply(input, (end - previous) / 1000)
    previous = end
  }
}

function tick() {
  frame = 0
  advance(performance.now())
  update()

  if (held.size || taps.size || dx || dy || motion.moving()) frame = requestAnimationFrame(tick)
  else document.body.dataset.moving = 'false'
}

function schedule() {
  if (frame) return

  document.body.dataset.moving = 'true'
  previous = performance.now()
  frame = requestAnimationFrame(tick)
}

function start(key, button) {
  if (!button || button.disabled || held.has(key)) return

  if (frame) advance(performance.now())

  held.set(key, button)
  taps.set(button, performance.now() + 50)
  button.classList.add('pressed')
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

  if (code === 'Escape') return releaseMouse()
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
window.addEventListener('blur', releaseMouse)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseMouse()
  else update()
})
window.addEventListener('pagehide', (event) => {
  stop()
  if (!event.persisted) room?.dispose()
})
window.addEventListener('pageshow', (event) => {
  if (event.persisted) update()
})

canvas.onpointerdown = (event) => {
  if (event.button || !event.isPrimary || looking()) return

  canvas.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
}
canvas.onpointermove = (event) => {
  if (looking() || drag?.id !== event.pointerId) return

  dx += (event.clientX - drag.x) / zoom
  dy += (event.clientY - drag.y) / zoom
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

function releaseMouse() {
  stop()
  requestingMouse = hoverAim = false

  if (captured()) document.exitPointerLock()
  else reflectMouse()
}

function reflectMouse() {
  el('look').setAttribute('aria-pressed', String(looking()))
  el('mouseHint').hidden = !looking()
  setText(el('mouseHint'), hoverAim ? 'Move over the picture to aim. Press Esc to exit.' : 'Press Esc to release the mouse')
}

// Browsers without pointer lock can still aim hands-free inside the picture.
function captureFailed() {
  if (!requestingMouse || captured()) return

  requestingMouse = false
  hoverAim = true
  reflectMouse()
}

el('look').onclick = async () => {
  if (looking() || requestingMouse) return releaseMouse()

  stop()
  requestingMouse = true

  try {
    await canvas.requestPointerLock()
  } catch {
    captureFailed()
  }
}
document.addEventListener('pointerlockerror', captureFailed)
document.addEventListener('pointerlockchange', () => {
  if (captured() && !requestingMouse) return document.exitPointerLock()

  requestingMouse = hoverAim = false
  reflectMouse()

  if (!looking()) stop()
})
document.addEventListener('mousemove', (event) => {
  if (!captured() && !(hoverAim && event.target === canvas)) return
  if (!event.movementX && !event.movementY) return

  dx += event.movementX / zoom
  dy += event.movementY / zoom
  schedule()
})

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

const wide = matchMedia('(min-width: 930px) and (min-height: 480px)')
const left = el('armLeft')
const move = el('moveArmView')
let dockLeft = false

function place() {
  const visible = !el('assembly').hidden && wide.matches
  move.hidden = !visible
  left.hidden = !visible || !dockLeft

  if (!left.hidden) left.append(el('arm'))
  else if (left.contains(el('arm'))) el('motion').before(el('arm'))

  setLabel(move, left.hidden ? 'Move 3D view to left panel' : 'Move 3D view to right panel')
}

move.onclick = () => {
  dockLeft = !dockLeft
  place()
  move.focus({ preventScroll: true })

  if (left.hidden) el('arm').scrollIntoView({ block: 'nearest' })
}
wide.addEventListener('change', place)

function setCollapsed(hidden) {
  el('assembly').hidden = hidden
  const button = el('visibility')
  button.setAttribute('aria-expanded', String(!hidden))
  setLabel(button, hidden ? 'Show 3D view' : 'Hide 3D view')
  place()
}

el('visibility').onclick = () => {
  setCollapsed(!el('assembly').hidden)
  el('visibility').focus({ preventScroll: true })

  if (left.hidden) el('arm').scrollIntoView({ block: 'nearest' })
}
setCollapsed(getComputedStyle(el('arm')).order === '2')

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
