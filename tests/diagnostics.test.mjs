import test from 'node:test'
import assert from 'node:assert/strict'

import { mediaMetrics } from '../shared/metrics.js'
import { measurements } from '../shared/diagnostics.js'

test('Publisher distinguishes captured, encoded and sent pictures and converts timing to ms', () => {
  const report = new Map([
    ['camera', { type: 'media-source', kind: 'video', frames: 500, deviceId: 'private' }],
    ['output', {
      type: 'outbound-rtp', kind: 'video', mediaSourceId: 'camera', remoteId: 'far', framesEncoded: 55,
      framesSent: 52, qualityLimitationReason: 'bandwidth', bytesSent: 70342
    }],
    ['far', { type: 'remote-inbound-rtp', packetsLost: 4, jitter: 0.031 }],
    ['connection', { type: 'transport', selectedCandidatePairId: 'pair' }],
    ['pair', { localCandidateId: 'endpoint', currentRoundTripTime: 0.105 }],
    ['endpoint', { protocol: 'udp', address: 'private' }]
  ])
  const sample = measurements(mediaMetrics(report, true))

  assert.deepEqual(sample, {
    captured: 500, encoded: 55, sent: 52, quality: 1, bytes: 70342, lost: 4, jitter: 31, transport: 1, rtt: 105
  })
})

test('Receiver counts decoded frames separately from presentation and tolerates missing audio', () => {
  const video = {
    type: 'inbound-rtp', kind: 'video', framesReceived: 45, framesDecoded: 40, framesDropped: 5, freezeCount: 1,
    framesPerSecond: 12.02, packetsLost: -1, decoderImplementation: 'private', trackIdentifier: 'private'
  }
  const sample = measurements({ ...mediaMetrics(new Map([['input', video]]), false), rendered: 2 })

  assert.deepEqual(sample, { received: 45, decoded: 40, rendered: 2, dropped: 5, frozen: 1, fps: 12, lost: -1 })
  assert.deepEqual(measurements(mediaMetrics(new Map(), false)), {})
})

test('Diagnostics exclude arbitrary numbers, keys, URLs and exception messages', () => {
  const values = {
    time: 23, seq: 77, body: 'private', url: 'https://example.test/secret', password: 'secret', sdp: 'private',
    token: 'private', code: 'not a number', jitter: NaN, gap: Infinity, label: 17, maxGap: 873.9
  }

  assert.deepEqual(measurements(values), { maxGap: 874 })
})
