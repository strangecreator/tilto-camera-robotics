import { setAttribute, t } from '/shared/language.js'

import { armSpace } from './arm-space.js'
import { fallbackModel } from './arm-fallback.js'
import { el, clamp, readout } from './instruments.js'
import { armPose, home, gapWarning } from './arm-pose.js'

export function defaultCamera() {
  return { azimuth: 0.62, elevation: 0.36, zoom: 1, offsetX: 0, offsetY: 0 }
}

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

function frameBox(width, height) {
  const gutter = Math.min(64, width * 0.22)
  const available = width - gutter - 8
  const pad = Math.min(56, height * 0.115)
  return { gutter, available, pad, centerX: gutter + available / 2, centerY: (height - pad) / 2 }
}

// Both renderers use the same orthographic projection. Leave space for the height scale.
function projection(pose, camera, width, height, dpr) {
  const { azimuth, elevation, zoom, offsetX, offsetY } = camera
  const x = Math.cos(azimuth)
  const y = Math.sin(azimuth)
  const z = Math.sin(elevation)
  const horizontal = Math.cos(elevation)
  const toward = [-x * horizontal, -y * horizontal, z]
  const right = [y, -x, 0]
  const up = [x * z, y * z, horizontal]

  const rest = bounds(initial, right, up)
  const current = pose === initial ? rest : bounds(pose, right, up)
  const { gutter, available, pad, centerX, centerY } = frameBox(width, height)

  // Keep the base fixed during small movements. Reframe only at the edges of the viewport.
  const fit = Math.min(
    available / Math.max(rest.width, current.width),
    (height - pad - 10) / Math.max(rest.height, current.height)
  )
  const fitX = clamp(centerX - (rest.left + rest.end) * fit / 2, gutter - current.left * fit, width - 8 - current.end * fit)
  const fitY = clamp(centerY + (rest.top + rest.bottom) * fit / 2, 5 + current.top * fit, height - pad - 5 + current.bottom * fit)

  const scale = fit * zoom
  const originX = centerX + (fitX - centerX) * zoom + offsetX * width
  const originY = centerY + (fitY - centerY) * zoom + offsetY * height

  return {
    width, height, dpr, toward, scale, originX, originY,
    project: p => [originX + scale * dot(p, right), originY - scale * dot(p, up), dot(p, toward)]
  }
}

function bindCamera(viewport, camera, invalidate, signal) {
  const zoomIn = el('armZoomIn')
  const zoomOut = el('armZoomOut')
  const min = 0.5
  const max = 5
  let drag

  function reflectZoom() {
    zoomIn.disabled = camera.zoom >= max
    zoomOut.disabled = camera.zoom <= min
  }

  // Keep the point under the cursor still. Zooming back out to fit always recenters.
  function zoomBy(factor, event) {
    const next = clamp(camera.zoom * factor, min, max)
    const ratio = next / camera.zoom
    const { width, height, left, top } = viewport.getBoundingClientRect()
    const { centerX, centerY } = frameBox(width, height)
    const u = event ? (event.clientX - left - centerX) / width : 0
    const v = event ? (event.clientY - top - centerY) / height : 0
    const limit = Math.max(0, (next - 1) / 2)
    camera.offsetX = clamp(camera.offsetX * ratio + u * (1 - ratio), -limit, limit)
    camera.offsetY = clamp(camera.offsetY * ratio + v * (1 - ratio), -limit, limit)
    camera.zoom = next
    reflectZoom()
    invalidate()
  }

  reflectZoom()
  zoomIn.addEventListener('click', () => zoomBy(1.25), { signal })
  zoomOut.addEventListener('click', () => zoomBy(0.8), { signal })
  viewport.addEventListener('wheel', e => {
    if (!e.deltaY) return
    const delta = e.deltaY * (e.deltaMode ? 18 : 1)
    if (!e.ctrlKey && (delta > 0 ? zoomOut : zoomIn).disabled) return
    e.preventDefault()
    zoomBy(Math.exp(-clamp(delta * (e.ctrlKey ? 0.01 : 0.002), -0.5, 0.5)), e)
  }, { passive: false, signal })

  viewport.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary || e.target.closest('button')) return
    viewport.setPointerCapture(e.pointerId)
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, ...camera }
  }, { signal })
  viewport.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return
    camera.azimuth = drag.azimuth - (e.clientX - drag.x) * 0.012
    camera.elevation = clamp(drag.elevation + (e.clientY - drag.y) * 0.01, -1.5, 1.5)
    invalidate()
  }, { signal })
  viewport.addEventListener('lostpointercapture', () => { drag = null }, { signal })
  viewport.addEventListener('dblclick', e => {
    if (e.target.closest('button')) return
    Object.assign(camera, defaultCamera())
    reflectZoom()
    invalidate()
  }, { signal })
}

