import test from 'node:test'
import { tmpdir } from 'node:os'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { basename, join } from 'node:path'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'

import { startLog } from '../board/history.mjs'
import { project, reportBoard } from '../board/diagnostics.mjs'

const time = '2026-03-10T12:15:30.310Z'
const token = 'z'.repeat(43)
const path = '/private/test-folder/port'
const stationFile = '20260310-121530-310000-station.jsonl'

test('input diagnostics preserve both settings of automatic roll correction', () => {
  for (const levelHorizon of [true, false]) {
    const row = project('board', { time, event: 'input', levelHorizon })
    assert.equal(row.data.mode, levelHorizon)
  }
})

async function fixture(t) {
  const logs = await mkdtemp(join(tmpdir(), 'tilto-diagnostics-'))
  // Electron normally keeps the event loop alive while the uploader uses unref'ed timers.
  const keepAlive = setInterval(() => {}, 1000)
  t.after(async () => {
    clearInterval(keepAlive)
    await rm(logs, { recursive: true, force: true })
  })
  return logs
}

function upload(logs, files, id, key, responses = []) {
  const address = 'wss://relay.example/control/v1/' + id + '/device'
  const calls = []
  async function send(url, { method, redirect, headers, body }) {
    calls.push({ url: url.href, method, redirect, headers, body })
    const status = responses.shift() ?? 204
    if (status === 'offline') throw Error('Connection interrupted')
    return { status }
  }

  const reporter = reportBoard({ address, token: key }, logs, files, send)
  const read = () =>
    calls.map(({ url, method, redirect, headers, body }) => {
      assert.equal(url, 'https://relay.example/control/v1/' + id + '/diagnostics')
      assert.equal(method, 'POST')
      assert.equal(redirect, 'error')
      assert.equal(headers.Authorization, 'Bearer ' + key)
      assert.equal(headers['Content-Type'], 'application/json')
      const text = headers['Content-Encoding'] === 'gzip' ? gunzipSync(body).toString() : body
      assert.ok(Buffer.byteLength(text) <= 32 * 1024)
      for (const secret of [key, token, path, logs, id]) assert.ok(!text.includes(secret))

      const batch = JSON.parse(text)
      assert.match(batch.run, /^[a-f0-9]{16}$/)
      assert.equal(batch.run, basename(reporter.directory))
      assert.ok(batch.events.length > 0 && batch.events.length <= 160)
      return batch
    })
  return { ...reporter, calls, read }
}

test('projection retains nested station samples, commands and complete servo packet evidence', () => {
  const start = { event: 'start', mode: 'usb', revision: 5 }
  const connected = { connected: 'usb', source: 'usb', revision: 5, temperatureWindowSeconds: 1 }
  const sample = {
    frame: 502,
    positions: [10, 1024, 2012, 3084, 2048, -12379],
    goals: [10, 1024, 2010, 3084, 2048, -12377],
    volts: [11.9, 12, 12.1, 12.2, 12, 11.8],
    temp: [33, 39, 93, 33, 35, 38],
    torque: [true, true, true, true, true, true],
    checkingJoint: null
  }
  const command = {
    request: { joint: 3, op: 'goal', pos: 2010, speed: 0 },
    before: { id: 3, pos: 2012, torque: true, error: -7, multiTurn: false },
    speed_fraction: 0.875
  }
  const bytes = Array.from({ length: 256 }, (_, i) => i)
  const packet = { operation: 'read', joint: 3, sdkCode: -7, reason: 'checksum', truncated: true }
  const wire = { frame: 503, packet: { ...packet, hex: Buffer.from(bytes).toString('hex') } }
  for (const [event, row, data] of [
    ['start', start, { mode: 'usb', revision: 5 }],
    ['connected', connected, connected],
    ['sample', sample, sample],
    ['request', command, command],
    ['packet', wire, { frame: 503, packet: { ...packet, bytes } }]
  ]) {
    assert.deepEqual(project('station', { time, ...row }), { source: 'station', ms: Date.parse(time), event, data })
  }
})

test('closing drains valid events after oversized raw and projected lines', { timeout: 5000 }, async (t) => {
  const logs = await fixture(t)
  const report = upload(logs, [], 'room-first01', token)
  await mkdir(report.directory)
  const rows = [
    { time, frame: 1, positions: [1], fault: path.repeat(5000) },
    { time, frame: 2, positions: Array(6000).fill(2000) },
    { time, frame: 3, positions: [2, 4, 6, 8, 10, 12] }
  ]
  await writeFile(join(report.directory, stationFile), rows.map((row) => JSON.stringify(row) + '\n').join(''))
  await report.close()

  const events = report.read().flatMap((batch) => batch.events)
  assert.deepEqual(
    events.map((row) => row.event),
    ['skipped', 'skipped', 'sample']
  )
  assert.equal(events.at(-1).data.frame, 3)
})

