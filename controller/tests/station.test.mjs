import test from 'node:test'
import assert from 'node:assert/strict'

import { home } from '../src/solver.mjs'
import { Session } from '../src/session.mjs'
import { Station, readProfile, stationAddress } from '../src/station.mjs'

const html =
  '<meta name="station-token" content="' +
  'v'.repeat(43) +
  '">' +
  'Movement control · E 1.6 const offsets=[0,0,0,0,0,0], sign=[-1,1,1,1,-1,-1] const zeroAt=[2048,2048,2048,2048,2048,2048]'
const profile = readProfile(html)
const travel = Array.from({ length: 6 }, (_, i) => (i === 5 ? [-28672, 28672] : [0, 4095]))
const positions = [2048, 1809, 1604, 2731, 2048, 2048]

function frame(overrides = {}) {
  const rows = positions.map((pos, i) => ({
    id: i + 1,
    pos,
    goal: pos,
    lo: travel[i][0],
    hi: travel[i][1],
    multiTurn: i === 5,
    torque: true,
    moving: false
  }))
  return {
    mode: 'test',
    frame: 1,
    online: true,
    revision: 5,
    coordinated: true,
    age: 5,
    thermal: [],
    rows,
    travel,
    ...overrides
  }
}

function station(initial = frame(), canRelease = false) {
  const writes = []
  const device = new Station(profile, initial, (p) => writes.push(p), canRelease, 10)
  const session = new Session(device)
  session.receive({ type: 'presence', online: true }, 10)
  let seq = 0
  function input(now, payload) {
    const { tick } = session.report(now)
    session.receive({ type: 'input', seq: seq++, tick, ...payload }, now)
    session.advance(now, 0.03)
  }
  return { device, session, writes, input }
}

test('the station only accepts a direct loopback origin and the expected Variant E mapping', () => {
  for (const origin of [
    'http://example.org:4567',
    'https://localhost:9000',
    'http://127.0.0.1:8080/a',
    'http://a@localhost:90'
  ]) {
    assert.throws(() => stationAddress(origin))
  }
  assert.equal(stationAddress('http://127.0.0.1:1919/').port, '1919')
  assert.throws(() => readProfile(html.replace('1.6', '1.5')))
  assert.throws(() => readProfile(html.replace('[-1', '[1')))
  assert.throws(() => readProfile(html.replace('2048', '4096')))
  assert.deepEqual(positions.map(profile.angle).map(profile.count), positions)
  assert.equal(profile.count(profile.angle(-12700, 5), 5), -12700)
  assert.equal(profile.count(profile.angle(20110, 5), 5), 20110)
})

test('J5 increases from the upright reference in both feedback and commands, independently of J6', () => {
  const arm = readProfile(html.replace('2048,2048]', '2044,1511]'))
  assert.equal(arm.angle(2044, 4), 0)
  assert.equal(arm.angle(3004, 4), 84.375)
  assert.equal(arm.angle(3005, 4), 84.462890625)
  assert.equal(arm.angle(5142, 5), -319.130859375)
  assert.equal(arm.count(0, 4), 2044)
  assert.equal(arm.count(45, 4), 2556)
  assert.equal(arm.count(-45, 4), 1532)
  for (const n of [1020, 2044, 3005, 3058, 3068]) assert.equal(arm.count(arm.angle(n, 4), 4), n)
})

test('coordinated motion starts at the measured frame and the gateway preserves all six holds on loss', () => {
  const { device, session, writes, input } = station()
  input(20, { keys: ['KeyW'] })
  assert.equal(writes.length, 0)
  input(40, { action: 'acquire' })
  input(60, { keys: ['KeyW'] })
  assert.deepEqual(writes, [{ op: 'enable', frame: 1, manual: true, holdAll: true, multiTurnJ6: true }])
  device.observe(frame({ owned: true, enabled: true, frame: 2 }), 70)
  input(80, { keys: ['KeyW'], smooth: false })
  assert.equal(writes.length, 1)
  input(110, { keys: ['KeyW'], smooth: false })
  assert.ok(device.active)
  assert.equal(writes.length, 3)
  assert.equal(writes[1].start, true)
  assert.equal(writes[1].coordinated, true)
  assert.equal(writes[1].multiTurnJ6, true)
  assert.deepEqual(writes[1].counts, positions)
  assert.notDeepEqual(writes[2].counts, positions)
  assert.equal(writes[2].press, writes[1].press)
  assert.equal(writes[2].frame, 2)

  session.receive({ type: 'presence', online: false }, 120)
  assert.equal(writes.at(-1).op, 'stop')
  assert.equal(device.engaged, 6)
  assert.equal(device.active, false)
  assert.ok(!writes.some((w) => w.op === 'release'))
})

function pose(counts, n) {
  const state = frame({ frame: n, owned: n > 1, enabled: n > 1 })
  state.rows.forEach((row, i) => {
    row.pos = row.goal = counts[i]
  })
  return state
}

