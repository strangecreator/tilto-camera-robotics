import { randomInt } from 'node:crypto'

import { home } from './solver.mjs'
import { Planner, allowedKeys } from './planner.mjs'

export { pairing } from './pairing.mjs'

const actions = new Set(['', 'stop', 'hold', 'release', 'acquire', 'reset', 'mark', 'glide', 'turn'])
const valid = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi
const motionTimeout = 500
const controlTimeout = 1500
const expiryNotice = 'Control paused · input delayed. Select Acquire to resume.'

export function validate(data, limits) {
  const {
    type,
    tick,
    seq,
    keys = [],
    dx = 0,
    dy = 0,
    look = false,
    flippedPhone = false,
    levelHorizon = false,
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
    typeof flippedPhone !== 'boolean' ||
    typeof levelHorizon !== 'boolean' ||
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

  // Older receivers omit the switch. Preserve their gesture-relative horizon.
  return { tick, seq, keys, dx, dy, look, speed: Math.min(speed, 1), flippedPhone, levelHorizon, action, joint, turn }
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

  hold() {
    this.planner.hold(this.joints)
  }

  stop() {
    this.active = false
    this.hold()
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
  watchdog = null
  lastInputAt = null
  sequence = -1
  serial = randomInt(1, 2 ** 32)
  events = new Map()
  notice = ''

  constructor(device, record = () => {}) {
    this.record = record
    this.device = device
  }

  get controlling() {
    return !!(this.device.active || this.device.arming)
  }

  timing({ seq, tick, action }, sent, now) {
    return {
      seq,
      tick,
      action,
      age: sent === undefined ? null : Math.round(now - sent),
      gap: this.lastInputAt === null ? null : Math.round(now - this.lastInputAt),
      arming: !!this.device.arming,
      active: this.device.active
    }
  }

  stop(notice = '') {
    this.record('stop', { notice })
    this.device.stop()
    this.events.clear()
    this.notice = notice
    this.watchdog = null
  }

  receive(data, now) {
    if (data?.type === 'presence') {
      this.stop()
      this.present = data.online === true
      this.record('presence', { online: this.present })
      this.sequence = -1
      this.lastInputAt = null
      this.device.planner.mark = null
      return
    }

    if (!this.present) return
    if (data?.type === 'input' && data.action === 'stop') {
      // The receiver can echo Stop after observing a station stop or timeout.
      const cause = !this.controlling && (this.device.notice || this.notice)
      return this.stop(cause || 'Stopped')
    }

    // Echo a recent telemetry tick so network delay is measurable with a
    // single monotonic clock, even when the laptop clock differs from ours.
    const input = validate(data, this.device.limits)
    if (!input) return this.stop('Invalid control input')
    const sent = this.events.get(input.tick)
    this.expire(now)
    if (input.seq <= this.sequence) return this.record('ignored_sequence', this.timing(input, sent, now))
    this.sequence = input.seq
    // Recovery requires a neutral input echoing a tick issued after the hold.
    const neutral = !input.action && !input.keys.length && !input.dx && !input.dy && !input.joint
    if (!this.events.has(input.tick) || now - sent >= motionTimeout || (this.watchdog?.held && !neutral)) {
      if (input.action === 'acquire' && !this.controlling && this.notice !== expiryNotice && !this.device.notice) {
        this.notice = 'Acquire arrived too late. Select Acquire to retry.'
      }
      return this.record('expired_input', this.timing(input, sent, now))
    }

    const { seq, tick, keys, dx, dy, speed, action, joint, turn, look } = input
    const age = Math.round(now - sent)
    this.record('input', {
      seq,
      tick,
      age,
      keys,
      dx,
      dy,
      speed,
      flippedPhone: input.flippedPhone,
      levelHorizon: input.levelHorizon,
      action,
      joint,
      look,
      turn: action === 'turn' ? turn : undefined
    })

    this.lastInputAt = now
    this.device.command(input, now)
    if (action === 'acquire') {
      const d = this.device
      const f = d.f
      this.record('acquisition', {
        seq,
        tick,
        age,
        active: d.active,
        arming: !!d.arming,
        engaged: d.engaged,
        moving: d.moving,
        notice: d.notice,
        frame: f?.frame,
        feedbackAge: Number.isFinite(d.seen) ? Math.round(now - d.seen) : null,
        counts: d.counts,
        busy: !!f?.busy,
        owned: !!f?.owned,
        returning: !!f?.returning,
        blocked: !!f?.startBlock,
        returnOffer: !!f?.returnOffer,
        alarm: !!f?.alarm,
        thermal: f?.thermal?.length
      })
    }
    // Holding torque alone does not grant remote control.
    this.watchdog = this.controlling ? { seq, tick, action, sent } : null
    if (this.controlling || action === 'release') this.notice = ''
  }

  expire(now) {
    if (!this.watchdog) return
    if (!this.controlling) {
      this.watchdog = null
      return
    }
    const age = now - this.watchdog.sent
    if (age < motionTimeout) return

    // Keep an acquired session through brief gaps, but never extend a gesture or a pending torque request.
    if (this.device.active && age < controlTimeout) {
      if (this.watchdog.held) return

      this.watchdog.held = true
      this.events.clear()
      this.device.hold()
      this.record('delay', { reason: 'network', ...this.timing(this.watchdog, this.watchdog.sent, now) })
      return
    }

    this.record('control_expired', this.timing(this.watchdog, this.watchdog.sent, now))
    this.stop(expiryNotice)
  }

  advance(now, dt) {
    this.expire(now)
    this.device.step(dt, now)
  }

  report(now) {
    const d = this.device
    const p = d.planner
    const tick = ++this.serial
    for (const [id, sent] of this.events) if (now - sent >= motionTimeout) this.events.delete(id)
    this.events.set(tick, now)
    const inputHeld = !!(d.active && this.watchdog?.held)
    const fallback = d.active && !inputHeld ? 'In control' : d.engaged ? 'Holding' : 'Torque off'
    const status = d.notice || this.notice || p.issue || fallback

    return {
      type: 'state',
      tick,
      simulated: d.simulated,
      online: d.online,
      torque: d.engaged === 6,
      engaged: d.engaged,
      active: d.active,
      arming: !!d.arming,
      inputHeld,
      signalExpired: status === expiryNotice,
      marked: !!p.mark,
      levelHorizon: p.levelHorizon,
      moving: d.active && (p.moving || !!d.moving),
      canRelease: d.canRelease,
      status,
      joints: d.joints,
      limits: d.limits,
      target: p.q,
      ...p.model.readouts(d.joints)
    }
  }
}
