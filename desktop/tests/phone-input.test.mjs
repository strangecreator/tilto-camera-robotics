import test from 'node:test'
import assert from 'node:assert/strict'

import { phoneInput } from '../renderer/phone-input.js'

test('Standard mounting passes the original controls through', () => {
  const keys = ['KeyA', 'KeyW', 'ArrowRight', 'TiltUp', 'PanLeft']
  assert.deepEqual(phoneInput(new Set(keys), 13, -7, false), { keys, dx: 13, dy: -7 })
})

test('Turning the phone around reverses travel, slide, roll and tilt in both directions', () => {
  const keys = new Set(['KeyA', 'KeyW', 'ArrowRight', 'TiltUp', 'PanLeft'])
  const flipped = phoneInput(keys, 13, -7, true)
  assert.deepEqual(flipped, { keys: ['KeyD', 'KeyS', 'ArrowLeft', 'TiltDown', 'PanLeft'], dx: 13, dy: 7 })
  assert.deepEqual(phoneInput(new Set(flipped.keys), flipped.dx, flipped.dy, true), { keys: [...keys], dx: 13, dy: -7 })
  assert.deepEqual([...keys], ['KeyA', 'KeyW', 'ArrowRight', 'TiltUp', 'PanLeft'])
})

test('Both Shift keys preserve lift during a diagonal slide with the phone flipped', () => {
  for (const shift of ['ShiftLeft', 'ShiftRight']) {
    for (const lift of ['KeyW', 'KeyS']) {
      const input = phoneInput(new Set([lift, shift, 'KeyD', 'PanRight']), 0, 0, true)
      assert.deepEqual(input, { keys: [lift, shift, 'KeyA', 'PanRight'], dx: 0, dy: 0 })
    }
  }
})
