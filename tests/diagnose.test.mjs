import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const command = fileURLToPath(new URL('../scripts/diagnose.mjs', import.meta.url))
const time = Date.UTC(2026, 11, 21, 20, 34, 41)
const device = { role: 'subscribe', client: 'abcdef013245' }

function run(input, status = 0, args = []) {
  const result = spawnSync(process.execPath, [command, ...args], { input, encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } })
  assert.equal(result.status, status, result.stderr)
  assert.doesNotMatch(result.stdout + result.stderr, /SECRET/)
  return result.stdout.trim().split('\n')
}

function sample(seq, counts) {
  return { ...device, seq, event: 'sample', time: time + seq * 1000, ...counts }
}

test('device exports separate peer counters, retries, resets, missing metrics and zero rates', () => {
  const data = [
    sample(1, { decoded: 2, rendered: 1 }),
    sample(3, { decoded: 42, rendered: 3, bytes: 55, hidden: 1 }),
    sample(4, { event: 'retry', attempt: 2 }),
    sample(5, { decoded: 300, rendered: 60 }),
    sample(6, { decoded: 1, rendered: 3 }),
    sample(7, { decoded: 1, jitter: 10, extra: 'SECRET' }),
    sample(8, { event: 'SECRET' })
  ]
  const lines = run(JSON.stringify([data[1], ...data.reverse()]))
  assert.equal(lines.length, 6)
  assert.match(lines[0], /^2026-12-21T20:34:42.000Z local receiver .*baseline/)
  assert.match(lines[1], /decoded=20.0fps rendered=1.0fps hidden/)
  assert.match(lines[2], /retry attempt=2/)
  assert.match(lines[3], /baseline/)
  assert.match(lines[4], /counter-reset/)
  assert.match(lines[5], /decoded=0.0fps jitter=10ms/)
  assert.doesNotMatch(lines[5], /rendered=/)
})

test('journal combines delayed client batches with relay marker rates, controls and errors in UTC', () => {
  const prefix = '2026/12/21 20:34:42'
  const room = 'room=znJeq97RAtA'
  const batch = JSON.stringify({
    client: device.client,
    events: [sample(3, { sent: 10 }), sample(2, { event: 'slow', gap: 820 }), sample(1, { sent: 6 })]
  })
  const lines = run([
    prefix + ' Media ' + room + ' source=yDV_1y9Y track=video event=sample ms=5000 markers=48 write_errors=1 SECRET',
    prefix + ' Control ' + room + ' role=operator event=no_ping_reply',
    prefix + ' Media ' + room + ' role=viewer event=negotiation_failed status=409 reason=waiting_for_camera',
    prefix + ' Diagnostics ' + room + ' role=publisher data=' + batch,
    prefix + ' Diagnostics ' + room + ' role=viewer data=SECRET',
    'Authorization: Bearer SECRET'
  ].join('\n'))

  assert.equal(lines.length, 6)
  assert.match(lines[0], /write_errors=1 9.6 markers\/s/)
  assert.match(lines[1], /control operator no_ping_reply/)
  assert.match(lines[2], /viewer negotiation_failed waiting_for_camera status=409/)
  assert.match(lines[3], /phone .* baseline/)
  assert.match(lines[4], /slow gap=820ms/)
  assert.match(lines[5], /sent=2.0fps/)
})

test('unrecognized input fails without exposing its contents', () => {
  run('[{"secret":"SECRET"}]', 1)
  run('SECRET', 1)
})

test('operator summaries retain numeric timings and omit raw control data', () => {
  const header = '2026/12/21 20:34:42 Control room=znJeq97RAtA role=operator event='
  const counts = 'ms=5000 states=99 inputs=85 state_gap_ms=90 input_gap_ms=740 active_gap_ms=440 echoes=84 ' +
    'echo_avg_ms=50 echo_max_ms=420 active=88 arming=3 signals=99 expiries=1 acquire=2 stop=1'
  const lines = run([
    header + 'sample ' + counts + ' token=SECRET tick=79135042 dx=67',
    header + 'final ms=468 states=12 inputs=0 echoes=0 echo_avg_ms=SECRET action=SECRET'
  ].join('\n'))

  assert.ok(lines[0].endsWith('control operator sample ' + counts))
  assert.ok(lines[1].endsWith('control operator final ms=468 states=12 inputs=0 echoes=0'))
})

