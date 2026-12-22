import { home, commandGlide, createSolver } from './solver.mjs'

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
const rates = { pan: 39, tilt: 29, travel: 82, slide: 80, lift: 70, roll: 36 }
const peak = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))
const motionKeys = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight', 'PanRight', 'PanLeft', 'TiltUp', 'TiltDown']

export const allowedKeys = new Set([...motionKeys, 'ShiftLeft', 'ShiftRight'])

function keyboard(keys, dt) {
  const has = (key) => Number(keys.includes(key))
  const forward = has('KeyW') - has('KeyS')
  const lift = has('ShiftLeft') || has('ShiftRight')
  const slide = has('KeyD') - has('KeyA')
  const length = Math.max(1, Math.hypot(forward, slide))
  const input = {
    [lift ? 'lift' : 'travel']: forward / length,
    slide: slide / length,
    roll: has('ArrowLeft') - has('ArrowRight'),
    pan: has('PanRight') - has('PanLeft'),
    tilt: has('TiltUp') - has('TiltDown')
  }

  return Object.fromEntries(
    Object.entries(input)
      .filter(([, v]) => v)
      .map(([k, v]) => [k, v * rates[k] * dt])
  )
}

// Reset and marks return over the shortest permitted arc. An explicit turn
// keeps its entire requested displacement on the signed encoder branch.
function nearest(value, from, [lo, hi]) {
  const first = Math.ceil((lo - value) / 360)
  const last = Math.floor((hi - value) / 360)
  return value + 360 * clamp(Math.round((from - value) / 360), first, last)
}

function segment(from, dest, next = null) {
  const d = peak(from, dest)
  const duration = Math.max(0.2, (d * 1.875) / 70, Math.sqrt((d * 5.8) / 240))
  return { from: from.slice(), dest, elapsed: 0, duration, next }
}

// Keep J6 still while reducing roll. Try J5 alone before sharing travel with the other axes.
// In a folded pose the phone may need to clear the links before J5 can turn.
function returnRoute(model, q, dest) {
  const roll = Math.abs(q[4] - dest[4])
  const pan = Math.abs(q[5] - dest[5])
  const fraction = roll / (roll + pan || 1)
  const centered = q.with(4, dest[4])
  const split = centered.map((v, i) => (i < 4 ? v + (dest[i] - v) * fraction : v))
  const unfolded = [q[0], ...dest.slice(1, 4), q[4], q[5]]

  const candidates = [[centered], [split]]
  for (const pose of [unfolded, q.with(2, dest[2]), q.with(1, dest[1]), q.with(3, dest[3])]) {
    candidates.push([pose], [pose, pose.with(4, dest[4])])
  }

  for (const via of candidates) {
    const points = [q, ...via, dest]
    if (points.some((p, i) => i > 0 && model.sweep(points[i - 1], p, true))) continue

    let route = null
    for (let i = points.length - 1; i > 0; i--) {
      if (peak(points[i - 1], points[i]) > 1e-8) route = segment(points[i - 1], points[i], route)
    }
    return route
  }
  return null
}

export class Planner {
  constructor(limits) {
    this.limits = limits
    this.model = createSolver(limits)
    this.flippedPhone = false
    this.flow = commandGlide()
    this.speed = 1
    this.levelHorizon = false
    this.hold(home)
  }

  hold(q = this.q) {
    this.q = q.slice()
    this.keys = []
    this.dx = this.dy = 0
    this.memory = {}
    this.flow.reset()
    this.route = null
    this.issue = ''
  }

  get moving() {
    return !!(
      this.route ||
      this.memory.start ||
      this.keys.some((k) => motionKeys.includes(k)) ||
      Math.abs(this.dx) > 0.01 ||
      Math.abs(this.dy) > 0.01
    )
  }

