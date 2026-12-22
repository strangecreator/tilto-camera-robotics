// Axis colors follow Blender's X, Y, Z convention. The table top is the Board's Z = 0 plane.
const colors = ['#ff8b89', '#96dda2', '#77b9ff']
const basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

function line(ctx, a, b, color, size) {
  ctx.strokeStyle = color
  ctx.lineWidth = size
  ctx.beginPath()
  ctx.moveTo(a[0], a[1])
  ctx.lineTo(b[0], b[1])
  ctx.stroke()
}

function compass(ctx, frame) {
  const { project, width, height, scale, originX, originY } = frame
  const size = height > 300 ? 23 : 19
  const center = [width - size - 10, size + 10]
  const ends = []

  for (const [i, axis] of basis.entries()) {
    const [x, y, depth] = project(axis)
    for (const sign of [-1, 1]) {
      const px = center[0] + (x - originX) * sign * size / scale
      const py = center[1] + (y - originY) * sign * size / scale
      ends.push({ i, pos: [px, py], depth: depth * sign, positive: sign > 0 })
    }
  }

  ctx.font = 'bold 9px ui-sans-serif, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const { i, pos, positive } of ends.sort((a, b) => a.depth - b.depth)) {
    ctx.globalAlpha = positive ? 1 : 0.45
    line(ctx, center, pos, colors[i], 1.4)
    ctx.fillStyle = colors[i]
    ctx.beginPath()
    ctx.arc(...pos, positive ? 6.7 : 3.2, 0, 2 * Math.PI)
    ctx.fill()
    if (!positive) continue
    ctx.fillStyle = '#0b1919'
    ctx.fillText('XYZ'[i], pos[0], pos[1] + 0.4)
  }
  ctx.globalAlpha = 1
}

// Only the visual grid uses the mounting edge as its origin. Joint transforms stay in the Board frame.
const edge = 58
const thickness = 32

function slab(ctx, project) {
  const corner = (x, z) => project([x, edge, z])
  const a = corner(-950, 0)
  const b = corner(950, 0)
  const c = corner(950, -thickness)
  const d = corner(-950, -thickness)
  const top = corner(0, 0)
  const bottom = corner(0, -thickness)

  // The face is a projected rectangle. Shade perpendicular to the edge, including during orbit.
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  if (length < 0.1) return
  const nx = (a[1] - b[1]) / length
  const ny = (b[0] - a[0]) / length
  const depth = (bottom[1] - top[1]) * ny
  if (Math.abs(depth) < 0.2) return
  const tint = ctx.createLinearGradient(top[0], top[1], top[0] + nx * depth, top[1] + ny * depth)
  tint.addColorStop(0, '#78bfae')
  tint.addColorStop(0.1, '#40786d')
  tint.addColorStop(0.8, '#244840')
  tint.addColorStop(1, '#172e2a')
  ctx.globalAlpha = 0.94
  ctx.fillStyle = tint
  ctx.beginPath()
  ctx.moveTo(a[0], a[1])
  for (const point of [b, c, d]) ctx.lineTo(point[0], point[1])
  ctx.closePath()
  ctx.fill()
  ctx.globalAlpha = 0.6
  line(ctx, d, c, '#76a99b', 0.8)
}

function table(ctx, { project, scale, originX, originY, toward }) {
  const extent = 950
  const corner = (x, y, z = 0) => project([x, y, z])

  if (Math.abs(toward[2]) > 0.01) {
    ctx.save()
    const [x1, y1] = corner(1, 0)
    const [x2, y2] = corner(0, 1)
    ctx.transform(x1 - originX, y1 - originY, x2 - originX, y2 - originY, originX, originY)

    const top = ctx.createLinearGradient(0, edge, 0, -510)
    top.addColorStop(0, '#72d4b853')
    top.addColorStop(0.26, '#5cae9727')
    top.addColorStop(1, '#5cae9700')
    ctx.fillStyle = top
    ctx.fillRect(-extent, -510, 2 * extent, 510 + edge)

    if (toward[2] > 0) {
      const contact = ctx.createRadialGradient(0, 0, 18, 0, 0, 108)
      contact.addColorStop(0, '#021311e0')
      contact.addColorStop(1, '#02131100')
      ctx.fillStyle = contact
      ctx.fillRect(-108, -108, 216, 108 + edge)
    }
    ctx.restore()
  }

  // Draw screen-width lines so orbiting never changes the stroke weight.
  const step = Math.abs(toward[2]) * scale < 0.05 ? 100 : 50
  const opacity = Math.min(1, Math.abs(toward[2]) * 8)
  for (let i = -900; i <= 900; i += step) {
    if (!i) continue
    ctx.globalAlpha = opacity * (i % 200 ? 0.16 : 0.3)
    line(ctx, corner(i, -850), corner(i, 850), '#94c8be', 0.7)
    line(ctx, corner(-850, edge + i), corner(850, edge + i), '#94c8be', 0.7)
  }
  slab(ctx, project)
  ctx.globalAlpha = 0.7
  line(ctx, corner(0, -900), corner(0, 900), colors[1], 1)
  ctx.globalAlpha = 0.52
  line(ctx, corner(0, edge), corner(0, edge, 740), colors[2], 1)
  ctx.globalAlpha = 0.95
  line(ctx, corner(-extent, edge), corner(extent, edge), colors[0], 1.4)
  ctx.globalAlpha = 1
}

export function armSpace(canvas) {
  const ctx = canvas.getContext('2d')
  let last
  return frame => {
    const { width, height, scale, originX, originY, dpr, toward } = frame
    const params = [width, height, scale, originX, originY, dpr, ...toward]
    if (last && params.every((n, i) => n === last[i])) return
    last = params
    if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr)
    if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    table(ctx, frame)

    ctx.save()
    ctx.globalCompositeOperation = 'destination-in'
    for (const [x, y] of [[width, 0], [0, height]]) {
      const fade = ctx.createLinearGradient(0, 0, x, y)
      fade.addColorStop(0, 'transparent')
      fade.addColorStop(x ? 0.29 : 0.1, 'white')
      fade.addColorStop(x ? 0.84 : 0.89, 'white')
      fade.addColorStop(1, 'transparent')
      ctx.fillStyle = fade
      ctx.fillRect(0, 0, width, height)
    }
    ctx.restore()
    compass(ctx, frame)
  }
}
