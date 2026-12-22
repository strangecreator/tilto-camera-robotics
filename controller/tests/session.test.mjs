import test from 'node:test'
import assert from 'node:assert/strict'

import { home } from '../src/solver.mjs'
import { pairing, Simulation, Session, validate } from '../src/session.mjs'

const token = 'k'.repeat(43)
const url = 'https://camera.example/meetings/abc-123#device=' + token

function rig() {
  const d = new Simulation()
  const s = new Session(d)
  s.receive({ type: 'presence', online: true }, 0)
  let now = 0,
    seq = 0

  const send = (payload = {}) => {
    const { tick } = s.report(now)
    s.receive({ type: 'input', seq: seq++, tick, ...payload }, now)
    now += 40
    s.advance(now, 0.04)
    return s.report(now)
  }

  return { s, d, send }
}

test('device token comes from the meeting fragment and stays out of the endpoint', () => {
  assert.deepEqual(pairing(url), { address: 'wss://camera.example/control/v1/abc-123/device', token })
  assert.equal(
    pairing(url.replace('https://camera.example', 'http://127.0.0.1:7777')).address,
    'ws://127.0.0.1:7777/control/v1/abc-123/device'
  )
  for (const link of [
    url.replace('https', 'http'),
    url.replace('#', '?'),
    url.replace('device=', 'operator='),
    url + 'x',
    url.replace('camera', 'a@camera')
  ]) {
    assert.throws(() => pairing(link))
  }
})

test('malformed, mixed and stale input never arms the simulated device', () => {
  const { s, d } = rig()
  const request = { type: 'input', seq: 1, tick: s.report(0).tick, action: 'acquire' }
  const bad = [
    { keys: ['KeyW'] },
    { seq: -1 },
    { keys: ['unknown'] },
    { dx: NaN },
    { dy: 8193 },
    { speed: 0 },
    { speed: 1.6 },
    { path: 'fast' },
    { smooth: 1 },
    { levelHorizon: 'false' },
    { joint: [5, 9] },
    { action: '', joint: [-1, 4] },
    { action: '', joint: [1, Infinity] },
    { action: 'turn', turn: '360' },
    { action: 'turn', turn: 20, path: 'straight' }
  ]

  for (const fields of bad) assert.equal(validate({ ...request, ...fields }, d.limits), null)
  s.receive(request, 500)
  assert.equal(d.engaged, 0)
  s.receive({ ...request, tick: s.report(510).tick }, 511)
  assert.equal(d.engaged, 0)
  s.receive({ ...request, seq: 2, tick: s.report(520).tick }, 521)
  assert.equal(d.engaged, 6)
})

test('an expired heartbeat and a departed operator stop motion while six motors hold', () => {
  const { s, d, send } = rig()
  const unauthorised = send({ keys: ['KeyW'] })
  assert.deepEqual(unauthorised.joints, home)
  assert.equal(unauthorised.active, false)
  send({ action: 'acquire' })
  send({ action: 'mark' })
  let before
  for (let i = 0; i < 4; i++) before = send({ keys: ['KeyW'] })
  assert.equal(before.active, true)
  assert.equal(before.marked, true)
  assert.ok(before.delta[1] > 2)

  s.advance(800, 0.04)
  assert.equal(d.active, false)
  assert.equal(d.engaged, 6)
  assert.deepEqual(d.joints, before.joints)
  s.receive({ type: 'input', tick: before.tick, seq: 20, action: 'acquire' }, 801)
  assert.equal(d.active, false)
  s.receive({ type: 'presence', online: false }, 802)
  assert.equal(d.planner.mark, null)
  s.receive({ type: 'presence', online: true }, 803)
  assert.equal(d.active, false)
  assert.equal(d.engaged, 6)
  assert.equal(s.report(804).moving, false)
})

test('idle heartbeats before Acquire, after Stop and after release never start a watchdog', () => {
  const { s, d } = rig()
  d.engaged = 6
  let seq = 0
  const send = (now, action = '') => s.receive({ type: 'input', seq: ++seq, tick: s.report(now).tick, action }, now)
  const idle = (now, expected) => {
    send(now)
    s.advance(now + 600, 0.02)
    const state = s.report(now + 600)
    assert.equal(state.status, expected)
    assert.equal(state.signalExpired, false)
    assert.equal(state.active, false)
  }

  idle(10, 'Holding')
  send(650, 'acquire')
  send(700, 'stop')
  idle(750, 'Stopped')
  send(1400, 'release')
  idle(1450, 'Torque off')
})