test('Board diagnostics count unique batches, lost records, feedback and command timing without exposing values', () => {
  const prefix = '2026/12/21 20:34:42 Board room=znJeq97RAtA '
  const batch = (id, events) => prefix + JSON.stringify({ run: 'dca830c6aef043a2', batch: id, events })
  const board = (ms, event, data = {}) => ({ ms: time + ms, source: 'board', event, data })
  const station = (ms, event, data = {}) => ({ ms: time + ms, source: 'station', event, data })
  const first = batch(7, [
    station(10, 'readback'), station(20, 'sample', { temp: [8217] }),
    board(30, 'input', { age: 40, dx: 4128.9, keys: ['KeyW'] }),
    station(38, 'request'), station(39, 'confirmed'), board(60, 'state')
  ])
  const later = batch(9, [
    board(520, 'input', { age: 80 }), board(944, 'control_expired', { age: 504, gap: 424, active: true, notice: 'SECRET' }),
    board(945, 'stop'), station(1050, 'sample'), station(1065, 'request'), station(1070, 'unconfirmed'),
    station(1080, 'fault'), station(1100, 'closed', { writes: 1, attemptedWrites: 2 }), board(1120, 'skipped', { count: 6 })
  ])
  const lines = run([later, first, later].join('\n'))
  assert.equal(lines.length, 2)
  assert.match(lines[0], /20:34:41\.944Z znJeq97RAtA board dca830c6aef043a2 control_expired age=504ms gap=424ms active$/)
  assert.match(lines[1], /summary batches=2 range=7-9 missing=1 events=15 skipped=6 state=1 input=2 stop=1 control_expired=1/)
  assert.match(lines[1], /sample=2 readback=1 request=2 confirmed=1 unconfirmed=1 fault=1 writes=1 attemptedWrites=2/)
  assert.match(lines[1], /age_avg_ms=60 age_max_ms=80 input_gap_ms=490 sample_gap_ms=1030$/)
  assert.doesNotMatch(lines.join(' '), /KeyW|4128|8217/)
})

test('Board run summaries separate rooms and runs and ignore untrusted strings', () => {
  const row = (room, id) => '2026/12/21 20:34:42 Board room=' + room + ' ' + JSON.stringify({
    run: id, batch: 1, events: [
      { ms: time, source: 'board', event: 'input', data: { age: 'SECRET' } },
      { ms: time, source: 'board', event: 'SECRET', data: {} },
      { ms: time, source: 'station', event: 'skipped', data: { count: 'SECRET' } }
    ]
  })
  const input = [
    row('znJeq97RAtA', 'ff00000000000001'), row('znJeq97RAtA', 'ff00000000000002'),
    row('znJeq97RAtA', 'SECRET'), row('nnJeq97RAtB', 'ff00000000000001'),
    '2026/12/21 20:34:42 Control room=nnJeq97RAtB role=operator event=close'
  ].join('\n')
  assert.equal(run(input).length, 4)
  const lines = run(input, 0, ['--room', 'znJeq97RAtA'])
  assert.equal(lines.length, 2)
  for (const line of lines) assert.match(line, /znJeq97RAtA board ff0000000000000[12] summary .*skipped=0 input=1$/)
  run(input, 1, ['--room', 'SECRET'])
})

test('clients sharing a timestamp keep independent rates and safe error labels', () => {
  const phone = { role: 'publish', client: 'eeeeeeeeeeee' }
  const lines = run(JSON.stringify([
    sample(1, { ...phone, sent: 100 }),
    sample(1, { bytes: 1000, audioBytes: 100 }),
    sample(2, { ...phone, sent: 130, quality: 1 }),
    sample(2, { bytes: 201000, audioBytes: 2100, paused: 1 }),
    sample(3, { event: 'error', reason: 201, message: 'SECRET' })
  ]))

  assert.match(lines[2], /phone .*sent=30.0fps limited=bandwidth/)
  assert.match(lines[3], /receiver .*video=1600.0kbps audio=16.0kbps playback-paused/)
  assert.match(lines[4], /error reason=201 playback/)
})

test('Board acquisition distinguishes late requests and blocked station checks', () => {
  const events = [
    {source: 'board', ms: time, event: 'expired_input', data: {action: 'acquire', age: 520, notice: 'SECRET'}},
    {source: 'board', ms: time + 3000, event: 'acquisition', data: {feedbackAge: 25, blocked: true, notice: 'SECRET'}}
  ]
  const rows = run('2026/12/21 20:34:42 Board room=znJeq97RAtA ' + JSON.stringify({run: 'dca830c6aef043a2', batch: 1, events}))
  assert.match(rows[0], /acquire_late age=520ms/)
  assert.match(rows[1], /acquisition feedbackAge=25ms blocked/)
})
