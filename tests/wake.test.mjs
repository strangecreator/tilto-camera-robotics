import test from 'node:test'
import assert from 'node:assert/strict'

import { cameraFlow } from '../site/meetings/wake.js'

test('A sleeping camera keeps encoding about one frame per second even after the tab becomes visible', () => {
  const before = { at: 1000, rendered: 80, encoded: 82 }
  for (const rendered of [80, 81, 82]) {
    assert.equal(cameraFlow(before, { at: 3500, rendered, encoded: 85 }), 'stalled')
  }
})

test('Healthy capture or encoding protects a throttled preview and a slow network', () => {
  const before = { at: 1000, rendered: 80, encoded: 84, captured: 90 }
  assert.equal(cameraFlow(before, { at: 3500, rendered: 80, encoded: 160 }), 'moving')
  assert.equal(cameraFlow(before, { at: 3500, rendered: 80, encoded: 85, captured: 145 }), 'moving')
  assert.equal(cameraFlow(before, { at: 3500, rendered: 145, encoded: 85 }), 'moving')
})

test('Missing callbacks and reset counters differ from measured zero frames', () => {
  const before = { at: 1000, encoded: 84 }
  assert.equal(cameraFlow(before, { at: 3500, encoded: 84 }), 'stalled')
  assert.equal(cameraFlow(before, { at: 3500, encoded: 140 }), 'moving')
  assert.equal(cameraFlow(before, { at: 3500, encoded: 0 }), 'unknown')
  assert.equal(cameraFlow(before, { at: 3500 }), 'unknown')
  assert.equal(cameraFlow(before, { at: 1000, encoded: 84 }), 'unknown')
})
