import test from 'node:test'
import assert from 'node:assert/strict'

import { checkRelease, updateIssue } from '../renderer/update-check.js'

const timeout = new Error("Error invoking remote method 'updates:check': TimeoutError: The operation was aborted due to timeout")
const active = () => true

test('a timeout in an older launcher retries once, then offers the verified release', async () => {
  let calls = 0
  let retries = 0
  const release = { version: '2.0.0' }

  const result = await checkRelease(async () => {
    if (++calls === 1) throw timeout
    return release
  }, active, () => retries++)

  assert.equal(result, release)
  assert.equal(calls, 2)
  assert.equal(retries, 1)
})

test('persistent timeouts stop after the second check and give a readable status', async () => {
  let calls = 0

  await assert.rejects(checkRelease(async () => {
    calls++
    throw timeout
  }, active, () => {}), timeout)

  assert.equal(calls, 2)
  assert.equal(updateIssue(timeout).message, 'Update server timed out. Try checking again.')
})

test('a changed update directory cancels an outstanding retry', async () => {
  let pending = true
  let calls = 0

  await checkRelease(async () => {
    calls++
    throw timeout
  }, () => pending, () => { pending = false })

  assert.equal(calls, 1)
})

test('verification, configuration and non-transient server errors stop without retrying', async () => {
  for (const reason of [
    'The update signature does not match the Tilto publisher.',
    'The update server returned HTTP 404.',
    'This release requires a new Tilto desktop installer.',
    'This update belongs to a different Tilto app.',
    'Invalid Tilto release metadata.',
    'Use HTTPS for the update server.'
  ]) {
    const error = new Error("Error invoking remote method 'updates:check': Error: " + reason)
    await assert.rejects(checkRelease(async () => { throw error }, active, assert.fail), error)
    assert.doesNotMatch(updateIssue(error).message, /remote method/)
  }
})

test('only temporary check failures qualify for retry, never installation', () => {
  for (const reason of ['TypeError: fetch failed', 'Error: The update server returned HTTP 503.', 'TimeoutError: timed out']) {
    const check = new Error("Error invoking remote method 'updates:check': " + reason)
    const install = new Error("Error invoking remote method 'updates:install': " + reason)
    assert.equal(updateIssue(check).retry, true)
    assert.equal(updateIssue(install, true).retry, false)
    assert.doesNotMatch(updateIssue(install, true).message, /remote method/)
  }
})
