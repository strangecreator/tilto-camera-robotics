import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'

import { archiveName, authenticate, feedAddress, newer, releaseStore, signRelease } from '../shell/updates.cjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const payload = Buffer.from('Tilto receiver content')
const release = signRelease('0.2.0', payload, privateKey)

async function fixture(t) {
  const calls = []
  const directory = mkdtempSync(join(tmpdir(), 'tilto-update-test-'))
  const routes = new Map([
    ['/updates/latest.json', JSON.stringify(release)],
    ['/updates/' + archiveName(release), payload]
  ])

  const server = createServer((request, response) => {
    calls.push(request.url)

    if (!routes.has(request.url)) response.writeHead(404)

    response.end(routes.get(request.url))
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  t.after(() => {
    server.close()
    rmSync(directory, { recursive: true, force: true })
  })

  const url = `http://127.0.0.1:${server.address().port}/updates`
  const store = releaseStore({ directory, publicKey, installed: '0.1.0' })

  return { url, routes, calls, store }
}

test('Update server accepts HTTPS and local testing with explicit paths', () => {
  assert.equal(feedAddress('https://example.com/v1'), 'https://example.com/v1/')
  assert.equal(feedAddress('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/')

  for (const address of ['http://example.com', 'file:///tmp/', 'https://admin@a.org/', 'https://example.com/#meeting', 'https://example.com/?key=abc']) {
    assert.throws(() => feedAddress(address))
  }
})

test('Semver ordering and signed metadata', () => {
  assert.ok(newer('1.10.0', '1.2.99'))
  assert.ok(!newer('0.2.0', '1.0.0'))
  assert.ok(!newer('1.0.0', '1.0.0'))

  assert.deepEqual(authenticate(release, publicKey), release)
  assert.throws(() => authenticate({ ...release, version: '3.0.0' }, publicKey))
  assert.throws(() => authenticate({ ...release, version: '../path' }, publicKey))
  assert.throws(() => authenticate({ ...release, size: release.size + 2 }, publicKey))
  assert.throws(() => authenticate(release, generateKeyPairSync('ed25519').publicKey))
})

test('Check only contacts metadata. Approval stages the exact offered release', async t => {
  const { url, calls, store } = await fixture(t)
  const offer = await store.check(url, '0.1.0')

  assert.deepEqual(calls, ['/updates/latest.json'])
  assert.equal(store.select('base').version, '0.1.0')

  await store.stage(offer, '0.1.0')
  assert.deepEqual(calls, ['/updates/latest.json', '/updates/' + archiveName(release)])

  const trial = store.select('base')

  assert.equal(trial.version, '0.2.0')
  assert.equal(store.select('base').version, '0.1.0')
  trial.confirm()
  assert.equal(store.select('base').version, '0.2.0')
  assert.equal(await store.check(url, '0.2.0'), null)
  await assert.rejects(() => store.stage(offer, '0.2.0'), /up to date/)

  writeFileSync(trial.file, Buffer.alloc(payload.length))
  assert.equal(store.select('base').version, '0.1.0')
})

test('Tampered archives and oversized metadata fail before activation', async t => {
  const { url, routes, store } = await fixture(t)
  const offer = await store.check(url, '0.1.0')

  routes.set('/updates/' + archiveName(release), Buffer.alloc(payload.length))
  await assert.rejects(() => store.stage(offer, '0.1.0'), /differ/)

  routes.set('/updates/latest.json', 'x'.repeat(8200))
  await assert.rejects(() => store.check(url, '0.1.0'), /size/)

  assert.equal(store.select('base').version, '0.1.0')
})

test('Board and receiver refuse each other’s signed update even from the same publisher', async t => {
  const board = signRelease('0.2.0', payload, privateKey, 'tilto-board')
  const { url, routes, store } = await fixture(t)
  const directory = mkdtempSync(join(tmpdir(), 'tilto-board-update-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const second = releaseStore({ directory, publicKey, installed: '0.1.0', product: 'tilto-board' })

  assert.equal(archiveName(board), 'Tilto-Board-0.2.0.asar')
  await assert.rejects(second.check(url, '0.1.0'), /different Tilto app/)
  routes.set('/updates/latest.json', JSON.stringify(board))
  routes.set('/updates/' + archiveName(board), payload)
  await assert.rejects(store.check(url, '0.1.0'), /different Tilto app/)

  const candidate = await second.check(url, '0.1.0')
  await assert.rejects(store.stage(candidate, '0.1.0'), /different Tilto app/)
  await second.stage(candidate, '0.1.0')
  const trial = second.select('builtin')
  assert.equal(trial.version, '0.2.0')
  trial.confirm()
  assert.equal(second.select('builtin').version, '0.2.0')
})
