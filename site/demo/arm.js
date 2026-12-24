import { armSpace } from './arm-space.js'
import { fallbackModel } from './arm-fallback.js'

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const initial = { yaw: 0.62, pitch: 0.36, zoom: 1 }

function finishColor() {
  const finishes = {
    sage: [0x88c2ab, 0x52806c, 0x375146, 0x8eafa5],
    clay: [0xdb8257, 0xa65734, 0x74342c, 0xeec59f],
    graphite: [0x5f6670, 0x353942, 0x24272f, 0x545b63]
  }

  try {
    const finish = localStorage.getItem('tilto.finish')

    if (!Object.hasOwn(finishes, finish)) return

    const [shell, drive, trim, phone] = finishes[finish]

    return ({ tag }) => {
      if (tag.startsWith('Link') || tag.includes('shell') || ['ST-07 • back', 'R24B2', 'R21E'].includes(tag)) return shell
      if (tag.startsWith('Motor') || tag === 'J5' || tag.endsWith('case')) return drive
      if (/pad|connector|cushion|plug|TPU/.test(tag)) return trim
      if (tag.includes('mock phone')) return phone
    }
  } catch {
    // The pearl finish is available even when a browser blocks site storage.
  }
}

function projection(pose, camera, width, height, dpr) {
  const { yaw, pitch, zoom } = camera
  const x = Math.cos(yaw)
  const y = Math.sin(yaw)
  const z = Math.sin(pitch)
  const xy = Math.cos(pitch)
  const right = [y, -x, 0]
  const up = [x * z, y * z, xy]
  const toward = [-x * xy, -y * xy, z]
  const end = pose.lens.map((n, i) => n + 90 * pose.forward[i])
  const points = [pose.phone, ...pose.pivots, end]

  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      points.push([55 * a, 10 + 44 * b, 0], pose.phone.map((n, i) => n + a * 75 * pose.right[i] + b * 39 * pose.up[i]))
    }
  }

  // Keep the base steady near Start. Extend the visible volume as the phone moves to an edge.
  const left = Math.min(-84, ...points.map((p) => dot(p, right) - 25))
  const rightEdge = Math.max(190, ...points.map((p) => dot(p, right) + 25))
  const top = Math.max(420, ...points.map((p) => dot(p, up) + 25))
  const bottom = Math.min(-80, ...points.map((p) => dot(p, up) - 25))
  const scale = Math.min(width / (rightEdge - left), height / (top - bottom)) * zoom
  const originX = (width - (rightEdge + left) * scale) / 2
  const originY = (height + (top + bottom) * scale) / 2
  const project = (p) => [originX + scale * dot(p, right), originY - scale * dot(p, up), dot(p, toward)]

  return { width, height, dpr, scale, toward, originX, originY, project }
}

export function preview(canvas, recenter) {
  const viewport = canvas.parentElement
  const grid = armSpace(canvas.previousElementSibling)
  const zoomIn = document.getElementById('zoomIn')
  const zoomOut = document.getElementById('zoomOut')
  const controller = new AbortController()
  const camera = { ...initial }
  let visible = false
  let started = false
  let pose
  let draw
  let drag

  function paint() {
    if (!visible || !pose || !draw || document.hidden) return

    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const dpr = Math.min(2, devicePixelRatio)

    if (!width || !height) return
    if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr)
    if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr)

    const frame = projection(pose, camera, width, height, dpr)
    grid(frame)
    draw(pose, frame)
  }

  async function load() {
    started = true
    const { signal } = controller

    try {
      const { createModel } = await import('./arm-model.js')
      signal.throwIfAborted()
      draw = await createModel(canvas, signal, finishColor())
    } catch (error) {
      if (signal.aborted) return

      console.warn('3D view', error)
    }

    if (signal.aborted) return

    if (draw) {
      canvas.dataset.renderer = 'webgl'
      canvas.addEventListener('webglcontextrestored', paint)
    } else {
      const replacement = canvas.cloneNode()
      canvas.replaceWith(replacement)
      canvas = replacement
      canvas.dataset.renderer = 'canvas'
      draw = fallbackModel(canvas)
    }

    paint()
  }

  const resize = new ResizeObserver(paint)
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting

    if (visible && !started) void load()
    else paint()
  })

  observer.observe(viewport)
  resize.observe(viewport)
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return

    observer.disconnect()
    resize.disconnect()
    controller.abort()
  })

  viewport.onpointerdown = (event) => {
    if (event.button || !event.isPrimary || event.target !== canvas) return

    viewport.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, ...camera }
  }
  viewport.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return

    camera.yaw = drag.yaw - (event.clientX - drag.x) * 0.012
    camera.pitch = clamp(drag.pitch + (event.clientY - drag.y) * 0.01, -1.48, 1.48)
    recenter.hidden = false
    paint()
  }
  viewport.onlostpointercapture = () => {
    drag = null
  }

  function zoomBy(factor) {
    camera.zoom = clamp(camera.zoom * factor, 0.5, 5)
    zoomIn.disabled = camera.zoom >= 5
    zoomOut.disabled = camera.zoom <= 0.5
    recenter.hidden = Object.keys(camera).every((key) => camera[key] === initial[key])
    paint()
  }

  viewport.onwheel = (event) => {
    if (event.ctrlKey || event.metaKey) return

    event.preventDefault()
    zoomBy(Math.exp(-event.deltaY * (event.deltaMode ? 0.04 : 0.002)))
  }
  zoomIn.onclick = () => zoomBy(1.25)
  zoomOut.onclick = () => zoomBy(0.8)
  recenter.onclick = () => {
    Object.assign(camera, initial)
    zoomBy(1)
  }
  viewport.ondblclick = (event) => {
    if (event.target === canvas) recenter.click()
  }

  return (current) => {
    pose = current
    paint()
  }
}
