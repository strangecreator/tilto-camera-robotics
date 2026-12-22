import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'

import { armGeometry } from '../tools/arm-geometry.mjs'
import { armPose, home, gapWarning } from '../renderer/arm-pose.js'
import geometry from '../renderer/arm-geometry.json' with { type: 'json' }
import model from '../renderer/model/arm.json' with { type: 'json' }
import rig from '../../controller/src/geometry.json' with { type: 'json' }

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`)
}

function vector(actual, expected) {
  assert.equal(actual.length, expected.length)
  expected.forEach((v, i) => near(actual[i], v))
}

test('The full mesh contains every Board part in its measured joint frame', () => {
  const mesh = gunzipSync(Buffer.from(model.data, 'base64'))
  const identity = ({ a, g, tag }) => [a, g, tag]
  assert.deepEqual(model.parts.map(identity), rig.objects.map(identity))
  let offset = 0

  for (const [part, { n, count }] of model.parts.entries()) {
    const { lo, hi } = rig.objects[part]
    const positions = new Int16Array(mesh.buffer, mesh.byteOffset + offset, 6 * n)
    assert(count > 0 && count % 3 === 0)
    for (let axis = 0; axis < 3; axis++) {
      let min = Infinity
      let max = -Infinity
      for (let k = axis; k < positions.length; k += 6) {
        min = Math.min(min, positions[k])
        max = Math.max(max, positions[k])
      }
      assert(Math.abs(min / 50 - lo[axis]) <= 0.01)
      assert(Math.abs(max / 50 - hi[axis]) <= 0.01)
    }
    offset += 12 * n + 2 * count
  }
  assert.equal(offset, mesh.length)
})

test('Receiver geometry matches the calibrated Board. Regenerate with node desktop/tools/arm-geometry.mjs', () => {
  assert.deepEqual(geometry, JSON.parse(JSON.stringify(armGeometry())))
  assert.equal(gapWarning, rig.reserve + 10)

  const pose = armPose([0, 0, 0, 0, 0, 0])
  assert.deepEqual(pose.pivots, rig.hs.map(([origin]) => origin))
  vector(pose.lens, rig.lens.slice(12, 15))
  assert.ok(pose.bridge[1] > pose.pivots[5][1])
  assert.ok(pose.phone[1] > pose.bridge[1] && pose.phone[2] > pose.bridge[2])
  assert.ok(pose.forward[1] < -0.99)
})

test('Forward kinematics agree with the Board at reset and in a combined six-axis pose', () => {
  // Reference values from the Variant E solver, captured without a controller runtime dependency.
  const start = armPose()
  assert.deepEqual(home, [0, -21, -39, 60, 0, 0])
  vector(start.lens, [-74.925239077, -161.479772281, 444.40933393])
  near(start.gap, 104.071214637)

  const pose = armPose([30, -12, -50, 37, 22, -46])
  vector(pose.lens, [37.067506426, -80.485415336, 464.914356656])
  vector(pose.forward, [-0.3200066315, -0.7856552653, 0.5294729076])
  vector(pose.up, [0.1279535051, 0.5179006204, 0.8458172663])
  vector(pose.right, [-0.9387351352, 0.3384150508, -0.0652042889])
})

test('Flipping the phone rotates its lens around local up while the clamp and Board readings stay fixed', () => {
  for (const q of [home, [30, -12, -50, 37, 22, -46], [-30, 17, 2, 15, -18, 1280]]) {
    const normal = armPose(q)
    const flipped = armPose(q, true)
    for (const key of ['mats', 'pivots', 'axes', 'bridge', 'phone', 'up', 'height', 'gap']) {
      assert.deepEqual(flipped[key], normal[key])
    }

    assert.equal(normal.phoneMatrix, normal.mats[6])
    assert.notDeepEqual(flipped.phoneMatrix, normal.phoneMatrix)

    // A half turn reverses the perpendicular component and preserves the component along up.
    function halfTurn(v) {
      const alongUp = v.reduce((sum, n, i) => sum + n * normal.up[i], 0)
      return v.map((n, i) => 2 * alongUp * normal.up[i] - n)
    }

    vector(flipped.right, halfTurn(normal.right))
    vector(flipped.forward, halfTurn(normal.forward))
    const offset = halfTurn(normal.lens.map((n, i) => n - normal.phone[i]))
    vector(flipped.lens, normal.phone.map((n, i) => n + offset[i]))
  }
})

test('J6 turns only the phone assembly and retains periodic geometry over multiple revolutions', () => {
  const joints = [-30, 17, 2, 15, -18]
  const pose = armPose([...joints, 1280])
  const same = armPose([...joints, -160])
  const centered = armPose([...joints, 0])

  assert.deepEqual(pose.pivots, centered.pivots)
  assert.deepEqual(pose.axes, centered.axes)
  assert.deepEqual(pose.mats.slice(0, 6), centered.mats.slice(0, 6))
  assert.notDeepEqual(pose.lens, centered.lens)

  vector(pose.lens, [-158.146609685, -310.410389077, 218.15974992])
  for (const key of ['phone', 'lens', 'bridge', 'forward']) vector(pose[key], same[key])
})

test('Compact bounds match all moving part corners, including below the table', () => {
  const samples = [[15, 63, -7, -45, 10, 90], home]
  for (let n = 1; n <= 120; n++) samples.push([7, 17, 31, 41, 47, 53].map(rate => 90 * Math.sin(rate * n)))
  assert.ok(armPose(samples[0]).gap < 0)

  for (const q of samples) {
    const { gap, mats } = armPose(q)
    let lowest = Infinity
    for (const { a, lo, hi } of rig.objects) {
      if (a < 2) continue
      const m = mats[a]
      for (const x of [lo[0], hi[0]])
        for (const y of [lo[1], hi[1]])
          for (const z of [lo[2], hi[2]]) lowest = Math.min(lowest, m[2] * x + m[6] * y + m[10] * z + m[14])
    }
    near(gap, lowest)
  }
})

test('Invalid joint samples are rejected', () => {
  for (const q of [null, [], Array(6), [1, 2, 3, 4, NaN, 6], [1, 2, 3, 4, 5, Infinity]]) {
    assert.throws(() => armPose(q), RangeError)
  }
})