  receive(input) {
    const { action, dx, dy, look, speed, joint, turn } = input
    const leveling = input.levelHorizon ?? this.levelHorizon
    const flipped = input.flippedPhone ?? this.flippedPhone
    const keys = leveling ? input.keys.filter((k) => k !== 'ArrowLeft' && k !== 'ArrowRight') : input.keys
    const dragging = dx || dy || keys.some((k) => motionKeys.includes(k))

    if (this.levelHorizon !== leveling || this.flippedPhone !== flipped) {
      this.hold()
      this.levelHorizon = leveling
      this.flippedPhone = flipped
    }
    if (action === 'hold') return this.hold()
    if (action === 'mark') this.mark = this.q.slice()

    this.speed = speed

    if (dragging && this.route) this.hold()
    this.keys = keys

    // Drag grabs the scene. Captured Look points the camera instead.
    const multiplier = look ? 1 : -1.6
    const x = multiplier * dx
    const y = multiplier * dy
    this.dx = clamp((this.dx * x < 0 ? 0 : this.dx) + x * 0.115, -12, 12)
    this.dy = clamp((this.dy * y > 0 ? 0 : this.dy) - y * 0.105, -12, 12)
    if (dragging) this.issue = ''

    if (joint) {
      const [axis, target] = joint
      if (this.route?.axis !== axis) {
        this.hold()
        this.route = { axis, raw: this.q[axis], flow: commandGlide() }
      }
      this.route.target = target
    } else if (action === 'reset' || action === 'glide') {
      this.hold()
      if (action === 'glide' && !this.mark) {
        this.issue = 'Set a mark first'
        return
      }
      const dest = (action === 'reset' ? home : this.mark).slice()
      dest[5] = nearest(dest[5], this.q[5], this.limits[5])
      this.issue = this.model.check(this.q) || this.model.check(dest)
      if (this.issue) return

      this.issue = this.model.sweep(this.q, dest, action === 'reset') || ''
      if (!this.issue) this.route = segment(this.q, dest)
      else if (action === 'reset') {
        this.route = returnRoute(this.model, this.q, dest)
        if (this.route) this.issue = ''
      }
    } else if (action === 'turn') {
      this.hold()
      const dest = this.q.slice()
      dest[5] -= turn
      const [lo, hi] = this.limits[5]

      if (dest[5] < lo || dest[5] > hi) {
        this.issue = 'J6 turn exceeds remaining servo travel'
        return
      }

      // A pure J6 rotation repeats every turn. Check one revolution up
      // front and every step as it runs, even on an extended turn.
      const probe = dest.slice()
      if (Math.abs(turn) > 360) probe[5] = this.q[5] - Math.sign(turn) * 360
      this.issue = this.model.sweep(this.q, probe) || ''

      if (!this.issue) {
        const distance = Math.abs(turn)
        const ramp = Math.min(0.35, Math.sqrt(distance / 120))
        this.route = { from: this.q.slice(), dest, elapsed: 0, duration: ramp + Math.max(ramp, distance / rates.pan), ramp }
      }
    }
  }

  advanceRoute(dt) {
    const a = this.route
    const next = this.q.slice()

    if (a.axis !== undefined) {
      const step = clamp(a.target - a.raw, -90 * dt, 90 * dt)
      a.raw += step
      next[a.axis] += a.flow.update(step ? { angle: step } : {}, dt).angle || 0

      if (Math.abs(next[a.axis] - a.target) < 0.0001 && Math.abs(a.raw - a.target) < 0.0001) {
        next[a.axis] = a.target
        this.route = null
      }
    } else {
      const { duration, ramp } = a
      const t = (a.elapsed = Math.min(duration, a.elapsed + dt))
      let u = t / duration

      if (ramp) {
        const ease = (x) => (x - (ramp / Math.PI) * Math.sin((Math.PI * x) / ramp)) / 2
        u =
          (t < ramp ? ease(t) : t > duration - ramp ? duration - ramp - ease(duration - t) : t - ramp / 2) /
          (duration - ramp)
      } else {
        u = u ** 3 * (10 + u * (-15 + 6 * u))
      }

      for (let i = 0; i < 6; i++) next[i] = t === duration ? a.dest[i] : a.from[i] + (a.dest[i] - a.from[i]) * u
      if (t === duration) {
        this.route = a.next ?? null
        if (this.route) this.route.checkpoint = true
      }
    }

    this.issue = this.model.sweep(this.q, next) || ''
    if (this.issue) this.route = null
    else this.q = next
  }

  step(elapsed) {
    const seconds = clamp(elapsed, 0, 0.05) * this.speed
    if (!seconds) return
    if (this.route) return this.advanceRoute(seconds)

    const input = keyboard(this.keys, seconds)
    const alpha = Math.min(1 - Math.exp(-seconds * 26), (seconds * 86) / Math.max(0.001, Math.hypot(this.dx, this.dy)))

    if (Math.abs(this.dx) > 0.01) {
      input.pan = (input.pan || 0) + this.dx * alpha
      this.dx *= 1 - alpha
    }
    if (Math.abs(this.dy) > 0.01) {
      input.tilt = (input.tilt || 0) + this.dy * alpha
      this.dy *= 1 - alpha
    }

    const cmd = this.flow.update(input, seconds)
    if (!Object.values(cmd).some((x) => Math.abs(x) > 1e-8)) {
      if (this.memory.start) this.memory = {}
      return
    }

    const n = Math.max(1, Math.ceil(seconds * 60 - 1e-8))
    // Joint targets, clearance and homing stay in the Board frame.
    const steering = this.flippedPhone ? (this.flippedModel ??= createSolver(this.limits, true)) : this.model
    const inc = Object.fromEntries(Object.entries(cmd).map(([k, v]) => [k, v / n]))
    const settling = !Object.keys(input).length && Object.keys(cmd).every((k) => k === 'pan' || k === 'tilt')

    for (let i = 0; i < n; i++) {
      const prior = settling && this.memory.prev
      const advance = () => steering.step(this.q, inc, seconds / n, this.memory, false, this.levelHorizon)
      let result = advance()

      if (prior && result.why === 'Reach limit') {
        this.memory.prev = null
        result = advance()
      }
      if (result.why) {
        this.issue = result.why
        this.dx = this.dy = 0
        return
      }
      this.q = result.q
      this.issue = ''
    }
  }
}
