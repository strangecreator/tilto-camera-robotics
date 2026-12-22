import assert from 'node:assert/strict'
import test from 'node:test'

import { armPose, home } from '../../desktop/renderer/arm-pose.js'
import { cameraReadings, phoneInput } from '../../desktop/renderer/phone-input.js'
import { Simulation, validate } from '../src/session.mjs'
import { readProfile } from '../src/station.mjs'

// Use the original station sign table. Compare rounded motor targets to the
// independently observed positive J5 direction in the Receiver's camera frame.
const profile = readProfile(
  '<meta name="station-token" content="' +
    't'.repeat(43) +
    '">' +
    'Movement control · E 1.6 const offsets=[0,0,0,0,0,0], sign=[-1,1,1,1,-1,-1] const zeroAt=[2048,2048,2048,2048,2044,1511]'
)
const steep = [-45.966796875, -94.826283724, 33.957139832, 83.76733431, profile.angle(3004, 4), profile.angle(5142, 5)]
const project = (a, b, axis) => axis.reduce((sum, v, i) => sum + v * (b[i] - a[i]), 0)

test('Older Receivers use the original lens and a malformed mounting flag is rejected', () => {
  const packet = { type: 'input', tick: 1, seq: 1 }
  assert.equal(validate(packet).flippedPhone, false)
  assert.equal(validate({ ...packet, flippedPhone: 'false' }), null)
})

test('A half-second pan from Start keeps the mounted lens near its starting position', () => {
  for (const flippedPhone of [false, true]) {
    for (const key of ['PanLeft', 'PanRight']) {
      const { planner } = new Simulation()
      const before = armPose(home, flippedPhone)
      const packet = { type: 'input', tick: 1, seq: 1, levelHorizon: true, flippedPhone }
      for (let frame = 0; frame < 48; frame++) {
        const keys = frame < 30 ? [key] : []
        planner.receive(validate({ ...packet, keys }))
        planner.step(1 / 60)
      }

      const after = armPose(planner.q.map(profile.count).map(profile.angle), flippedPhone)
      const travel = Math.hypot(...after.lens.map((value, i) => value - before.lens[i]))
      const turn = project(before.forward, after.forward, before.right)
      assert.ok(travel < 1, `${key} shifted the lens ${travel} mm`)
      assert.ok((key === 'PanLeft' ? -turn : turn) > 0.3)
    }
  }
})

function pulse(start, flipped, keys, dx = 0, dy = 0, look = false) {
  const { planner } = new Simulation()
  planner.hold(start)
  const levelHorizon = !keys.startsWith('Arrow')
  const options = { speed: 1, levelHorizon, flippedPhone: flipped, look }
  const input = phoneInput(new Set(keys ? keys.split(' ') : []), dx, dy, flipped)
  planner.receive({ ...options, ...input })
  for (let frame = 0; frame < 20; frame++) {
    if (frame === 6) planner.receive({ ...options, keys: [], dx: 0, dy: 0 })
    planner.step(1 / 30)
  }

  const counts = planner.q.map(profile.count)
  const joints = counts.map(profile.angle)
  assert.equal(joints[4], ((counts[4] - 2044) * 360) / 4096)
  assert.equal(planner.model.check(joints), '')
  const before = armPose(start, flipped)
  const after = armPose(joints, flipped)
  const roll = (q) => cameraReadings(planner.model.readouts(q), flipped).roll
  return {
    slide: project(before.lens, after.lens, before.right),
    travel: project(before.lens, after.lens, before.forward),
    lift: project(before.lens, after.lens, before.up),
    pan: project(before.forward, after.forward, before.right),
    tilt: project(before.forward, after.forward, before.up),
    roll: roll(joints) - roll(start)
  }
}

for (const flipped of [false, true]) {
  for (const [name, start] of Object.entries({ home, steep, banked: [0, -21, -39, 60, 45, 20] })) {
    test(`Camera-relative controls at ${name}, flipped phone ${flipped ? 'on' : 'off'}`, () => {
      for (const [axis, negative, positive] of [
        ['travel', 'KeyS', 'KeyW'],
        ['slide', 'KeyA', 'KeyD'],
        ['lift', 'ShiftLeft KeyS', 'ShiftRight KeyW'],
        ['pan', 'PanLeft', 'PanRight'],
        ['tilt', 'TiltDown', 'TiltUp'],
        ['roll', 'ArrowRight', 'ArrowLeft']
      ]) {
        assert.ok(pulse(start, flipped, negative)[axis] < 0, negative)
        assert.ok(pulse(start, flipped, positive)[axis] > 0, positive)
      }

      for (const look of [false, true]) {
        for (const sign of [-1, 1]) {
          // Captured Look points the lens. Drag pulls the scene the other way.
          const delta = sign * (look ? 32 : -20)
          assert.ok(pulse(start, flipped, '', delta, 0, look).pan * sign > 0, 'horizontal')
          assert.ok(pulse(start, flipped, '', 0, -delta, look).tilt * sign > 0, 'vertical')
        }
      }
    })
  }
}
