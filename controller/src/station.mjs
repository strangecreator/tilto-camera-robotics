import WebSocket from 'ws'

import { Planner } from './planner.mjs'
import { createSolver } from './solver.mjs'

const degrees = 360 / 4096
const same = (a, b) => a?.length === b.length && b.every((v, i) => v === a[i])
const six = (a) => Array.isArray(a) && a.length === 6
const rowWindow = ({ lo, hi }) => [lo, hi]
const bound = (x, [lo, hi]) => Math.min(hi, Math.max(lo, x))

export function stationAddress(value) {
  const url = new URL(value)

  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw Error('A USB station must be a loopback HTTP origin with an explicit port')
  }
  return url
}

// Read only numeric arrays and the short-lived socket credential from the
// operator's installed copy. Never evaluate code downloaded from a station.
export function readProfile(html) {
  const token = html.match(/<meta name="station-token" content="([\w-]{43})">/)?.[1]
  const read = (name) => {
    const value = html.match(new RegExp(name + '=\\[([\\d.,\\- ]+)\\]'))?.[1]
    if (!value) throw Error('Missing Variant E mapping')
    const numbers = JSON.parse('[' + value + ']')
    if (!six(numbers) || !numbers.every(Number.isFinite)) throw Error('Invalid encoder mapping')
    return numbers
  }

  const stationSign = read('sign'),
    zero = read('const zeroAt'),
    offset = read('const offsets')

  if (
    !token ||
    !html.includes('Movement control · E 1.6') ||
    !same(stationSign, [-1, 1, 1, 1, -1, -1]) ||
    zero.some((n) => !Number.isInteger(n) || n < 0 || n >= 4096) ||
    offset.some((n) => Math.abs(n) > 90)
  ) {
    throw Error('Unsupported station mapping')
  }

  // The bundled 1.6 station labels wrist roll backwards. On the calibrated
  // arm, increasing J5 counts rotate the head about the positive model axis.
  // Apply that convention to feedback and goals, preserving the upright zero.
  const sign = stationSign.with(4, 1)
  return {
    token,
    angle: (n, i) => offset[i] + sign[i] * (n - zero[i]) * degrees,
    count: (v, i) => zero[i] + Math.round(((v - offset[i]) * sign[i]) / degrees)
  }
}

function limits(profile, ranges) {
  return ranges.map(([lo, hi], i) => {
    const edge = [profile.angle(lo, i), profile.angle(hi, i)].sort((a, b) => a - b)
    if (i === 3) edge[1] = Math.min(edge[1], 90)
    if (i === 4) return [Math.max(-90, edge[0]), Math.min(90, edge[1])]
    return edge
  })
}

function validFrame(f) {
  if (
    !f?.online ||
    f.revision !== 5 ||
    !f.coordinated ||
    !six(f.rows) ||
    !six(f.travel) ||
    !Number.isSafeInteger(f.frame) ||
    !Number.isFinite(f.age) ||
    f.age < 0 ||
    !Array.isArray(f.thermal)
  )
    return false

  return f.rows.every((row, i) => {
    const range = f.travel[i]
    if (
      row.id !== i + 1 ||
      typeof row.torque !== 'boolean' ||
      !Array.isArray(range) ||
      range.length !== 2 ||
      ![row.pos, row.goal, row.lo, row.hi, ...range].every(Number.isSafeInteger)
    )
      return false
    return row.lo >= -7 * 4096 && row.hi <= 7 * 4096 && row.lo <= range[0] && range[0] < range[1] && range[1] <= row.hi
  })
}

export class Station {
  active = false
  arming = 0
  press = 0
  gesture = 0
  settling = null
  notice = ''
  online = true

  constructor(profile, f, send, canRelease, now) {
    if (!validFrame(f)) throw Error('Missing live encoders')

    this.simulated = f.mode === 'test'
    this.canRelease = canRelease
    this.profile = profile
    this.multi = f.rows[5].multiTurn === true
    this.write = send
    this.limits = limits(profile, f.travel)
    // Station v5 reserves the same number of counts on each end of the
    // cable-safe wrist envelope. The raw J4 servo limit sits beyond it.
    const windows = f.rows.map(rowWindow)
    const reserve = f.travel[3][0] - windows[3][0]
    windows[3][1] = Math.min(windows[3][1], f.travel[3][1] + reserve)
    this.feedback = createSolver(limits(profile, windows))
    this.planner = new Planner(this.limits)
    this.f = f
    this.observe(f, now)
    this.anchor()
  }

  send(data) {
    this.write({ ...data, frame: this.f.frame })
  }

  anchor() {
    this.last = this.f.poseOrigin?.slice() || this.counts.map((n, i) => bound(n, this.f.travel[i]))
    this.planner.hold(this.last.map(this.profile.angle))
    this.gesture = 0
    this.settling = null
  }

