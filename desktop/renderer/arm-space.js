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

function table(ctx, { project, scale, originX, originY, toward }) {
  const edge = 58
  const extent = 950
  const corner = (x, y, z = 0) => project([x, y, z])
  const a = corner(-extent, edge)
  const b = corner(extent, edge)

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
    line(ctx, corner(-850, i), corner(850, i), '#94c8be', 0.7)
  }
  ctx.globalAlpha = 0.65
  line(ctx, corner(-900, 0), corner(900, 0), colors[0], 1)
  line(ctx, corner(0, -900), corner(0, 900), colors[1], 1)
  ctx.globalAlpha = 0.46
  line(ctx, corner(0, 0), corner(0, 0, 740), colors[2], 1)

  const fade = ctx.createRadialGradient(originX, originY, 20 * scale, originX, originY, 600 * scale)
  fade.addColorStop(0, '#aaffec')
  fade.addColorStop(1, '#aaffec00')
  ctx.globalAlpha = 0.85
  line(ctx, a, b, fade, 1.45)
  ctx.globalAlpha = 0.33
  line(ctx, corner(-extent, edge, -16), corner(extent, edge, -16), fade, 0.8)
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
