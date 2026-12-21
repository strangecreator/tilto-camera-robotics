import { randomInt } from 'node:crypto'

import { home } from './solver.mjs'
import { Planner, allowedKeys } from './planner.mjs'

export { pairing } from './pairing.mjs'

const actions = new Set(['', 'stop', 'hold', 'release', 'acquire', 'reset', 'mark', 'glide', 'turn'])
const valid = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi
const inputAge = 500

export function validate(data, limits) {
  const {
    type,
    tick,
    seq,
    keys = [],
    dx = 0,
    dy = 0,
    look = false,
    speed = 1,
    smooth = true,
    path = 'best',
    action = '',
    joint = null,
    turn = 0
  } = data ?? {}

  if (type !== 'input' || !Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(tick)) return null
  if (!Array.isArray(keys) || keys.length > allowedKeys.size || keys.some((k) => !allowedKeys.has(k))) return null
  if (!valid(dx, -8192, 8192) || !valid(dy, -8192, 8192) || !valid(speed, 0.1, 1.5)) return null
  if (
    typeof smooth !== 'boolean' ||
    typeof look !== 'boolean' ||
    !['straight', 'best'].includes(path) ||
    !actions.has(action)
  )
    return null
  if (action === 'turn' && (!Number.isFinite(turn) || !valid(Math.abs(turn), 360 / 4096, 1e6) || path === 'straight'))
    return null

  if (joint !== null) {
    if (!Array.isArray(joint) || joint.length !== 2 || !Number.isInteger(joint[0]) || !limits[joint[0]] || action)
      return null
    if (!valid(joint[1], ...limits[joint[0]])) return null
  }
  if ((action || joint) && (keys.length || dx || dy)) return null

  // Older receivers can still send 1.5×, straight or direct. Validate their
  // wire format above, then apply one motion profile for every operator.
  return { tick, seq, keys, dx, dy, look, speed: Math.min(speed, 1), action, joint, turn }
}

export class Simulation {
  simulated = true
  canRelease = true
  active = false
  online = true
  engaged = 0
  limits = [
    [-105, 105],
    [-104, 98],
    [-80, 100],
    [-98, 86],
    [-90, 90],
    [-Infinity, Infinity]
  ]
  joints = home.slice()
  planner = new Planner(this.limits)

  stop() {
    this.active = false
    this.planner.hold(this.joints)
  }

  command(input) {
    if (input.action === 'acquire') {
      this.engaged = 6
      this.active = true
      this.planner.hold(this.joints)
    } else if (input.action === 'release') {
      this.stop()
      this.engaged = 0
    } else if (this.active) this.planner.receive(input)
  }

  step(dt) {
    if (this.active) this.planner.step(dt)
    this.joints = this.planner.q
  }
}

export class Session {
  present = false
  deadline = 0
  sequence = -1
  serial = randomInt(1, 2 ** 32)
  events = new Map()
  notice = ''

  constructor(device, record = () => {}) {
    this.record = record
    this.device = device
  }

  stop(notice = '') {
    this.record('stop', { notice })
    this.device.stop()
    this.events.clear()
    this.notice = notice
    this.deadline = 0
  }

  receive(data, now) {
    if (data?.type === 'presence') {
      this.stop()
      this.present = data.online === true
      this.record('presence', { online: this.present })
      this.sequence = -1
      this.device.planner.mark = null
      return
    }

    if (!this.present) return
    if (data?.type === 'input' && data.action === 'stop') return this.stop('Stopped')

    // Echo a recent telemetry tick so network delay is measurable with a
    // single monotonic clock, even when the laptop clock differs from ours.
    this.expire(now)
    const input = validate(data, this.device.limits)
    if (!input) return this.stop('Invalid control input')
    if (input.seq <= this.sequence) return this.record('ignored_sequence', { seq: input.seq })
    this.sequence = input.seq
    const sent = this.events.get(input.tick)
    if (sent === undefined || now - sent >= inputAge) return this.record('expired_input', { seq: input.seq })
    const { seq, tick, keys, dx, dy, speed, action, joint, turn, look } = input
    const age = Math.round(now - sent)
    this.record('input', { seq, tick, age, keys, dx, dy, speed, action, joint, look, turn: action === 'turn' ? turn : undefined })

    this.deadline = sent + inputAge
    if (input.action || input.joint || input.keys.length || input.dx || input.dy) this.notice = ''
    this.device.command(input, now)
  }

  expire(now) {
    if (this.deadline && now >= this.deadline) this.stop('Control paused · signal expired')
  }

  advance(now, dt) {
    this.expire(now)
    this.device.step(dt, now)
  }

  report(now) {
    const d = this.device
    const p = d.planner
    const tick = ++this.serial
    for (const [id, sent] of this.events) if (now - sent >= inputAge) this.events.delete(id)
    this.events.set(tick, now)
    const fallback = d.active ? 'In control' : d.engaged ? 'Holding' : 'Torque off'

    return {
      type: 'state',
      tick,
      simulated: d.simulated,
      online: d.online,
      torque: d.engaged === 6,
      engaged: d.engaged,
      active: d.active,
      marked: !!p.mark,
      moving: d.active && (p.moving || !!d.moving),
      canRelease: d.canRelease,
      status: d.notice || this.notice || p.issue || fallback,
      joints: d.joints,
      limits: d.limits,
      target: p.q,
      ...p.model.readouts(d.joints)
    }
  }
}
