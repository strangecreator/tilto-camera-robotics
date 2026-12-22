// Offline comparison. Run with node tools/horizon-check.mjs from controller/.
import assert from 'node:assert/strict'

import { Quaternion, Vector3 } from 'three'

import { home } from '../src/solver.mjs'
import { Simulation } from '../src/session.mjs'
import rig from '../src/geometry.json' with { type: 'json' }

const starts = [
  home,
  [0, -5, -45, 50, 12, 0],
  [0, -5, -45, 50, -15, 0],
  [30, -15, -40, 48, -10, -20],
  [-40, -20, -42, 54, 10, 75],
  [0, -40, -10, 60, 10, -55]
]
const directions = [
  ['KeyA', 'KeyD'],
  ['KeyS', 'KeyW'],
  ['ShiftLeft KeyS', 'ShiftLeft KeyW'],
  ['PanLeft', 'PanRight'],
  ['TiltDown', 'TiltUp']
]
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length
const round = (x) => Number(x.toFixed(2))
const diff = (end, start) => ((end - start + 540) % 360) - 180

// Project displacement onto the actual camera axes at key-down, even for an oblique starting pose.
function axes(q) {
  const rotation = new Quaternion()
  q.forEach((angle, i) => {
    const axis = new Vector3(...rig.hs[i][1]).normalize()
    rotation.multiply(new Quaternion().setFromAxisAngle(axis, (angle * Math.PI) / 180))
  })

  const column = (i) =>
    new Vector3()
      .fromArray(rig.lens, i * 4)
      .normalize()
      .applyQuaternion(rotation)
  return [column(0).negate(), column(2), column(1)]
}
const basis = axes(home)

function translation(q, start, end) {
  const offset = new Vector3()
  basis.forEach((v, i) => offset.addScaledVector(v, end[i] - start[i]))
  return axes(q).map((v) => offset.dot(v))
}

function progress(q, start, end) {
  return [...translation(q, start.delta, end.delta), diff(end.pan, start.pan), end.tilt - start.tilt]
}