  stop(notice = '') {
    // op:stop on the v5 station is global. Never disturb another owner.
    const foreign = this.f.owned && !this.f.enabled && !this.f.engaging
    if (!foreign && (this.active || this.arming)) this.send({ op: 'stop' })
    this.active = false
    this.suspended = false
    this.arming = 0
    this.anchor()
    this.notice = notice
  }

  blocked() {
    const f = this.f
    if (!this.online || f.alarm || f.thermal.length || f.returning || f.busy || f.startBlock || f.returnOffer) return true
    if (f.owned && !f.enabled && !f.engaging) return true
    return !!(
      this.feedback.check(this.joints) ||
      this.planner.model.check(this.last.map(this.profile.angle)) ||
      this.feedback.sweep(this.joints, this.last.map(this.profile.angle))
    )
  }

  observe(f, now) {
    if (f.rejected) return this.stop('Station rejected a command. Check the local arm.')
    if (
      !validFrame(f) ||
      f.mode !== this.f.mode ||
      this.multi !== !!f.rows[5].multiTurn ||
      f.rows.some((r, i) => !same(rowWindow(r), rowWindow(this.f.rows[i])) || !same(f.travel[i], this.f.travel[i]))
    ) {
      this.online = false
      this.stop('Station offline or profile changed. Pair again.')
      throw Error('Station profile changed')
    }

    this.f = f
    this.seen = now - f.age
    this.counts = f.rows.map((r) => r.pos)
    this.joints = this.counts.map(this.profile.angle)
    this.engaged = f.rows.filter((r) => r.torque).length
    this.moving = !!(f.active || f.busy || f.rows.some((r) => r.moving))
    this.online = now - this.seen < 400

    if (!this.online || f.alarm || (f.owned && !f.enabled && !f.engaging)) {
      return this.stop(
        !this.online
          ? 'Stale feedback'
          : f.alarm
            ? 'Station alarm. Check the local arm.'
            : 'Another controller owns the arm.'
      )
    }

    if (this.arming && f.enabled) {
      this.anchor()
      if (this.engaged !== 6 || this.blocked()) return this.stop('Check the measured hold')
      this.arming = 0
      this.active = true
      this.notice = ''
    }

    if (!this.active) {
      this.anchor()
      return
    }

    if (!f.enabled || this.engaged !== 6) return this.stop('Station stopped. Check all six motors.')
    if (f.thermal.length || f.returning || this.suspended) {
      // The USB station owns verification, thermal debounce and short
      // inward corrections. Resume only from refreshed encoder feedback.
      if (this.gesture) this.send({ op: 'end', press: this.gesture })
      this.anchor()
      this.suspended = !!(f.thermal.length || f.returning || f.busy || f.active)
      this.notice = this.suspended ? 'Waiting for station verification' : ''
      return
    }

    const violation = this.feedback.check(this.joints)
    if (violation) return this.stop(violation)
    if (this.settling !== null && f.frame > this.settling && !f.busy && !f.active) this.anchor()
  }

  command(input, now) {
    const f = this.f
    if (!this.online || now - this.seen >= 400) return this.stop('Stale feedback')

    if (input.action === 'acquire') {
      if (this.active || this.arming) return
      if (this.blocked() || f.owned || this.moving) {
        this.notice = 'Check pose, clearance and local ownership'
        return
      }

      this.arming = now
      this.notice = 'Checking six holds'
      this.send({ op: 'enable', manual: true, holdAll: true, multiTurnJ6: this.multi })
      return
    }

    if (input.action === 'release') {
      if (
        !this.canRelease ||
        !this.engaged ||
        this.moving ||
        this.arming ||
        this.gesture ||
        this.settling !== null ||
        this.planner.moving ||
        (f.owned && !f.enabled)
      ) {
        this.notice = 'Stop and confirm support locally before release'
        return
      }
      this.active = false
      this.notice = ''
      this.anchor()
      this.send({ op: 'release', supported: true, ids: f.rows.filter((r) => r.torque).map((r) => r.id) })
      return
    }

    if (!this.active || this.suspended || f.busy || this.settling !== null) return
    if (input.action === 'hold') return this.hold()
    this.notice = ''
    const leg = this.planner.route
    const staged = leg?.next || leg?.checkpoint
    // Repeated clicks must never replan from an unconfirmed target.
    if (staged && input.action === 'reset') return
    this.planner.receive(input)
    if (staged && this.planner.route !== leg) this.hold()
  }

  hold() {
    if (this.gesture) this.end(false)
    this.planner.hold()
  }

  end(settled) {
    this.send({ op: 'end', press: this.gesture, settled })
    this.gesture = 0
    this.settling = this.f.frame
  }

