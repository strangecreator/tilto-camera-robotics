import test from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

import { WebSocketServer } from 'ws'

const path = fileURLToPath(new URL('../gateway.mjs', import.meta.url))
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

test('gateway authenticates first and the simulator stops on input loss', { timeout: 5500 }, async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const link = 'http://127.0.0.1:' + server.address().port + '/meetings/mock#device=' + token
  const child = spawn(process.execPath, [path, '--simulate'], { env: { ...process.env, TILTO_DEVICE_URL: link } })
  let log = ''
  child.stdout.on('data', (data) => {
    log += data
  })
  child.stderr.on('data', (data) => {
    log += data
  })
  const done = once(child, 'close')
  t.after(() => {
    if (child.exitCode === null) child.kill()
    for (const client of server.clients) client.terminate()
    server.close()
  })

  const [ws, request] = await once(server, 'connection')
  const receive = async () => JSON.parse((await once(ws, 'message'))[0].toString())
  const send = (data) => ws.send(JSON.stringify(data))
  const auth = await receive()

  assert.equal(request.url, '/control/v1/mock/device')
  assert.deepEqual(auth, { type: 'auth', token })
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
  assert.match(r.status, /expired/)
  ws.close(1000)
  assert.equal((await done)[0], 0)
  assert.ok(!log.includes(token))
})
