import test from 'node:test'
import assert from 'node:assert/strict'

import { estimate, Stabilizer } from '../desktop/renderer/stabilizer.js'
import { migrateServer } from '../desktop/renderer/server-settings.js'
import { invite, meetingCode, parseInvite, parseControlCode, serverAddress } from '../shared/meeting.js'

const origin = 'https://camera.example'
const room = { origin, id: 'testing-room', viewToken: 'v'.repeat(43) }
const operatorToken = 'o'.repeat(43)
const server = Buffer.from(origin).toString('base64url')
const control = ['tilto-control1', server, room.id, operatorToken].join('.')

test('a meeting link and code only grant video access, including legacy invitations', () => {
  const legacy = { ...room, operatorToken }
  const full = invite(legacy, origin)
  const code = meetingCode(legacy)

  assert.equal(full, origin + '/meetings/' + room.id + '#view=' + room.viewToken)
  assert.equal(code, room.id + '.' + room.viewToken)
  assert.deepEqual(parseInvite(full), room)
  assert.deepEqual(parseInvite(code, origin), room)
  assert.deepEqual(parseInvite(full + '&operator=' + operatorToken), room)
  assert.deepEqual(parseInvite(code + '.' + operatorToken, origin), room)
  assert.throws(() => parseInvite(room.id, origin))
  assert.throws(() => parseInvite(code))
  assert.throws(() => parseInvite(control, origin))
})

test('the board grant is specific to one server and one meeting', () => {
  assert.equal(parseControlCode('  ' + control + '\n', room), operatorToken)
  assert.throws(() => parseControlCode(control, { ...room, origin: origin + ':8443' }), /different meeting server/)
  assert.throws(() => parseControlCode(control, { ...room, id: 'another-room' }), /different meeting/)

  for (const invalid of [
    control.replace(server, server + '='),
    control.replace('tilto-control1', 'tilto1'),
    control.slice(0, -1),
    control + '.other',
    operatorToken,
    meetingCode(room),
    invite(room, origin)
  ]) {
    assert.throws(() => parseControlCode(invalid, room), /control code from the board app/)
  }
})

test('a signed host migration accepts prior grants only for the same meeting at the new origin', () => {
  const deployment = { server: 'https://new.example', previousServer: origin }
  const joined = { ...room, origin: deployment.server }
  assert.equal(parseControlCode(control, joined, deployment), operatorToken)
  assert.equal(joined.origin, deployment.server)
  assert.throws(() => parseControlCode(control, joined), /different meeting server/)
  assert.throws(() => parseControlCode(control, { ...joined, id: 'another-room' }, deployment), /different meeting\./)
  for (const other of [deployment.server + ':8443', deployment.server + '.example', 'https://custom.example']) {
    assert.throws(() => parseControlCode(control, { ...joined, origin: other }, deployment), /different meeting server/)
  }
})

test('a host migration carries the default feed forward and preserves custom preferences', () => {
  const deployment = { server: 'https://new.example', previousServer: origin }
  const saved = { server: origin, feed: '', flippedPhone: true }
  const custom = 'https://custom.example'
  const migrated = { ...saved, server: deployment.server, deploymentServer: deployment.server }
  assert.deepEqual(migrateServer(saved, deployment), migrated)
  assert.deepEqual(migrateServer({ ...saved, feed: origin + '/updates/' }, deployment), migrated)
  assert.deepEqual(migrateServer({ ...saved, feed: custom + '/v1/' }, deployment), { ...migrated, feed: custom + '/v1/' })
  for (const server of ['', custom, origin + ':8443', deployment.server]) {
    const user = { ...saved, server }
    assert.equal(migrateServer(user, deployment), user)
  }
  assert.equal(migrateServer(null, deployment), null)
  assert.equal(migrateServer(saved, {}), saved)
  const reverted = { ...migrated, server: origin }
  assert.equal(migrateServer(reverted, deployment), reverted)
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
