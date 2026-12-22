import test from 'node:test'
import assert from 'node:assert/strict'

import { armPose, home } from '../renderer/arm-pose.js'
import { phoneInput, cameraReadings } from '../renderer/phone-input.js'

test('Standard mounting passes the original controls through', () => {
  const keys = ['KeyA', 'KeyW', 'ArrowRight', 'TiltUp', 'PanLeft']
  assert.deepEqual(phoneInput(new Set(keys), 13, -7, false), { keys, dx: 13, dy: -7 })
})

test('Turning the phone around reverses travel, slide, roll, tilt buttons and vertical drag', () => {
  const keys = new Set(['KeyA', 'KeyW', 'ArrowRight', 'TiltUp', 'PanLeft'])
  const flipped = phoneInput(keys, 13, -7, true)
  assert.deepEqual(flipped, { keys: ['KeyD', 'KeyS', 'ArrowLeft', 'TiltDown', 'PanLeft'], dx: 13, dy: 7 })
  assert.deepEqual(phoneInput(new Set(flipped.keys), flipped.dx, flipped.dy, true), { keys: [...keys], dx: 13, dy: -7 })
  assert.deepEqual([...keys], ['KeyA', 'KeyW', 'ArrowRight', 'TiltUp', 'PanLeft'])
})

test('Look up issues the same tilt direction as the up button on either mount', () => {
  for (const flipped of [false, true]) {
    for (const [dy, button] of [[-7, 'TiltUp'], [7, 'TiltDown']]) {
      const input = phoneInput(new Set([button]), 13, dy, flipped)
      assert.equal(input.dy, input.keys[0] === 'TiltUp' ? -7 : 7)
      assert.equal(input.dx, 13)
    }
  }
})

test('Flipped phone shows the observed upward view at high positive J5 without turning the wrist again', () => {
  // Measured pose C. The same six motor readings feed both camera orientations.
  const joints = Object.freeze([-45.966796875, -94.826283724, 33.957139832, 83.76733431, 84.375, -319.130859375])
  const normal = armPose(joints)
  const flipped = armPose(joints, true)
  const elevation = pose => Math.asin(pose.forward[2]) * 180 / Math.PI

  assert.equal(elevation(flipped).toFixed(1), '63.8')
  assert.equal(elevation(normal).toFixed(1), '-63.8')
  assert.deepEqual(flipped.mats, normal.mats)
  assert.deepEqual(flipped.phone, normal.phone)
  assert.equal(flipped.gap, normal.gap)
})

test('Camera instruments follow the lens while joint telemetry stays in the Board frame', () => {
  const origin = armPose(home)
  const flippedOrigin = armPose(home, true)
  const degrees = 180 / Math.PI
  const elevation = pose => Math.asin(pose.forward[2]) * degrees
  const bank = pose => Math.atan2(pose.right[2], pose.up[2]) * degrees

  assert.equal(cameraReadings(null, true), null)

  for (const joints of [home, [30, -12, -50, 37, 22, -46], [-30, 17, 2, 15, -18, 1280]]) {
    const pose = armPose(joints)
    const state = Object.freeze({ joints, pan: 22, tilt: elevation(pose) - elevation(origin), roll: bank(pose) - bank(origin) })
    assert.equal(cameraReadings(state, false), state)

    const flipped = armPose(joints, true)
    const readings = cameraReadings(state, true)
    assert.ok(Math.abs(readings.tilt - (elevation(flipped) - elevation(flippedOrigin))) < 1e-6)
    assert.ok(Math.abs(readings.roll - (bank(flipped) - bank(flippedOrigin))) < 1e-6)
    assert.equal(readings.joints, joints)
    assert.equal(readings.pan, state.pan)
  }
})

test('Both Shift keys preserve lift during a diagonal slide with the phone flipped', () => {
  for (const shift of ['ShiftLeft', 'ShiftRight']) {
    for (const lift of ['KeyW', 'KeyS']) {
      const input = phoneInput(new Set([lift, shift, 'KeyD', 'PanRight']), 0, 0, true)
      assert.deepEqual(input, { keys: [lift, shift, 'KeyA', 'PanRight'], dx: 0, dy: 0 })
    }
  }
})