test('a rejected or ended meeting stops retries on the first response', { timeout: 3000 }, async (t) => {
  const logs = await fixture(t)
  const file = join(logs, 'board.jsonl')
  await writeFile(file, JSON.stringify({ time, event: 'paired' }) + '\n')
  for (const status of [401, 403, 404, 410]) {
    const report = upload(logs, [file], 'room-first01', token, [status])
    await report.close()
    assert.equal(report.read().length, 1)
  }
})

test('projection drops unknown fields, credentials and paths even inside arrays', () => {
  const startup = project('board', {
    time,
    event: 'startup',
    version: '0.1.9',
    available: token,
    code: token,
    address: path,
    port: path,
    token,
    keys: ['KeyW', path, { token, reason: 'a private message' }]
  })
  assert.deepEqual(startup.data, {
    version: [0, 1, 9],
    code: 'other',
    address: 'other',
    keys: ['KeyW', 'other', { reason: 'other' }]
  })
  const failure = project('station', { time, fault: 'J4 read failed (-6) at ' + path, token })
  assert.deepEqual(failure.data, { fault: 'other', joint: 4, operation: 'read', sdkCode: -6 })

  for (const hex of [token, 'XX', 'aa'.repeat(257)])
    assert.deepEqual(project('station', { time, packet: { hex } }).data.packet, {})
  assert.deepEqual(project('board', { time, event: 'state', packet: { hex: '1234' } }).data.packet, {})
  assert.equal(project('board', { time, event: token }).event, 'skipped')
})

test('a failed batch retries unchanged and continues through file rotation without gaps', { timeout: 8000 }, async (t) => {
  const logs = await fixture(t)
  const files = [join(logs, 'first.jsonl'), join(logs, 'second.jsonl')]
  const rows = Array.from(
    { length: 431 },
    (_, seq) =>
      JSON.stringify({ time, event: 'input', seq, tick: 14000 + seq, keys: ['KeyW'], dx: -0.5, action: '', token, path }) +
      '\n'
  )
  await writeFile(files[0], rows.slice(0, 410).join(''))
  await writeFile(files[1], rows.slice(410).join(''))
  const send = upload(logs, files, 'room-first01', token, ['offline', 503])
  await send.close()

  const [lost, refused, ...accepted] = send.read()
  assert.equal(send.calls[0].headers['Content-Encoding'], 'gzip')
  assert.deepEqual(lost, accepted[0])
  assert.deepEqual(refused, accepted[0])
  assert.deepEqual(
    accepted.map((item) => item.batch),
    accepted.map((_, i) => i + 1)
  )
  assert.deepEqual(
    accepted.flatMap((item) => item.events.map((row) => row.data.seq)),
    rows.map((_, i) => i)
  )
})

test('a sealed history stays with its own room while the next run uploads', { timeout: 5000 }, async (t) => {
  const logs = await fixture(t)
  const log = startLog(logs, () => assert.fail('Failed to write local history'))
  async function record(id, key, seq, responses) {
    const report = upload(logs, log.files, id, key, responses)
    log.record('input', { seq, token: key })
    await mkdir(report.directory)
    const sample = JSON.stringify({ time, frame: seq, positions: [1, 2, 3, 4, 5, 6] }) + '\n'
    await writeFile(join(report.directory, stationFile), sample)
    await writeFile(join(report.directory, 'unrelated.jsonl'), sample)
    await log.close()
    return { report, done: report.close() }
  }
  const first = await record('room-first01', token, 11, [429])
  const second = await record('room-second2', 'k'.repeat(43), 22, [])
  await Promise.all([first.done, second.done])
  assert.notEqual(first.report.directory, second.report.directory)
  assert.equal(first.report.calls.length, 2)
  assert.equal(second.report.calls.length, 1)

  for (const [attempt, seq] of [
    [first, 11],
    [second, 22]
  ]) {
    for (const batch of attempt.report.read()) {
      assert.deepEqual(batch.events.map(({ source, data }) => [source, data.frame ?? data.seq]).sort(), [
        ['board', seq],
        ['station', seq]
      ])
    }
  }
})
