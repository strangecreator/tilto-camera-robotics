import { gunzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'

import { WebSocketServer } from 'ws'

import { archiveName, signRelease } from '../../desktop/shell/updates.cjs'

const desktop = createRequire(new URL('../../desktop/package.json', import.meta.url))
const { extractFile } = await import(desktop.resolve('@electron/asar'))
const { _electron } = desktop('playwright-core')
const target = process.platform + '-' + process.arch
const key = () => randomBytes(32).toString('base64url')
const device = key()
const grant = key()
const fixture = await mkdtemp(join(tmpdir(), 'tilto-board-'))
const profile = join(fixture, 'profile')
const root = join(fixture, 'controller')
const shell = join(fixture, 'desktop/shell')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const payload = await readFile('.private/board.asar')
const { TILTO_MEETING_SERVER: serverOrigin, TILTO_BOARD_UPDATE_DIRECTORY: directory } = process.env
if (serverOrigin || directory) {
  const expected = directory ? new URL(directory) : new URL('/updates/board/', serverOrigin)
  if (!expected.pathname.endsWith('/')) expected.pathname += '/'
  const deployment = JSON.parse(extractFile('.private/board.asar', 'deployment.json').toString('utf8'))
  assert.equal(deployment.feed, expected.href, 'The Board payload should use the configured update directory')
}
const next = signRelease('0.2.0', payload, privateKey, 'tilto-board')
let app,
  downloads = 0

const reports = []
const server = createServer((request, response) => {
  if (request.url === '/control/v1/testing-room/diagnostics') {
    assert.equal(request.headers.authorization, 'Bearer ' + device)
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      const raw = Buffer.concat(chunks)
      const body = (request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString()
      assert(!body.includes(device) && !body.includes(grant))
      reports.push(...JSON.parse(body).events)
      response.writeHead(204).end()
    })
    return
  }
  if (request.url === '/updates/board/latest.json') return response.end(JSON.stringify(next))
  if (request.url === '/updates/board/' + archiveName(next)) {
    downloads++
    return response.end(payload)
  }

  response.writeHead(404).end()
})

const sockets = new WebSocketServer({ server })
sockets.on('connection', (socket) => {
  socket.once('message', (data) => {
    const auth = JSON.parse(data)
    if (auth.type !== 'auth' || auth.token !== device) return socket.close(1008)
    socket.send(JSON.stringify({ type: 'paired', token: grant }))
    socket.send(JSON.stringify({ type: 'presence', online: true }))
  })
})