test('expiry revokes outstanding ticks and logs timing without retaining untrusted fields', () => {
  const events = []
  const s = new Session(new Simulation(), (event, data) => events.push({ event, ...data }))
  s.receive({ type: 'presence', online: true }, 0)
  const tick = s.report(30).tick
  const input = { type: 'input', seq: 1, tick, action: 'acquire', token: 'private-test-field' }
  s.receive(input, 120)
  s.advance(529, 0.02)
  const live = s.report(529)
  assert.equal(live.active, true)

  // The new tick is fresh but predates the stop at the exact 500 ms deadline.
  s.receive({ ...input, seq: 2, tick: live.tick, action: 'reset' }, 530)
  const expired = s.report(531)
  assert.equal(expired.signalExpired, true)
  assert.equal(expired.active, false)
  assert.equal(expired.engaged, 6)
  assert.deepEqual(
    events.find((row) => row.event === 'control_expired'),
    {
      event: 'control_expired',
      seq: 1,
      tick,
      action: 'acquire',
      age: 500,
      gap: 410,
      arming: false,
      active: true
    }
  )
  assert.deepEqual(
    events.find((row) => row.event === 'expired_input'),
    {
      event: 'expired_input',
      seq: 2,
      tick: live.tick,
      action: 'reset',
      age: 1,
      gap: 410,
      arming: false,
      active: false
    }
  )
  assert.ok(!JSON.stringify(events).includes(input.token))

  // An echoed Stop must still revoke outstanding observations and preserve the explanation.
  s.receive({ ...input, action: 'stop' }, 535)
  s.receive({ ...input, seq: 3, tick: expired.tick }, 540)
  assert.equal(s.report(540).status, expired.status)
  s.receive({ ...input, seq: 4, tick: s.report(550).tick, action: '', keys: ['KeyW'] }, 551)
  s.advance(1100, 0.02)
  const still = s.report(1100)
  assert.equal(still.active, false)
  assert.deepEqual(still.joints, home)
  assert.equal(still.signalExpired, true)
  assert.equal(events.filter((row) => row.event === 'control_expired').length, 1)

  s.receive({ ...input, seq: 5, tick: still.tick }, 1101)
  assert.equal(s.report(1102).active, true)
  assert.equal(s.report(1103).signalExpired, false)
})

test('A, D, W, S, lift, roll, drag and Look use the physical camera axes', () => {
  const run = (payload) => {
    const { send } = rig()
    send({ action: 'acquire' })
    let r
    for (let i = 0; i < 10; i++) r = send(payload)
    return r
  }

  assert.ok(run({ keys: ['KeyA'] }).delta[0] < -15)
  assert.ok(run({ keys: ['KeyD'] }).delta[0] > 15)
  const forward = run({ keys: ['KeyW'] })
  assert.ok(forward.delta[1] > 15 && Math.abs(forward.delta[2]) < 2)
  assert.ok(Math.abs(forward.tilt) < 1 && Math.abs(forward.pan) < 1)
  assert.ok(run({ keys: ['KeyS'] }).delta[1] < -15)
  assert.ok(run({ keys: ['ShiftRight', 'KeyW'] }).delta[2] > 5)
  assert.ok(run({ keys: ['ArrowLeft'] }).roll > 5)
  assert.ok(run({ dx: 4, dy: 4 }).pan < 0)
  assert.ok(run({ dx: 4, look: true }).pan > 0)
  assert.ok(run({ dy: 4, look: true }).tilt < 0)
})

test('auto roll correction leaves idle poses alone, blocks manual roll and levels during steering', () => {
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    const { send } = rig()
    send({ action: 'acquire' })
    for (let i = 0; i < 10; i++) send({ keys: [key], levelHorizon: false })
    const banked = send({ action: 'hold' })
    assert.ok(Math.abs(banked.roll) > 9)

    const level = (keys = []) => send({ keys, levelHorizon: true })
    assert.equal(level().levelHorizon, true)
    for (let i = 0; i < 8; i++) assert.deepEqual(level([key]).joints, banked.joints)
    for (let i = 0; i < 25; i++) level([key, 'PanRight'])
    const end = level()
    assert.ok(end.pan - banked.pan > 30)
    assert.ok(Math.abs(end.roll) < Math.abs(banked.roll) / 2)

    const stopped = send({ levelHorizon: true, action: 'stop' })
    assert.equal(stopped.engaged, 6)
    assert.deepEqual(level(['KeyW']).joints, stopped.joints)
  }
})

test('switching correction on cancels a held roll and its smoothing history', () => {
  const { send } = rig()
  send({ action: 'acquire' })
  for (let i = 0; i < 5; i++) send({ keys: ['ArrowLeft'] })
  const q = send({ levelHorizon: true, action: 'hold' }).joints
  for (let i = 0; i < 12; i++) assert.deepEqual(send({ levelHorizon: true }).joints, q)
  for (let i = 0; i < 8; i++) send({ keys: ['ArrowRight'], levelHorizon: false })
  assert.ok(send().roll < 0)
})