test('return to start sends calibrated meeting counts over the nearest J6 arc', () => {
  const start = [18, -14, -44, 50, 5, -746].map(profile.count)
  const target = [...home.slice(0, 5), -720].map(profile.count)
  const { device, writes, input } = station(pose(start, 1))

  input(20, { action: 'acquire' })
  device.observe(pose(start, 2), 40)
  input(50, { action: 'reset' })

  let actual = start
  for (let i = 1; i < 50; i++) {
    const now = 50 + 30 * i
    device.observe(pose(actual, i + 2), now)
    input(now, {})
    const next = writes.at(-1).counts
    if (!next) continue

    assert.ok(!device.planner.model.sweep(actual.map(profile.angle), next.map(profile.angle)))
    assert.ok(next[5] <= actual[5] && next[5] >= target[5])
    actual = next
  }

  assert.equal(device.active, true)
  assert.equal(device.planner.moving, false)
  assert.deepEqual(actual, target)
})

function returnAtWaypoint() {
  // Exercise the negative-roll side of the R21 boundary with synthetic counts.
  const start = [106.96, -82.17, 50.74, -16.69, -87.8, -319.31].map(profile.count)
  const { device, writes, input } = station(pose(start, 1))
  let now = 50
  let n = 2

  input(20, { action: 'acquire' })
  device.observe(pose(start, n), 40)
  input(now, { action: 'reset' })

  function advance({ lag = 0, pending = false, moving = false, fresh = true, action = '', keys = [] } = {}) {
    now += 30

    if (fresh) {
      const { op, counts = device.last, press } = writes.at(-1)
      const state = pose(counts, ++n)
      state.rows[4].pos = Math.max(start[4], counts[4] - lag)
      state.rows[4].moving = moving
      if (op === 'pose') Object.assign(state, { active: op, posePress: press, poseTarget: counts, posePending: pending })

      device.observe(state, now)
    }

    input(now, { action, keys })
  }

  while (n < 120 && !device.planner.route?.checkpoint) advance({ lag: 64 })
  assert.ok(device.planner.route?.checkpoint)
  assert.equal(writes.at(-1).counts[4], profile.count(0, 4))

  return { device, writes, advance, start }
}

test('R21 return waits for fresh settled J5 feedback before turning J6', () => {
  const { writes, advance, start } = returnAtWaypoint()
  advance()

  for (const delay of [{ fresh: false }, { lag: 64 }, { pending: true }, { moving: true }]) {
    for (let i = 0; i < 5; i++) advance(delay)
  }
  assert.ok(writes.every((w) => w.op !== 'pose' || w.counts[5] === start[5]))

  for (let i = 0; i < 120 && writes.at(-1).op === 'pose'; i++) advance()
  assert.equal(writes.at(-1).op, 'end')
  assert.equal(writes.at(-1).settled, true)
  assert.deepEqual(writes.at(-2).counts, [...home.slice(0, 5), -360].map(profile.count))
})

test('an unconfirmed J5 waypoint times out even with fresh USB frames and input', () => {
  const { device, writes, advance, start } = returnAtWaypoint()

  for (let i = 0; i < 66; i++) advance({ lag: 64 })
  assert.equal(device.active, true)
  for (let i = 0; i < 3 && device.active; i++) advance({ lag: 64 })

  assert.equal(device.active, false)
  assert.match(device.notice, /waypoint unconfirmed/)
  assert.equal(writes.at(-1).op, 'stop')
  assert.ok(writes.every((w) => w.op !== 'pose' || w.counts[5] === start[5]))
})

test('a second reset cannot skip the checkpoint and steering cancels the queued leg', () => {
  const { device, writes, advance, start } = returnAtWaypoint()
  advance({ lag: 600, pending: true, action: 'reset' })
  for (let i = 0; i < 10; i++) advance({ lag: 600, pending: true })
  assert.ok(device.planner.route?.checkpoint)
  advance({ lag: 600, pending: true, keys: ['PanRight'] })
  assert.equal(device.planner.route, null)
  assert.equal(writes.at(-1).op, 'end')
  assert.ok(writes.every((w) => w.op !== 'pose' || w.counts[5] === start[5]))
})

test('holding at the waypoint cancels the remaining return even after J5 settles', () => {
  const { device, writes, advance } = returnAtWaypoint()
  advance({ lag: 64 })
  advance({ lag: 64, action: 'hold' })
  assert.equal(writes.at(-1).op, 'end')
  assert.equal(writes.at(-1).settled, false)
  const count = writes.length

  for (let i = 0; i < 10; i++) advance()
  assert.equal(device.active, true)
  assert.equal(device.settling, null)
  assert.equal(device.planner.moving, false)
  assert.equal(writes.length, count)
})

test('a foreign owner, a thermal event or stale readings preclude motion', () => {
  for (const blocked of [{ owned: true, enabled: false }, { thermal: [{ joint: 4 }] }, { age: 410 }, { alarm: 'fault' }]) {
    const { input, writes } = station(frame(blocked), true)
    input(20, { action: 'acquire' })
    input(40, { keys: ['KeyW'] })
    assert.equal(writes.length, 0)
  }

  const { device, input, writes } = station()
  input(20, { action: 'acquire' })
  device.observe(frame({ owned: true, enabled: true, frame: 2 }), 40)
  input(60, { action: 'turn', turn: 720 })
  device.step(0.02, 450)
  assert.equal(device.active, false)
  assert.equal(device.online, false)
  assert.equal(writes.at(-1).op, 'stop')
})

