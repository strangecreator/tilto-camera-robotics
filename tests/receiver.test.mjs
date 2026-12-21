import test from 'node:test'
import assert from 'node:assert/strict'

import { invite, meetingCode, parseInvite, serverAddress } from '../shared/meeting.js'
import { estimate, Stabilizer } from '../desktop/renderer/stabilizer.js'

const origin = 'https://camera.example'
const room = { origin, id: 'testing-room', viewToken: 'v'.repeat(43), operatorToken: 'o'.repeat(43) }

test('a private link and code grant equal access, with all credentials in the fragment', () => {
  const full = invite(room, origin)
  assert.deepEqual(parseInvite(full), room)
  assert.deepEqual(parseInvite(meetingCode(room), origin), room)
  assert.equal(full.split('#')[0], origin + '/meetings/' + room.id)
  assert.equal(parseInvite(invite(room, origin, false)).operatorToken, null)
  assert.throws(() => parseInvite(room.id, origin))
  assert.throws(() => parseInvite(meetingCode(room)))
})

test('links and server settings reject insecure remote origins and embedded credentials', () => {
  for (const address of [
    'http://camera.example',
    'https://user@camera.example',
    'file:///meetings/',
    'https://camera.example/?key=s'
  ]) {
    assert.throws(() => serverAddress(address))
    assert.throws(() => parseInvite(invite(room, address)))
  }
  assert.equal(serverAddress('http://localhost:9000/'), 'http://localhost:9000')
})

const w = 192,
  h = 108
const settings = { margin: 7, smoothing: 180, strength: 90 }
const flat = new Uint8Array(w * h)
let seed = 42
const texture = flat.map(() => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed >>> 24
})

function frame(dx, dy) {
  return texture.map((_, i) => {
    const x = ((i % w) - dx + w) % w
    const y = (Math.floor(i / w) - dy + h) % h
    return texture[y * w + x]
  })
}

test('two-axis registration and low-detail fallback', () => {
  const [dx, dy] = estimate(texture, frame(-3, 4), w, h)
  assert.ok(Math.abs(dx + 3) < 0.1 && Math.abs(dy - 4) < 0.1)
  assert.equal(estimate(flat, flat, w, h), undefined)
})

test('default stabilization damps jitter, respects crop and resets after a gap', (t) => {
  const eis = new Stabilizer()
  const x = [0, 2, -1, 1, -2, 2, -2, 0]
  let before = 0,
    after = 0
  const frames = 120
  for (let i = 0; i < frames; i++) {
    const dx = x[i % x.length]
    const dy = x[(i * 3) % x.length]
    const [tx, ty] = eis.update(frame(dx, dy), w, h, (1000 * i) / 30, settings)
    assert.ok(Math.max(Math.abs(tx), Math.abs(ty)) <= settings.margin / 100)
    before += dx ** 2 + dy ** 2
    after += (dx + tx * w) ** 2 + (dy + ty * h) ** 2
  }
  const raw = Math.sqrt(before / frames)
  const corrected = Math.sqrt(after / frames) / (1 - (2 * settings.margin) / 100)
  t.diagnostic(
    `Synthetic RMS at analysis resolution, crop included: ${raw.toFixed(2)} px raw, ${corrected.toFixed(2)} px steady`
  )
  assert.ok(corrected < raw * 0.5)
  assert.deepEqual(eis.update(texture, w, h, 5000, settings), [0, 0])
  assert.equal(eis.locked, false)
})
