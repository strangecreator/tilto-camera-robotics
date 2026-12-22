import { home, armPose, createSolver } from './kinematics.js'

// Same limits and rates as the Board simulator. Only geometry and camera math run here.
const limits = [
  [-105, 105],
  [-104, 98],
  [-80, 100],
  [-98, 86],
  [-90, 90],
  [-Infinity, Infinity]
]
const rates = { travel: 82, slide: 80, lift: 70, pan: 39, tilt: 29, roll: 36 }

export function createMotion() {
  const solver = createSolver(limits)
  let q = home.slice()
  let memory = {}
  let lastAxes = ''

  function pose() {
    return { ...armPose(q), ...solver.readouts(q), q: q.slice() }
  }

  function reset() {
    q = home.slice()
    memory = {}
    lastAxes = ''
    return pose()
  }

  function step(input, dt) {
    const { forward = 0, right = 0, up = 0, pan = 0, tilt = 0, roll = 0, autoRoll = true, speed = 1 } = input
    const scale = Math.max(1, Math.hypot(forward, right, up))
    const axes = {
      travel: forward / scale,
      slide: right / scale,
      lift: up / scale,
      pan,
      tilt,
      roll: autoRoll ? 0 : roll
    }
    const seconds = Math.min(0.1, dt) * Math.max(0.1, Math.min(1, speed))
    const steps = Math.ceil(seconds * 60)
    const active = Object.keys(axes).filter((k) => Math.abs(axes[k]) > 1e-6)
    const direction = active.map((k) => k + Math.sign(axes[k])).join() + autoRoll

    if (lastAxes !== direction) memory = {}
    lastAxes = direction
    if (!active.length || !(steps > 0)) return pose()

    const interval = seconds / steps
    const move = Object.fromEntries(
      active.map((k) => [k, rates[k] * Math.max(-1, Math.min(1, axes[k])) * interval])
    )
    for (let i = 0; i < steps; i++) {
      const result = solver.step(q, move, interval, memory, false, autoRoll)
      if (result.why) return { ...pose(), issue: result.why }
      q = result.q
    }
    return pose()
  }

  return { pose, step, reset }
}
