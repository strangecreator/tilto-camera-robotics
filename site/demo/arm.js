import { armSpace } from './arm-space.js'
import { fallbackModel } from './arm-fallback.js'

// Use the Receiver's projected joint model so the room needs only one WebGL context.
export function preview(canvas, recenter) {
  const backdrop = canvas.previousElementSibling
  const grid = armSpace(backdrop)
  const draw = fallbackModel(canvas)
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  let yaw = 0.62,
    pitch = 0.36,
    zoom = 1,
    pose,
    drag

  function paint(current = pose) {
    pose = current
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const dpr = Math.min(2, devicePixelRatio)
    if (!pose || !width || !height) return
    if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr)
    if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr)

    const x = Math.cos(yaw),
      y = Math.sin(yaw),
      z = Math.sin(pitch),
      xy = Math.cos(pitch)
    const right = [y, -x, 0]
    const up = [x * z, y * z, xy]
    const toward = [-x * xy, -y * xy, z]
    const end = pose.lens.map((n, i) => n + 90 * pose.forward[i])
    const points = [pose.phone, ...pose.pivots, end]
    for (const a of [-1, 1]) {
      for (const b of [-1, 1]) points.push(pose.phone.map((n, i) => n + a * 75 * pose.right[i] + b * 39 * pose.up[i]))
    }

    // Frame the arm in a fixed working volume, expanding only near the image edges.
    const left = Math.min(-84, ...points.map((p) => dot(p, right) - 22))
    const rightEdge = Math.max(190, ...points.map((p) => dot(p, right) + 22))
    const top = Math.max(400, ...points.map((p) => dot(p, up) + 22))
    const bottom = Math.min(-80, ...points.map((p) => dot(p, up) - 22))
    const scale = Math.min(width / (rightEdge - left), height / (top - bottom)) * zoom
    const originX = (width - (rightEdge + left) * scale) / 2
    const originY = (height + (top + bottom) * scale) / 2
    const project = (p) => [originX + scale * dot(p, right), originY - scale * dot(p, up), dot(p, toward)]
    const frame = { width, height, dpr, scale, toward, originX, originY, project }

    grid(frame)
    draw(pose, frame)
  }

  canvas.onpointerdown = (event) => {
    if (event.button || !event.isPrimary) return
    canvas.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw, pitch }
  }
  canvas.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return
    yaw = drag.yaw - (event.clientX - drag.x) * 0.012
    pitch = Math.min(1.48, Math.max(-1.48, drag.pitch + (event.clientY - drag.y) * 0.01))
    paint()
  }
  canvas.onlostpointercapture = () => {
    drag = null
  }
  canvas.onwheel = (event) => {
    if (event.ctrlKey || event.metaKey) return
    event.preventDefault()
    zoom = Math.min(3, Math.max(0.65, zoom * Math.exp(-event.deltaY * 0.002)))
    paint()
  }
  recenter.onclick = canvas.ondblclick = () => {
    yaw = 0.62
    pitch = 0.36
    zoom = 1
    paint()
  }
  new ResizeObserver(() => paint()).observe(canvas)
  return paint
}
