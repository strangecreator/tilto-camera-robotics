const pearl = ['#809794', '#d2e1df', '#ffffff', '#f3f8f6', '#b6cbc8', '#849e9a']
const graphite = ['#162726', '#3f5252', '#536a67', '#2f4241', '#1d302e', '#142220']
const mint = ['#398b79', '#79d7c0', '#cfffee', '#99efd5', '#77c9b4', '#386e65']
const offset = (p, axis, d) => p.map((v, i) => v + d * axis[i])

// Project the same joint frames as the WebGL view. Paint far surfaces first.
export function fallbackModel(canvas) {
  const ctx = canvas.getContext('2d')

  return (pose, frame) => {
    const { width, height, dpr, scale, project } = frame
    const { pivots, axes, phone, right, forward, up, lens } = pose
    const layers = []

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    function barrel(start, end, radius, colors = pearl, hub = false) {
      let a = project(start)
      let b = project(end)
      if (a[2] > b[2]) [a, b] = [b, a]

      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const span = Math.hypot(dx, dy)
      const length = Math.hypot(...start.map((v, i) => v - end[i])) * scale
      const r = radius * scale
      const cap = r * Math.sqrt(Math.max(0, 1 - (span / length) ** 2))

      layers.push([hub ? b[2] : (a[2] + b[2]) / 2, () => {
        ctx.translate(a[0], a[1])
        ctx.rotate(Math.atan2(dy, dx))

        const side = ctx.createLinearGradient(0, -r, 0, r)
        colors.forEach((color, i) => side.addColorStop(i / (colors.length - 1), color))
        ctx.beginPath()
        ctx.ellipse(0, 0, cap, r, 0, Math.PI / 2, Math.PI * 1.5)
        ctx.ellipse(span, 0, cap, r, 0, -Math.PI / 2, Math.PI / 2)
        ctx.closePath()
        ctx.fillStyle = side
        ctx.fill()

        if (cap < 0.25) return
        const face = (size, color) => {
          ctx.beginPath()
          ctx.ellipse(span, 0, cap * size, r * size, 0, 0, Math.PI * 2)
          ctx.fillStyle = color
          ctx.fill()
        }

        face(1, colors[4])
        face(0.94, colors[3])
        if (hub) {
          face(0.73, '#a4bab7')
          face(0.66, '#324644')
          face(0.48, '#192d2b')
          face(0.28, '#9df6dc')
        }
      }])
    }

    const z = axes[0]
    const base = [0, 0, 66]
    const joints = pivots.map((p, i) => i >= 1 && i <= 3 ? offset(p, axes[i], 17) : p)
    const [, shoulder, elbow, wrist, roll, pan] = joints
    const housing = offset(pan, axes[5], -19)
    const mount = offset(pan, axes[5], 10)
    const foot = offset(phone, up, -55)

    barrel(pivots[0], [0, 0, 13], 52)
    barrel([0, 0, 13], [0, 0, 54], 38)
    barrel([0, 0, 54], [0, 0, 60], 37, graphite)
    barrel([0, 0, 60], base, 34, mint)
    barrel(base, shoulder, 23)
    barrel(shoulder, elbow, 18)
    barrel(elbow, wrist, 16)
    barrel(wrist, roll, 16)
    barrel(roll, housing, 16, graphite)
    barrel(housing, mount, 16)
    barrel(mount, foot, 10, mint)
    barrel(foot, offset(phone, up, -34), 12, graphite)

    for (let i = 1; i < 6; i++) {
      const length = [0, 56, 49, 48, 16, 11][i]
      const radius = [0, 24, 21, 20, 19, 17][i]
      barrel(offset(joints[i], axes[i], -length / 2), offset(joints[i], axes[i], length / 2), radius, pearl, true)
    }

    // The projected right and up vectors keep the screen aligned through roll and continuous head pan.
    const center = project(phone)
    const front = project(offset(phone, forward, 1))[2] >= center[2]
    const x = project(offset(phone, right, 1))
    const y = project(offset(phone, up, -1))
    const facing = front ? 1 : -1

    layers.push([center[2], () => {
      for (let depth = -5; depth <= 5; depth++) {
        const [px, py] = project(offset(phone, forward, depth * facing))
        ctx.save()
        ctx.transform(x[0] - center[0], x[1] - center[1], y[0] - center[0], y[1] - center[1], px, py)
        ctx.fillStyle = depth === 5 ? '#edf6f5' : '#9aafac'
        ctx.beginPath()
        ctx.roundRect(-75, -37, 150, 74, 9)
        ctx.fill()
        if (depth === 5) {
          const glass = ctx.createLinearGradient(-40, -37, 24, 37)
          glass.addColorStop(0, '#425c5a')
          glass.addColorStop(1, '#132724')
          ctx.fillStyle = glass
          ctx.beginPath()
          ctx.roundRect(-70, -32, 140, 64, 6)
          ctx.fill()
        }
        ctx.restore()
      }
    }])

    const from = project(lens)
    const to = project(offset(lens, forward, 90))
    const beam = ctx.createLinearGradient(from[0], from[1], to[0], to[1])
    beam.addColorStop(0, 'rgba(136, 255, 219, .35)')
    beam.addColorStop(1, 'rgba(136, 255, 219, .03)')
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0])
    const spread = 30 * scale

    layers.push([(from[2] + to[2]) / 2, () => {
      ctx.fillStyle = beam
      ctx.beginPath()
      ctx.moveTo(from[0], from[1])
      ctx.lineTo(to[0] - spread * Math.sin(angle), to[1] + spread * Math.cos(angle))
      ctx.lineTo(to[0] + spread * Math.sin(angle), to[1] - spread * Math.cos(angle))
      ctx.closePath()
      ctx.fill()
      ctx.strokeStyle = 'rgba(157, 246, 220, .45)'
      ctx.lineWidth = 0.7
      ctx.stroke()
    }])

    if (front) layers.push([Infinity, () => {
      ctx.fillStyle = '#9df6dc'
      ctx.beginPath()
      ctx.arc(from[0], from[1], 6 * scale, 0, Math.PI * 2)
      ctx.fill()
    }])

    layers.sort((a, b) => a[0] - b[0])
    for (const [, draw] of layers) {
      ctx.save()
      draw()
      ctx.restore()
    }
  }
}
