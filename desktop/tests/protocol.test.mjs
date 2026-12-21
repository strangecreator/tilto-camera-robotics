import test from 'node:test'
import assert from 'node:assert/strict'

import { ENTRY, serve } from '../shell/protocol.cjs'

const handler = serve({ receiver: 'renderer', shared: '../shared' })

test('Application serves only local receiver and shared assets under CSP', async () => {
  const response = await handler(new Request(ENTRY))

  assert.equal(response.status, 200)
  assert.match(response.headers.get('Content-Security-Policy'), /script-src 'self';/)
  assert.match(response.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/)
  assert.match(await response.text(), /<html\b/)

  const shared = await handler(new Request('tilto://app/shared/meeting.js'))

  assert.equal(shared.status, 200)
  assert.match(shared.headers.get('Content-Type'), /^text\/javascript/)

  for (const address of [
    'tilto://malicious/receiver/index.html', 'tilto://app/package.json', 'tilto://app/shared/../package.json',
    'tilto://app/receiver/..%2fshell%2flauncher.cjs', 'tilto://app/receiver/..%5cpackage.json', 'tilto://app/shell/publisher.pub'
  ]) {
    assert.ok((await handler(new Request(address))).status >= 400)
  }
})