function compare(levelHorizon) {
  const { planner } = new Simulation()
  const { model } = planner
  const pose = () => model.readouts(planner.q)
  const start = (q) => {
    assert.ok(!model.check(q), 'Invalid starting pose ' + q)
    planner.hold(q)
    return pose()
  }

  // Receiver sends input every 50 ms. Board advances at 60 Hz. Include the glide after key-up.
  function run(packets, keys = '', options = {}) {
    for (let i = 0; i < packets; i++) {
      planner.receive({ keys: keys ? keys.split(' ') : [], levelHorizon, speed: 1, dx: 0, dy: 0, ...options })

      for (let frame = 0; frame < 3; frame++) {
        const prev = planner.q.slice()
        planner.step(1 / 60)
        const next = planner.q
        assert.ok(
          next.every((v, j) => Math.abs(v - prev[j]) <= 90 / 60 + 1e-6),
          'Joint speed exceeded'
        )
        assert.ok(!model.sweep(prev, next), 'Blocked sweep ' + next)
      }
    }

    return pose()
  }

  function release(options) {
    const final = run(10, '', options)
    assert.deepEqual(run(3, '', options), final, 'Pose changed after settling')
    return final
  }

  const bank = []
  const distance = []
  const aim = []
  const failed = []
  for (const [index, q] of starts.entries()) {
    for (const [axis, pair] of directions.entries()) {
      for (const [i, key] of pair.entries()) {
        const before = start(q)
        run(12, key)
        const after = release()
        const gain = progress(q, before, after)[axis] * (i ? 1 : -1)
        if (gain < 1) failed.push([index, key, round(gain)])
        if (index) bank.push(Math.abs(after.roll))
        if (axis < 3) distance.push(gain)
        else aim.push(gain)
      }
    }
  }

  // Hold for four seconds (enough to hit several stops), then reverse for 600 ms.
  const held = {}
  for (const [axis, pair] of directions.entries()) {
    for (const [i, key] of pair.entries()) {
      const before = start(home)
      run(80, key)
      const edge = release()
      held[key] = round(progress(home, before, edge)[axis])
      const q = planner.q.slice()
      run(12, pair[1 - i])
      const reverse = progress(q, edge, release())[axis] * (i ? -1 : 1)
      assert.ok(reverse > 1, 'Unable to reverse ' + key)
    }
  }

  start(home)
  let turn = 0
  for (let i = 0; i < 10; i++) {
    const before = pose()
    turn += diff(run(20, 'PanRight').pan, before.pan)
  }
  assert.ok(turn > 360, 'Sustained pan stopped short of one revolution')

  const gridStarts = { reset: home }
  const manual = []
  for (const [i, key] of ['ArrowLeft', 'ArrowRight'].entries()) {
    start(home)
    if (levelHorizon) {
      run(8, key)
      release()
      assert.deepEqual(planner.q, home, 'Roll input accepted while leveling')
    }

    run(8, key, { levelHorizon: false })
    const banked = release({ levelHorizon: false })
    assert.ok(banked.roll * (i ? -1 : 1) > 10, 'Manual roll blocked')
    gridStarts[key] = planner.q.slice()
    run(20, 'PanRight')
    const end = release()
    manual.push({ deliberate: round(banked.roll), afterPan: round(end.roll), pan: round(diff(end.pan, banked.pan)) })
  }

  // Deterministic operator proxy. Tap along the largest camera-relative error, then check the new readout.
  function approach(target) {
    const miss = () => Math.hypot(...pose().delta.map((v, i) => v - target[i]))
    let attempts = 0

    while (miss() > 10 && attempts < 6) {
      const vector = translation(planner.q, pose().delta, target)
      const axis = vector.map(Math.abs).indexOf(Math.max(...vector.map(Math.abs)))
      const packets = Math.round(Math.abs(vector[axis]) / [4, 4.1, 3.5][axis])

      run(Math.min(16, Math.max(1, packets)), directions[axis][Number(vector[axis] > 0)])
      release()
      attempts++
    }

    return { attempts, error: miss() }
  }

  const grid = new Map()
  const taps = []
  const retries = []
  let stillOutside = 0
  for (const [name, q] of Object.entries(gridStarts)) {
    for (const x of [-40, 0, 40]) {
      for (const y of [-32.8, 0, 32.8]) {
        for (const z of [-42, 0, 14]) {
          if (!x && !y && !z) continue
          start(q)
          const target = [x, y, z]
          const label = [name, ...target].join(',')
          const { error, attempts } = approach(target)
          grid.set(label, error)
          taps.push(attempts)

          // A separate recovery test lets the operator change framing. Continue from the miss without Reset.
          if (error > 10) {
            run(4, 'TiltUp')
            release()
            const retry = approach(target)
            if (retry.error > 10) stillOutside++
            retries.push({
              target: label,
              firstMm: round(error),
              afterTiltMm: round(retry.error),
              extraTaps: retry.attempts
            })
          }
        }
      }
    }
  }

  // A continuous diagonal drive, a mouse drag, then a reversal under captured Look.
  start(starts[1])
  run(10, 'KeyW KeyD')
  const drive = run(12, 'KeyD', { dx: -5, dy: 4 })
  const drag = run(10, '', { dx: -5, dy: 4 })
  const look = run(12, '', { dx: -9, dy: 6, look: true })
  const end = release()
  assert.ok(drag.pan > drive.pan && drag.tilt > drive.tilt, 'Drag failed to steer')
  assert.ok(look.pan < drag.pan && look.tilt < drag.tilt, 'Look failed to reverse')

  return {
    levelHorizon,
    runs: distance.length + aim.length,
    failed,
    meanProgressMm: round(mean(distance)),
    meanAimDeg: round(mean(aim)),
    meanFinalBankDeg: round(mean(bank)),
    held,
    panIn10s: round(turn),
    gridHitsWithin10mm: [...grid.values()].filter((e) => e <= 10).length,
    gridHitsAfterTiltRecovery: grid.size - stillOutside,
    gridSize: grid.size,
    meanTaps: round(mean(taps)),
    retries,
    manual,
    dragAndLook: [drive, drag, look, end].map(({ pan, tilt, roll }) => [pan, tilt, roll].map(round)),
    grid
  }
}

const { grid: original, ...off } = compare(false)
const { grid: leveled, ...on } = compare(true)
const lostTargets = [...original.keys()].filter((target) => original.get(target) <= 10 && leveled.get(target) > 10)
console.log(JSON.stringify({ off, on, lostTargets }, null, 2))
assert.deepEqual(on.failed, [], 'Every steering command should respond in the requested direction')
assert.deepEqual(lostTargets, [], 'Preserve targets reachable by direct steering')
assert.ok(on.meanFinalBankDeg < off.meanFinalBankDeg / 2, 'Reduce mean roll by at least half on banked starts')
assert.equal(on.gridHitsAfterTiltRecovery, on.gridSize, 'Reach all sampled positions with a framing adjustment')