test('release requires local permission, stationary motors and explicit action', () => {
  const locked = station()
  locked.input(20, { action: 'release' })
  assert.equal(locked.writes.length, 0)
  const moving = station(frame({ active: 'pose' }), true)
  moving.input(20, { action: 'release' })
  assert.equal(moving.writes.length, 0)
  const free = station(frame(), true)
  free.input(20, { action: 'release' })
  assert.deepEqual(free.writes, [{ op: 'release', supported: true, frame: 1, ids: [1, 2, 3, 4, 5, 6] }])
})

test('with fresh servo feedback, arming expires at 500 ms and active control expires at 1500 ms', () => {
  for (const active of [false, true]) {
    const { session, device, writes, input } = station()
    input(20, { action: 'acquire' })
    device.observe(frame({ frame: 2, owned: true, enabled: active, engaging: !active }), 320)
    session.advance(519, 0.02)
    const before = session.report(519)
    assert.equal(before.active, active)
    assert.equal(before.arming, !active)
    assert.equal(before.signalExpired, false)

    session.advance(520, 0.02)
    if (active) {
      assert.equal(session.report(520).inputHeld, true)
      for (const [index, now] of [620, 920, 1220, 1519].entries()) {
        device.observe(frame({ frame: 3 + index, owned: true, enabled: true }), now)
        session.advance(now, 0.02)
        assert.equal(device.active, true)
      }
      session.advance(1520, 0.02)
    }

    const after = session.report(active ? 1520 : 520)
    assert.equal(after.signalExpired, true)
    assert.equal(after.arming, false)
    assert.equal(after.active, false)
    assert.equal(after.engaged, 6)
    assert.deepEqual(
      writes.map((row) => row.op),
      ['enable', 'stop']
    )
  }
})

test('an input gap ends the USB gesture once and fresh steering starts a new press from measured positions', () => {
  const { session, device, writes, input } = station()
  input(20, { action: 'acquire' })
  device.observe(frame({ frame: 2, owned: true, enabled: true }), 40)
  input(50, { keys: ['KeyW'] })
  input(80, { keys: ['KeyW'] })
  const press = writes.at(-1).press
  assert.ok(press)

  device.observe(frame({ frame: 3, owned: true, enabled: true, active: 'pose' }), 350)
  session.advance(579, 0.02)
  assert.equal(device.gesture, press)
  session.advance(580, 0.02)
  assert.deepEqual(writes.at(-1), { op: 'end', press, settled: false, frame: 3 })
  const count = writes.length

  const settled = frame({ frame: 4, owned: true, enabled: true })
  settled.rows[0].pos += 2
  device.observe(settled, 640)
  session.advance(700, 0.02)
  input(750, {})
  assert.equal(session.report(750).inputHeld, false)
  assert.equal(device.active, true)
  assert.equal(device.engaged, 6)
  assert.equal(device.planner.moving, false)
  assert.equal(writes.length, count)

  input(800, { keys: ['KeyW'] })
  input(830, { keys: ['KeyW'] })
  const start = writes[count]
  assert.equal(start.op, 'pose')
  assert.equal(start.start, true)
  assert.notEqual(start.press, press)
  assert.deepEqual(
    start.counts,
    settled.rows.map((row) => row.pos)
  )
})

test('the 400 ms feedback deadline still stops the USB station during input recovery', () => {
  const { session, device, writes, input } = station()
  input(20, { action: 'acquire' })
  device.observe(frame({ frame: 2, owned: true, enabled: true, age: 0 }), 320)
  session.advance(520, 0.02)
  assert.equal(session.report(520).inputHeld, true)

  session.advance(720, 0.02)
  assert.equal(device.active, false)
  assert.equal(device.online, false)
  assert.equal(writes.at(-1).op, 'stop')
  assert.equal(session.report(720).status, 'Stale feedback')
})

test('a denied acquire or local station stop keeps its own reason across an input gap', () => {
  for (const denied of [true, false]) {
    const { session, device, writes, input } = station(frame({ active: denied }))
    input(20, { action: 'acquire' })
    if (!denied) {
      device.observe(frame({ frame: 2, owned: true, enabled: true }), 40)
      device.observe(frame({ frame: 3, enabled: false }), 50)
    }

    const reason = session.report(60).status
    assert.match(reason, denied ? /Check pose/ : /Station stopped/)
    device.observe(frame({ frame: 4 }), 370)
    session.advance(600, 0.02)
    assert.equal(session.report(600).status, reason)
    input(630, { action: 'stop' })
    assert.equal(session.report(640).status, reason)
    assert.equal(session.report(640).signalExpired, false)
    assert.deepEqual(
      writes.map((row) => row.op),
      denied ? [] : ['enable', 'stop']
    )
  }
})
