import test from 'node:test'
import assert from 'node:assert/strict'

import { pairing } from '../controller/src/pairing.mjs'
import { boardCode, invite, meetingCode, parseInvite, parseControlCode } from '../shared/meeting.js'

const room = {
  id: 'testing-room',
  origin: 'https://camera.example:8443',
  viewToken: 'v'.repeat(43),
  operatorToken: 'o'.repeat(43),
  publishToken: 'p'.repeat(43),
  deviceToken: 'd'.repeat(43)
}

function makeCode(origin) {
  return ['tilto1', Buffer.from(origin).toString('base64url'), room.id, room.deviceToken].join('.')
}

test('board codes carry the origin and device credential across servers', () => {
  assert.equal(boardCode(room), makeCode(room.origin))

  for (const origin of [
    room.origin,
    'https://例.example/',
    'http://localhost:9000',
    'http://127.0.0.1',
    'http://[::1]:8080'
  ]) {
    const server = new URL(origin)
    const code = boardCode(room, origin)
    const link = server.origin + '/meetings/' + room.id + '#device=' + room.deviceToken
    const protocol = server.protocol === 'https:' ? 'wss:' : 'ws:'

    assert.equal(code, makeCode(server.origin))
    assert.deepEqual(pairing(' ' + code + '\n'), pairing(link))
    assert.deepEqual(pairing(code), {
      address: protocol + '//' + server.host + '/control/v1/' + room.id + '/device',
      token: room.deviceToken
    })
  }
})

test('board codes stay separate from viewing and operating credentials', () => {
  const code = boardCode(room)
  for (const credential of [room.viewToken, room.operatorToken, room.publishToken]) {
    assert.equal(code.includes(credential), false)
  }
  assert.throws(() => parseInvite(code, room.origin))
  assert.throws(() => parseControlCode(code, room))
  assert.throws(() => boardCode({ ...room, deviceToken: undefined }))
  assert.throws(() => boardCode({ ...room, id: 'too-short' }))

  const grant = makeCode(room.origin).replace('tilto1', 'tilto-control1').replace(room.deviceToken, room.operatorToken)
  assert.equal(parseControlCode(grant, room), room.operatorToken)

  for (const input of [meetingCode(room), invite(room, room.origin), grant, room.publishToken]) {
    assert.throws(() => pairing(input))
  }
})

test('board code parser rejects malformed credentials, noncanonical origins and insecure remote servers', () => {
  for (const origin of [
    'http://camera.example',
    'https://user@camera.example',
    'https://camera.example/path',
    'https://camera.example?q=1',
    'https://camera.example#fragment',
    'file:///'
  ]) {
    assert.throws(() => boardCode(room, origin))
    assert.throws(() => pairing(makeCode(origin)))
  }
  const code = boardCode(room)
  for (const input of [
    makeCode(room.origin + '/'),
    makeCode('HTTPS://camera.example'),
    makeCode('invalid'),
    code.replace('tilto1', 'tilto2'),
    code.replace(room.id, 'short'),
    code.replace('.' + room.id, '=.' + room.id),
    code.slice(0, -1),
    code + '.extra'
  ]) {
    assert.throws(() => pairing(input))
  }
})