  waypointReady(now) {
    const leg = this.planner.route
    if (!leg?.checkpoint) return true

    // Keep sending the waypoint until the USB station finishes its batch and
    // newer encoders confirm the wrist actually cleared the next leg.
    const f = this.f
    leg.arrival ??= { frame: f.frame, time: now }
    const confirmed = !this.gesture || (f.posePress === this.gesture && same(f.poseTarget, this.target()))
    const settled =
      f.frame > leg.arrival.frame &&
      confirmed &&
      !f.posePending &&
      f.rows.every((row, i) => !row.moving && Math.abs(this.joints[i] - leg.from[i]) <= 3)

    if (!settled && now - leg.arrival.time < 2000) return false

    const issue = settled ? this.feedback.sweep(this.joints, leg.dest) : 'Return stopped · waypoint unconfirmed'
    if (issue) {
      this.stop(issue)
      return false
    }

    leg.checkpoint = false
    return true
  }

  target() {
    return this.last.map((n, i) => (this.axes[i] ? n : this.seed[i]))
  }

  step(dt, now) {
    if (now - this.seen >= 400) {
      this.online = false
      return this.stop('Stale feedback')
    }
    if (this.arming && now - this.arming > 1000) return this.stop('Hold unconfirmed')
    const f = this.f
    if (!this.active || this.suspended || f.busy || this.settling !== null) return
    if (this.waypointReady(now)) this.planner.step(dt)
    if (!this.active) return

    const { angle, count } = this.profile
    const next = this.planner.q.map(count)
    const changed = !same(next, this.last)
    if (!changed && !this.gesture) return

    if (changed) {
      const q = next.map(angle)
      const issue = this.planner.model.sweep(this.last.map(angle), q)
      if (issue || next.some((v, i) => bound(v, f.travel[i]) !== v)) return this.stop(issue || 'Joint limit')

      if (!this.gesture) {
        if (this.feedback.sweep(this.joints, q)) return this.stop('Measured path blocked')
        const origin = same(f.poseOrigin, this.last) ? this.last.slice() : undefined
        this.gesture = ++this.press
        this.seed = origin || this.counts.map((n, i) => bound(n, f.travel[i]))
        this.axes = next.map(() => false)
        this.send({
          op: 'pose',
          press: this.gesture,
          start: true,
          counts: this.counts,
          coordinated: true,
          multiTurnJ6: this.multi,
          origin
        })
      }
      next.forEach((v, i) => {
        if (v !== this.last[i]) this.axes[i] = true
      })
      this.last = next
      this.changed = now
    }

    const target = this.target()
    if (
      !changed &&
      !this.planner.moving &&
      now - this.changed > 110 &&
      f.posePress === this.gesture &&
      !f.posePending &&
      !f.rows.some((r) => r.moving) &&
      same(f.poseTarget, target)
    )
      return this.end(true)

    if (changed || now - this.pushed > 70) {
      this.send({ op: 'pose', press: this.gesture, counts: target })
      this.pushed = now
    }
  }
}

export async function openStation(value, canRelease, finish, mode, secret, signal) {
  const headers = secret ? { 'X-Tilto-Station': secret } : {}
  const { origin, host } = stationAddress(value)
  async function get(path) {
    const timeout = AbortSignal.timeout(6000)
    const abort = signal ? AbortSignal.any([signal, timeout]) : timeout
    const res = await fetch(origin + path, { redirect: 'error', signal: abort, headers })
    if (!res.ok) throw Error('Station unavailable')
    return res
  }

  const info = await (await get('/station.json')).json()
  if (
    info.station !== 'so101-manual-e' ||
    info.revision !== 5 ||
    !info.coordinated ||
    !info.multiTurnJ6 ||
    !['usb', 'test'].includes(mode) ||
    info.mode !== mode
  ) {
    throw Error('Use the 1.6-E USB station')
  }
  const { token, ...profile } = readProfile(await (await get('/movement')).text())

  return new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://' + host + '/control', 'manual.' + token, {
      origin,
      headers,
      maxPayload: 128 * 1024,
      perMessageDeflate: false
    })
    let device
    const timeout = setTimeout(() => socket.terminate(), 8000)
    const write = (data) => {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 4096) return socket.terminate()
      socket.send(JSON.stringify(data))
    }
    let closed = false
    const fail = () => {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      socket.terminate()
      if (device) finish('Station disconnected. Check support and motor power.')
      else reject(Error('Station unavailable'))
    }

    socket.once('error', fail)
    socket.once('close', fail)
    if (signal?.aborted) return fail()
    signal?.addEventListener('abort', fail, { once: true })
    socket.on('message', (data) => {
      try {
        const f = JSON.parse(data.toString())
        const now = performance.now()

        if (device) return device.observe(f, now)
        if (f.mode !== info.mode || f.fault) return fail()
        if (!f.online) return
        clearTimeout(timeout)
        device = new Station(profile, f, write, canRelease, now)
        device.close = () => {
          closed = true
          socket.close()
        }
        resolve(device)
      } catch {
        fail()
      }
    })
  })
}