export function mountScene(camera, signal) {
  const view = el('armView')
  const viewport = el('armViewport')
  const space = armSpace(el('armSpace'))
  let canvas = el('armCanvas')
  const template = el('armScene').content.querySelector('#armCanvas')
  const source = el('armSource')
  const ruler = el('armHeight')
  const label = ruler.querySelector('span')
  if (ruler.children.length === 1) {
    for (let i = 0; i < 31; i++) ruler.prepend(document.createElement('i'))
  }

  let pose = initial
  let height = initial.height
  let angles = null
  let flipped = false
  let render
  let pending = 0
  let visible = false

  function invalidate() {
    if (signal.aborted || pending || !visible || document.hidden || !render) return
    pending = requestAnimationFrame(() => {
      pending = 0
      const { clientWidth: width, clientHeight: height } = canvas
      if (width < 32 || height < 32 || !visible) return
      const dpr = Math.min(devicePixelRatio, 2)
      if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr)
      if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr)
      const frame = projection(pose, camera, width, height, dpr)
      space(frame)
      render(pose, frame)
      canvas.dataset.rendered = 'true'
    })
  }

  // The scene is cloned after the rest of the interface has been translated.
  function labelCanvas() {
    setAttribute(canvas, 'aria-label', template.getAttribute('aria-label'))
    setAttribute(canvas, 'title', template.title)
  }

  labelCanvas()
  bindCamera(viewport, camera, invalidate, signal)
  const resize = new ResizeObserver(invalidate)
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    invalidate()
  })
  resize.observe(viewport)
  intersection.observe(viewport)
  document.addEventListener('visibilitychange', invalidate, { signal })
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(pending)
    resize.disconnect()
    intersection.disconnect()
    for (const layer of viewport.querySelectorAll('canvas')) layer.width = layer.height = 0
  }, { once: true })

  async function load() {
    try {
      const { createModel } = await import('./arm-model.js')
      if (signal.aborted) return
      render = await createModel(canvas, signal)
    } catch (error) {
      if (signal.aborted) return
      console.error('3D view', error)
      const replacement = canvas.cloneNode()
      canvas.replaceWith(replacement)
      canvas = replacement
      labelCanvas()
    }
    if (signal.aborted) return
    canvas.dataset.renderer = render ? 'webgl' : 'canvas'
    if (render) canvas.addEventListener('webglcontextrestored', invalidate, { signal })
    else render = fallbackModel(canvas)
    invalidate()
  }

  void load()

  return (state, paired, flippedPhone = false) => {
    const q = state?.joints
    const measured = state?.online && Array.isArray(q) && q.length === 6 && home.every((_, i) => Number.isFinite(q[i]))
    const stale = !measured && paired && angles !== null
    readout(source, t(measured ? state.simulated ? 'Simulated' : 'Live' : stale ? 'Last pose' : 'Preview'))
    source.classList.toggle('warn', stale)
    view.classList.toggle('stale', stale)

    const previous = angles ?? home

    if (!stale) angles = measured ? q : null

    const changed = (angles ?? home).some((angle, i) => angle !== previous[i])

    if (changed || flipped !== flippedPhone) {
      flipped = flippedPhone
      pose = angles || flipped ? armPose(angles ?? home, flipped) : initial
      invalidate()
    }

    if (!stale) height = measured && Number.isFinite(state.height) ? state.height : pose.height

    readout(label, '◂ ' + Math.round(height) + ' ' + t('mm'))

    if (stale) return

    label.style.top = 100 * clamp(1 - height / 660, 0, 1) + '%'

    for (const [i, axis] of ['X', 'Y', 'Z'].entries()) {
      const delta = measured ? state.delta?.[i] : 0
      readout(el('arm' + axis), Number.isFinite(delta) ? String(Math.round(delta)).replace('-', '−') : '—')
    }

    readout(el('armGap'), String(Math.floor(pose.gap)))
    el('armGap').classList.toggle('warn', pose.gap < gapWarning)
  }
}
