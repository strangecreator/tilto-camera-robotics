import { setText, t } from '/shared/language.js'

export const el = (id) => document.getElementById(id)
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x))

export function decimal(value, digits = 1) {
  const number = value.toFixed(digits)
  return document.documentElement.lang === 'ru' ? number.replace('.', ',') : number
}

// Live readings refresh with each telemetry packet. Only update changed text.
export function readout(node, value) {
  if (node.textContent !== value) node.textContent = value
}

const deg = (x) => (Number.isFinite(x) ? decimal(Math.abs(x) < 0.05 ? 0 : x).replace('-', '−') + '°' : '—')
const axes = ['Base', 'Shoulder', 'Elbow', 'Wrist bend', 'Roll', 'Head pan']

export function showToggle(id, enabled, unavailable = '') {
  const toggle = el(id)
  const value = toggle.querySelector('span')
  const checked = String(enabled && !unavailable)
  const text = unavailable || (enabled ? 'On' : 'Off')

  if (toggle.disabled !== !!unavailable) toggle.disabled = !!unavailable
  if (toggle.getAttribute('aria-checked') !== checked) toggle.setAttribute('aria-checked', checked)
  if (value.textContent !== t(text)) setText(value, text)
}

export function track(input, center = Number(input.min)) {
  const pos = (n) => 100 * clamp((n - input.min) / (input.max - input.min), 0, 1)
  input.style.setProperty('--a', Math.min(pos(center), pos(input.value)) + '%')
  input.style.setProperty('--b', Math.max(pos(center), pos(input.value)) + '%')
}

const ticks = Array.from({ length: 41 }, () => {
  const tick = document.createElement('i')
  tick.append(document.createElement('span'))
  el('ruler').append(tick)
  return tick
})

for (const name of ['heightScale', 'pitchScale']) {
  for (let i = 0; i < 31; i++) el(name).prepend(document.createElement('i'))
}

const jointInputs = axes.map((name, i) => {
  const row = document.createElement('label')
  row.className = 'joint'
  row.innerHTML = `<span>J${i + 1}</span>${name}<input type="range" step="any" disabled><output>—</output>`
  el('joints').append(row)
  return row.querySelector('input')
})

export function setupJoints(command) {
  jointInputs.forEach((input, i) => {
    input.oninput = () => {
      track(input, 0)
      command([i, Number(input.value)])
    }
  })
}

function scale(id, portion, value) {
  const tag = el(id).lastElementChild
  tag.style.top = clamp(100 * (1 - portion), 0, 100) + '%'
  readout(tag, value)
}

export function paint(pose, active) {
  const pan = pose?.pan ?? 0
  const base = Math.round(pan / 2)
  ticks.forEach((tick, i) => {
    const a = 2 * (base + i - 20)
    tick.style.left = 50 + (a - pan) * 1.32 + '%'
    tick.classList.toggle('long', a % 10 === 0)
    readout(tick.firstElementChild, a % 10 ? '' : (((a % 360) + 540) % 360) - 180 + '°')
  })

  for (const axis of ['pan', 'tilt', 'roll']) readout(el(axis), deg(pose?.[axis]))

  scale('pitchScale', 0.5 + (pose?.tilt || 0) / 180, deg(pose?.tilt) + ' ▸')
  scale('heightScale', (pose?.height ?? 330) / 660, pose ? '◂ ' + Math.round(pose.height) + ' ' + t('mm') : '◂ —')
  const location = pose?.delta
    ? pose.delta.map((n, i) => 'Δ' + 'XYZ'[i] + ' ' + Math.round(n)).join('  ·  ') + ' ' + t('mm')
    : ''
  readout(el('location'), location)

  jointInputs.forEach((input, i) => {
    const angle = pose?.joints[i]
    const range = pose?.limits[i]
    const valid = Number.isFinite(angle) && Array.isArray(range)
    input.disabled = !valid || !active
    readout(input.nextElementSibling, deg(angle))

    if (input.matches(':active')) return

    const center = valid ? Math.floor((angle + 180) / 360) * 360 : 0
    input.min = range?.[0] ?? center - 180
    input.max = range?.[1] ?? center + 180
    input.value = valid ? angle : 0
    track(input, center)
  })
}