test('continuous turns maintain phase, reset takes nearest arc, Stop and release are distinct', () => {
  const { send } = rig()
  send({ action: 'acquire' })
  send({ action: 'turn', turn: 1280 })

  let r
  for (let i = 0; i < 890; i++) r = send()
  assert.equal(r.joints[5], -1280)
  assert.equal(r.moving, false)
  assert.ok(Math.abs(r.pan + 160) < 0.1)
  send({ action: 'reset' })
  for (let i = 0; i < 150; i++) r = send()
  assert.equal(r.joints[5], -1440)
  assert.equal(send({ action: 'stop' }).torque, true)
  assert.equal(send({ keys: ['KeyW'] }).active, false)
  assert.equal(send({ action: 'release' }).engaged, 0)
})

test('Hold cancels a glide or turn while retaining control and mark', () => {
  const { send } = rig()
  send({ action: 'acquire' })
  send({ action: 'mark' })
  send({ action: 'turn', turn: -720 })
  for (let i = 0; i < 10; i++) send()
  const stopped = send({ action: 'hold' })

  assert.equal(stopped.active, true)
  assert.equal(stopped.moving, false)
  assert.ok(stopped.joints[5] > 0)
  assert.deepEqual(send().joints, stopped.joints)
  send({ action: 'glide' })
  let r
  for (let i = 0; i < 30; i++) r = send()
  assert.deepEqual(r.joints, home)
})

test('a joint slider changes one axis with interpolation and clearance checks', () => {
  const { send } = rig()
  send({ action: 'acquire' })
  const start = send({ joint: [0, 12] })
  assert.ok(start.joints[0] < 12)
  let r
  for (let i = 0; i < 18; i++) r = send()
  assert.deepEqual(r.joints, [12, ...home.slice(1)])
  send({ joint: [4, 90] })
  for (let i = 0; i < 35; i++) r = send()
  assert.ok(r.joints[4] < 90)
  assert.ok(/roll|clearance/i.test(r.status), r.status)
})

test('legacy settings follow the same smooth, best-effort route at a maximum of 1×', () => {
  const { d, send } = rig()
  const old = rig()
  send({ action: 'acquire' })
  old.send({ action: 'acquire' })

  for (const keys of [['ArrowRight'], ['KeyD', 'TiltUp'], ['KeyW', 'PanLeft'], ['KeyS'], ['KeyA'], ['KeyW']]) {
    for (let i = 0; i < 60; i++) {
      const input = { keys: i < 52 ? keys : [] }
      const r = send(input)
      const legacy = old.send({ ...input, speed: 1.5, smooth: false, path: 'straight' })

      assert.equal(old.d.planner.speed, 1)
      assert.ok(r.active && legacy.active)
      assert.deepEqual(legacy.joints, r.joints)
      assert.ok(r.joints.every(Number.isFinite))
      assert.ok(!d.planner.model.check(r.joints))
    }
  }
})

test('return to start checks the complete route and can be interrupted without releasing torque', () => {
  const { d, send } = rig()
  d.joints = [101, -65, -50, -33, 66, -121]
  assert.ok(!d.planner.model.check(d.joints))
  const start = send({ action: 'acquire' })
  const blocked = send({ action: 'reset' })

  assert.equal(blocked.moving, false)
  assert.match(blocked.status, /clearance/)
  assert.deepEqual(blocked.joints, start.joints)

  send({ action: 'stop' })
  d.joints = [25, -12, -30, 45, -8, 731]
  send({ action: 'acquire' })
  const moving = send({ action: 'reset', speed: 0.4 })

  assert.equal(moving.moving, true)
  assert.equal(d.planner.speed, 0.4)
  const stopped = send({ action: 'stop' })

  assert.equal(stopped.active, false)
  assert.equal(stopped.torque, true)
  assert.deepEqual(send().joints, moving.joints)
})

test('late Acquire stays idle and explains why through Stop, until a fresh request', () => {
  const d = new Simulation()
  const records = []
  const s = new Session(d, (event, data) => records.push({ event, ...data }))
  s.receive({ type: 'presence', online: true }, 0)
  const input = { type: 'input', action: 'acquire', tick: s.report(10).tick, seq: 1 }
  s.receive(input, 510)
  assert.equal(d.active, false)
  assert.equal(d.engaged, 0)
  assert.match(s.report(511).status, /arrived too late/)
  s.receive({ type: 'input', action: 'stop' }, 2510)
  const held = s.report(2520)
  assert.match(held.status, /arrived too late/)
  assert.equal(held.signalExpired, false)
  s.receive({ ...input, tick: held.tick, seq: 2 }, 2550)
  assert.equal(d.active, true)
  const acquired = records.filter((row) => row.event === 'acquisition')
  assert.equal(acquired.length, 1)
  assert.equal(acquired[0].age, 30)
  assert.equal(acquired[0].active, true)
})
