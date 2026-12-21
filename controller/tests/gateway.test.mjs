import test from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

import { WebSocketServer } from 'ws'

import { bridge } from '../src/bridge.mjs'
import { Simulation } from '../src/session.mjs'

const path = fileURLToPath(new URL('../gateway.mjs', import.meta.url))
const grant = 'x'.repeat(43)
const token = 'z'.repeat(43)

test('physical mode requires local opt-in before opening a connection', async () => {
  const child = spawn(process.execPath, [path, '--station', 'http://127.0.0.1:12345'], { env: {} })
  let error = ''
  child.stderr.on('data', (data) => {
    error += data
  })
  const [code] = await once(child, 'close')
  assert.equal(code, 1)
  assert.match(error, /--allow-motion/)
})

async function openGateway(t, envFor) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')

  const origin = 'http://127.0.0.1:' + server.address().port
  const child = spawn(process.execPath, [path, '--simulate'], { env: envFor(origin) })
  let log = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (data) => {
      log += data
    })
  }
  const done = once(child, 'close')
  t.after(() => {
    if (child.exitCode === null) child.kill()
    for (const client of server.clients) client.terminate()
    server.close()
  })

  const [ws, request] = await once(server, 'connection')
  const receive = async () => JSON.parse((await once(ws, 'message'))[0].toString())
  const send = (data) => ws.send(JSON.stringify(data))
  const close = async () => {
    ws.close(1000)
    assert.equal((await done)[0], 0)
    assert.equal(log.includes(token), false)
    assert.equal(log.includes(grant), false)
  }

  assert.deepEqual(await receive(), { type: 'auth', token })
  send({ type: 'paired', token: grant })
  return { receive, send, close, endpoint: request.url }
}

test('device links authenticate and the simulator stops on input loss', { timeout: 5500 }, async (t) => {
  const { receive, send, close, endpoint } = await openGateway(t, (origin) => ({
    TILTO_DEVICE_URL: origin + '/meetings/testing-room#device=' + token
  }))
  assert.equal(endpoint, '/control/v1/testing-room/device')
  send({ type: 'presence', online: true })
  const state = await receive()
  assert.equal(state.type, 'state')
  assert.equal(state.simulated, true)
  assert.equal(state.torque, false)
  assert.deepEqual(state.limits[5], [null, null])
  send({ type: 'input', seq: 1, tick: state.tick, action: 'acquire' })
  let r = await receive()
  assert.equal(r.active, true)
  send({ type: 'input', seq: 2, tick: r.tick, keys: ['KeyA'], smooth: false })

  while (r.active) r = await receive()
  assert.ok(r.delta[0] < -2)
  assert.equal(r.torque, true)
  assert.match(r.status, /input delayed.*Acquire/)
  await close()
})

test('board codes authenticate without putting the token in the URL', { timeout: 5000 }, async (t) => {
  const { close, endpoint } = await openGateway(t, (origin) => ({
    TILTO_BOARD_CODE: ['tilto1', Buffer.from(origin).toString('base64url'), 'testing-room', token].join('.')
  }))
  assert.equal(endpoint, '/control/v1/testing-room/device')
  await close()
})

test(
  'Board displays a changed reason on the next telemetry report while the motors stay idle',
  { timeout: 2500 },
  async (t) => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    const address = 'ws://127.0.0.1:' + server.address().port + '/control/v1/testing-room/device'
    const device = new Simulation()
    device.engaged = 6
    const notices = []
    const connection = bridge(
      device,
      { address, token },
      {
        paired() {},
        ended() {},
        status({ notice }) {
          notices.push(notice)
          device.notice = 'Check pose'
        }
      }
    )
    t.after(() => {
      connection.close()
      server.close()
    })

    const [ws] = await once(server, 'connection')
    await once(ws, 'message')
    ws.send(JSON.stringify({ type: 'paired', token: grant }))
    ws.send(JSON.stringify({ type: 'presence', online: true }))
    await once(ws, 'message')
    await once(ws, 'message')
    assert.deepEqual(notices, ['Holding', 'Check pose'])
  }
)
