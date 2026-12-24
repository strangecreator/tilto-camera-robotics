import test from 'node:test'
import assert from 'node:assert/strict'

import { createMotion } from '../site/demo/motion.js'
import { Simulation } from '../controller/src/session.mjs'
import { home, armPose } from '../desktop/renderer/arm-pose.js'

// Joint angles used for the product renders, in degrees from the L pose.
const reach = [0, 75.65, -74, -1.646, -0.86424, 0]
const overhead = [0, 0, 4, 85.50403, 0, -0.45925]

test('Reach extends the arm horizontally and Overhead points the lens straight down', () => {
  const { model } = new Simulation().planner

  for (const pose of [reach, overhead]) {
    assert.equal(model.check(pose), '')
    assert.ok(!model.sweep(home, pose))
  }

  const { pivots, lens } = armPose(reach)
  const [x, y] = pivots[5]
  assert.ok(Math.hypot(x, y) > 374)
  assert.equal(Math.round(Math.hypot(lens[0], lens[1]) / 10), 37)
  assert.equal(Math.round(armPose(home).height / 10), 44)
  assert.ok(Math.abs(model.readouts(reach).tilt) < 0.01)
  assert.ok(armPose(overhead).forward[2] < -0.999999)
})

test('Lift from Start places the lens about 15–47 cm above the table', () => {
  for (const up of [-1, 1]) {
    const motion = createMotion()

    for (let frame = 0; frame < 360; frame++) motion.step({ up }, 1 / 60)

    assert.equal(Math.round(motion.pose().height / 10), up < 0 ? 15 : 47)
  }
})
