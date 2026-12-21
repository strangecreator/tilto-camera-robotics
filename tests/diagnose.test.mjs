import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const command = fileURLToPath(new URL('../scripts/diagnose.mjs', import.meta.url))
const time = Date.UTC(2026, 11, 21, 20, 34, 41)
const device = { role: 'subscribe', client: 'abcdef013245' }

function run(input, status = 0) {
  const result = spawnSync(process.execPath, [command], { input, encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } })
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
