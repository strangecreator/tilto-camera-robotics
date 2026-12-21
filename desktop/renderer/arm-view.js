import { armPose, home, gapWarning } from './arm-pose.js'
import { el, clamp } from './instruments.js'
import { armSpace } from './arm-space.js'
import { fallbackModel } from './arm-fallback.js'

const defaultAzimuth = 0.62
const defaultElevation = 0.36
const initial = armPose()
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

function bounds(pose, right, up) {
  let left = Infinity
  let bottom = Infinity
  let top = -Infinity
  let end = -Infinity
  function include(point, radius) {
    const u = dot(point, right)
    const v = dot(point, up)
    left = Math.min(left, u - radius)
    end = Math.max(end, u + radius)
    bottom = Math.min(bottom, v - radius)
    top = Math.max(top, v + radius)
  }

  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      include([55 * a, 10 + 44 * b, 0], 4)
      include(pose.phone.map((n, i) => n + 75 * a * pose.right[i] + 39 * b * pose.up[i]), 7)
    }
  }
  for (const pivot of pose.pivots.slice(1)) include(pivot, 42)
  include(pose.lens.map((n, i) => n + 90 * pose.forward[i]), 12)

  return { left, end, bottom, top, width: end - left, height: top - bottom }
}

// Both renderers use the same orthographic projection. Leave space for the height scale.
function projection(pose, azimuth, elevation, width, height, dpr) {
  const x = Math.cos(azimuth)
  const y = Math.sin(azimuth)
  const z = Math.sin(elevation)
  const horizontal = Math.cos(elevation)
  const toward = [-x * horizontal, -y * horizontal, z]
  const right = [y, -x, 0]
  const up = [x * z, y * z, horizontal]

  const rest = bounds(initial, right, up)
  const current = pose === initial ? rest : bounds(pose, right, up)
  const gutter = Math.min(64, width * 0.22)
  const available = width - gutter - 8
  const pad = Math.min(56, height * 0.115)

  // Keep the base fixed during small movements. Reframe only at the edges of the viewport.
  const scale = Math.min(
    available / Math.max(rest.width, current.width),
    (height - pad - 10) / Math.max(rest.height, current.height)
  )
  const centerX = gutter + (available - (rest.left + rest.end) * scale) / 2
  const centerY = (height - pad + (rest.top + rest.bottom) * scale) / 2
  const originX = clamp(centerX, gutter - current.left * scale, width - 8 - current.end * scale)
  const originY = clamp(centerY, 5 + current.top * scale, height - pad - 5 + current.bottom * scale)

  return {
    width, height, dpr, toward, scale, originX, originY,
    project: p => [originX + scale * dot(p, right), originY - scale * dot(p, up), dot(p, toward)]
  }
}

export function setupArmView(settings, saveSide) {
  const view = el('armView')
  const left = el('armLeft')
  const move = el('moveArmView')
  const viewport = el('armViewport')
  const space = armSpace(el('armSpace'))
  let canvas = el('armCanvas')
  const source = el('armSource')
  const ruler = el('armHeight')
  const label = ruler.querySelector('span')
  for (let i = 0; i < 31; i++) ruler.prepend(document.createElement('i'))

  let pose = initial
  let angles = null
  let azimuth = defaultAzimuth
  let elevation = defaultElevation
  let drag
  let render
  let pending = false
  let visible = false

  function invalidate() {
    if (pending || !visible || document.hidden || !render) return
    pending = true
    requestAnimationFrame(() => {
      pending = false
      const { clientWidth: width, clientHeight: height } = canvas
      if (width < 32 || height < 32 || !visible) return
      const dpr = Math.min(devicePixelRatio, 2)
      if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr)
      if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr)
      const frame = projection(pose, azimuth, elevation, width, height, dpr)
      space(frame)
      render(pose, frame)
      canvas.dataset.rendered = 'true'
    })
  }

  function place(side) {
    const onLeft = side === 'left'
    settings.armSide = onLeft ? 'left' : 'right'
    left.hidden = !onLeft
    if (onLeft) left.append(view)
    else if (view.parentElement === left) el('motion').before(view)
    move.title = onLeft ? 'Move arm view to right panel' : 'Move arm view to left panel'
    move.setAttribute('aria-label', move.title)
    invalidate()
  }

  place(settings.armSide)
  move.onclick = () => {
    place(left.hidden ? 'left' : 'right')
    saveSide()
    move.focus({ preventScroll: true })
    if (left.hidden) view.scrollIntoView({ block: 'nearest' })
  }

  viewport.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return
    viewport.setPointerCapture(e.pointerId)
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, azimuth, elevation }
  }
  viewport.onpointermove = e => {
    if (drag?.id !== e.pointerId) return
    azimuth = drag.azimuth - (e.clientX - drag.x) * 0.012
    elevation = clamp(drag.elevation + (e.clientY - drag.y) * 0.01, -1.5, 1.5)
    invalidate()
  }
  viewport.onlostpointercapture = () => { drag = null }
  viewport.ondblclick = () => {
    azimuth = defaultAzimuth
    elevation = defaultElevation
    invalidate()
  }

  new ResizeObserver(invalidate).observe(viewport)
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    invalidate()
  }).observe(viewport)
  document.addEventListener('visibilitychange', invalidate)

  // Keep the command path independent of GPU support and model loading.
  import('./arm-model.js').then(async ({ createModel }) => {
    render = await createModel(canvas)
  }).catch(error => {
    console.error('Arm view', error)
    // WebGL and 2D contexts cannot share a canvas after partial initialization.
    const replacement = canvas.cloneNode()
    canvas.replaceWith(replacement)
    canvas = replacement
  }).finally(() => {
    canvas.dataset.renderer = render ? 'webgl' : 'canvas'
    if (render) canvas.addEventListener('webglcontextrestored', invalidate)
    else render = fallbackModel(canvas)
    invalidate()
  })

  function text(node, value) {
    if (node.textContent !== value) node.textContent = value
  }

  return (state, paired) => {
    const q = state?.joints
    const measured = state?.online && Array.isArray(q) && q.length === 6 && home.every((_, i) => Number.isFinite(q[i]))
    const stale = !measured && paired && angles !== null
    text(source, measured ? state.simulated ? 'Simulated' : 'Live' : stale ? 'Last pose' : 'Preview')
    source.classList.toggle('warn', stale)
    view.classList.toggle('stale', stale)
    if (stale) return

    const previous = angles ?? home
    angles = measured ? q : null
    const changed = (angles ?? home).some((angle, i) => angle !== previous[i])
    if (changed) {
      pose = measured ? armPose(q) : initial
      invalidate()
    }

    const height = measured && Number.isFinite(state.height) ? state.height : pose.lens[2]
    text(label, '◂ ' + Math.round(height) + ' mm')
    label.style.top = 100 * clamp(1 - height / 660, 0, 1) + '%'
    for (const [i, axis] of ['X', 'Y', 'Z'].entries()) {
      const delta = measured ? state.delta?.[i] : 0
      text(el('arm' + axis), Number.isFinite(delta) ? String(Math.round(delta)).replace('-', '−') : '—')
    }
    text(el('armGap'), String(Math.floor(pose.gap)))
    el('armGap').classList.toggle('warn', pose.gap < gapWarning)
  }
}