async function launch() {
  app = await _electron.launch({
    executablePath: desktop('electron'),
    args: ['--preview-only', '--user-data-dir=' + profile, root],
    timeout: 20000
  })

  const page = await app.firstWindow({ timeout: 12000 })
  page.setDefaultTimeout(15000)
  await page.waitForSelector('#badge[data-kind=demo]')
  return page
}

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const feed = origin + '/updates/board/'
  const code = ['tilto1', Buffer.from(origin).toString('base64url'), 'testing-room', device].join('.')

  // Only the test fixture trusts this ephemeral publisher. The real app and its profile stay untouched.
  await mkdir(profile)
  await mkdir(shell, { recursive: true })
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ feed }))
  await writeFile(join(shell, 'publisher.pub'), publicKey.export({ type: 'spki', format: 'pem' }))
  await cp('../desktop/shell/updates.cjs', join(shell, 'updates.cjs'))
  await cp('shell', join(root, 'shell'), { recursive: true })
  await cp('.private/board/' + target, join(root, '.private/board', target), { recursive: true })
  await writeFile(join(root, '.private/board.asar'), payload)
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'board-test', main: 'shell/launch.cjs', version: '0.1.0' })
  )

  const page = await launch()
  await page.waitForSelector('#update:visible')
  assert(await page.isHidden('#language'))
  assert.equal(await page.isChecked('#release'), true)
  await page.evaluate(() => document.getElementById('release').click())
  assert.equal(await page.isChecked('#release'), false)
  await page.click('#settings')
  assert.equal(await page.inputValue('#feed'), feed)
  assert(await page.isDisabled('#save'))

  const initial = await page.inputValue('#language')
  const other = initial === 'en' ? 'ru' : 'en'
  await page.selectOption('#language', other)
  assert.equal(await page.getAttribute('html', 'lang'), other)
  assert(await page.isEnabled('#save'))
  await page.click('#discard')
  assert.equal(await page.getAttribute('html', 'lang'), initial)

  await page.click('#settings')
  await page.selectOption('#language', 'en')
  assert.equal(await page.textContent('#updateStatus'), 'Tilto Board ' + next.version + ' available')
  await page.fill('#feed', 'http://example.org/updates/')
  await page.click('#save')
  await page.waitForSelector('#settingsError:visible')
  await page.click('#discard')

  await page.fill('#code', code)
  await page.click('#connect')
  await page.waitForSelector('#connected')
  const originalCode = await page.inputValue('#control')
  assert(originalCode.endsWith('.' + grant))
  await page.click('#settings')
  await page.selectOption('#language', 'en')
  assert.equal(await page.textContent('#title'), 'Simulator connected')
  await page.selectOption('#language', 'ru')
  assert.equal(await page.textContent('#title'), 'Симулятор подключён')
  assert.equal(await page.textContent('#stop'), 'Остановить и отключить')
  assert.equal(await page.inputValue('#control'), originalCode)

  if (initial === 'ru') {
    await page.selectOption('#language', 'en')
    await page.click('#save')
    await page.click('#settings')
    await page.selectOption('#language', 'ru')
  }

  await page.click('#save')
  await page.waitForSelector('#preferences', { state: 'hidden' })
  assert.equal(await page.inputValue('#control'), originalCode)
  assert.deepEqual(JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8')), { feed, language: 'ru' })
  assert(await page.isDisabled('#update'))
  const blocked = await page.evaluate(() => window.tiltoBoard.install('0.2.0'))
  assert.match(blocked.error, /Disconnect/)
  await page.click('#stop')
  await page.waitForSelector('#setup')
  assert.equal(await page.inputValue('#control'), '')
  assert.equal(await page.isChecked('#release'), false, 'Keep a local opt-out on reconnect')

  await app.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = async (_, options) => {
      app.lastDialog = options
      return { response: 0 }
    }
  })
  await page.click('#update')
  await page.waitForSelector('#update:enabled')
  assert.deepEqual(await app.evaluate(({ app }) => app.lastDialog.buttons), ['Отмена', 'Обновить и перезапустить'])
  assert.equal(downloads, 0)
  await app.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1 })
    app.relaunch = () => {}
  })
  const closing = app.waitForEvent('close', { timeout: 15000 })
  await page.click('#update')
  await closing
  app = null
  assert.equal(downloads, 1)

  const current = await launch()
  await current.waitForFunction(() => document.getElementById('updateStatus').textContent === 'Установлена последняя версия')
  assert.equal(await current.textContent('#version'), next.version)
  await current.click('#settings')
  assert.equal(await current.inputValue('#feed'), feed, 'Keep a custom update directory across releases')
  assert.equal(await current.inputValue('#language'), 'ru')
  await app.close()
  app = null

  const logs = join(profile, 'logs')
  const events = []
  assert(reports.some((item) => item.source === 'board' && item.event === 'paired'))
  assert(reports.some((item) => item.source === 'station' && item.event === 'readback'))
  assert(reports.some((item) => item.event === 'station_exit'))
  for (const name of await readdir(logs, { recursive: true })) {
    if (!name.endsWith('.jsonl')) continue
    const data = await readFile(join(logs, name), 'utf8')
    assert(!data.includes(grant) && !data.includes(device))
    for (const line of data.trim().split('\n')) events.push(JSON.parse(line).event)
  }
  for (const name of [
    'startup',
    'verified',
    'paired',
    'station_exit',
    'update_cancelled',
    'update_approved',
    'update_staged',
    'exit'
  ]) {
    assert(events.includes(name), 'Missing diagnostic ' + name)
  }
  console.log('Passed board simulation, Settings language preview, persistence, redacted logs, update interlock, cancellation, approval and restart.')
} finally {
  if (app) await app.close()
  for (const socket of sockets.clients) socket.terminate()
  sockets.close()
  server.close()
  await rm(fixture, { recursive: true, force: true })
}
