import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'

import electron from 'electron'
import { createPackage } from '@electron/asar'
import { _electron as desktop } from 'playwright-core'

import { archiveName, signRelease } from '../shell/updates.cjs'

// All credentials, settings, files and server state belong to this temporary app.
const root = await mkdtemp(join(tmpdir(), 'tilto-smoke-'))
const project = join(root, 'desktop')
const assets = join(root, 'assets')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const nextVersion = '999.0.0'

async function prepare() {
  await mkdir(project)
  await cp('build/icon.png', join(project, 'build/icon.png'))
  await cp('package.json', join(project, 'package.json'))
  await cp('shell', join(project, 'shell'), { recursive: true })
  await cp('renderer', join(project, 'renderer'), { recursive: true })
  await cp('../shared', join(root, 'shared'), { recursive: true })
  await writeFile(join(project, 'shell/publisher.pub'), publicKey.export({ type: 'spki', format: 'pem' }))

  await cp('renderer', join(assets, 'receiver'), { recursive: true })
  await cp('../shared', join(assets, 'shared'), { recursive: true })
  await writeFile(join(assets, 'receiver/installed.json'), JSON.stringify({ activated: true }))

  const file = join(root, 'candidate.asar')
  await createPackage(assets, file)

  const bytes = await readFile(file)
  const release = signRelease(nextVersion, bytes, privateKey)

  return { bytes, release }
}

async function start() {
  const instance = await desktop.launch({
    executablePath: electron,
    args: [`--user-data-dir=${join(root, 'profile')}`, project],
    timeout: 15000
  })

  try {
    const page = await instance.firstWindow({ timeout: 10000 })
    await page.waitForLoadState('load')
    await page.waitForFunction(() => window.tiltoDesktop && document.querySelector('#join'), null, { timeout: 5000 })

    return { instance, page }
  } catch (error) {
    await instance.close()
    throw error
  }
}

async function checkPanelCollapse(page, leftDocked = false) {
  const stage = page.locator('#stage')
  const panel = page.locator('aside#rightPanel')
  const show = page.locator('#showPanel')
  const width = (await stage.boundingBox()).width

  assert(await show.isHidden())
  await panel.locator('header #hidePanel').click()
  await show.waitFor({ state: 'visible' })
  assert(await panel.isHidden())
  assert((await stage.boundingBox()).width > width)
  if (leftDocked) assert(await page.locator('#armLeft #armCanvas').isVisible())

  await show.click()
  await panel.waitFor({ state: 'visible' })
  assert(await show.isHidden())
  assert.equal((await stage.boundingBox()).width, width)
}

async function preferences(page, url) {
  const change = async (changed) => {
    for (const id of ['save', 'cancel']) assert.equal(await page.locator('#' + id).isEnabled(), changed)
  }

  await page.evaluate(() => {
    localStorage.setItem('tilto.receiver.v1', JSON.stringify({
      path: 'straight', response: 'direct', speed: 1.5, server: '', feed: '', language: 'en'
    }))
  })
  await page.reload()
  await page.waitForSelector('#settings')
  assert.equal(await page.locator('#rate').textContent(), '1.0×')
  assert.equal(await page.locator('#speed').inputValue(), '1')
  assert.equal(await page.locator('#link').getAttribute('placeholder'), 'Meeting code')
  assert.match(await page.locator('#emptyHint').textContent(), /paste its code/)
  assert.match(await page.locator('#look').getAttribute('title'), /pan and tilt.*Esc/)
  assert.equal((await page.locator('#look').textContent()).trim(), 'Mouse')
  const language = page.locator('#preferences #language')
  assert.equal(await page.locator('#language').count(), 1)
  assert(await language.isHidden())

  for (const dismiss of ['#cancel', '#settings']) {
    await page.locator('#settings').click()
    await change(false)
    await language.selectOption('ru')
    await change(true)
    assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
    assert.equal(await page.locator('#save').textContent(), 'Сохранить')
    assert.equal(await page.locator('#rate').textContent(), '1,0×')
    assert.equal(await page.locator('#link').getAttribute('placeholder'), 'Код встречи')
    assert.equal((await page.locator('#look').textContent()).trim(), 'Мышкой')
    await page.locator(dismiss).click()
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert.equal((await page.locator('#look').textContent()).trim(), 'Mouse')
  }

  const horizon = page.locator('#motion').getByRole('switch', { name: 'Auto roll correction' })
  assert.equal(await horizon.isChecked(), true)
  await horizon.click()
  assert.equal(await horizon.isChecked(), false)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tilto.receiver.v1')).levelHorizon), false)

  const stabilization = page.getByRole('switch', { name: 'Stabilization' })
  assert.equal(await stabilization.isChecked(), true)
  await stabilization.click()
  assert.equal(await stabilization.isChecked(), false)
  assert.equal(await page.locator('#filters').isHidden(), true)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tilto.receiver.v1')).steady), 'raw')
  await page.reload()
  assert.equal(await horizon.isChecked(), false)
  assert.equal(await stabilization.isChecked(), false)
  assert.equal(await page.locator('#filters').isHidden(), true)
  await stabilization.press('Space')
  assert.equal(await stabilization.isChecked(), true)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tilto.receiver.v1')).steady), 'steady')
  assert.equal(await page.locator('#filters').isVisible(), true)

  await page.locator('#settings').click()
  assert.equal(await page.locator('#options #check').count(), 0)
  assert.equal(await page.locator('#settingsBody > #updates:first-child #check').count(), 1)
  assert.equal(await page.locator('#settingsBody #export').isVisible(), true)
  assert.equal(await page.locator('#preferences > footer:last-child #save').evaluate(button => button.form.id), 'options')

  const centers = await page.locator('#cameraView input').evaluateAll(inputs => inputs.map(input => {
    const rect = input.getBoundingClientRect()
    return rect.y + rect.height / 2
  }))
  assert.equal(centers.length, 4)
  const pitch = centers[1] - centers[0]
  assert(pitch >= 30 && centers.every((y, i) => Math.abs(y - centers[0] - i * pitch) < 1))

  const footer = page.locator('.form-actions')
  const before = await footer.boundingBox()
  await page.locator('#settingsBody').evaluate(body => { body.scrollTop = body.scrollHeight })
  assert.deepEqual(await footer.boundingBox(), before)
  await change(false)

  await page.locator('#instruments').uncheck()
  await change(true)
  await page.locator('#instruments').check()
  await change(false)

  await page.locator('#server').fill(url)
  await change(true)
  assert.equal(await page.locator('#feed').inputValue(), url + '/updates/')
  await page.locator('#feed').fill(url + '/independent/')
  await page.locator('#server').fill('https://camera.example')
  const scroll = await page.locator('#settingsBody').evaluate(body => {
    body.scrollTop = body.scrollHeight
    return body.scrollTop
  })
  await checkPanelCollapse(page)
  assert(await page.locator('#preferences').isVisible())
  assert.equal(await page.locator('#settingsBody').evaluate(body => body.scrollTop), scroll)
  assert.equal(await page.locator('#server').inputValue(), 'https://camera.example')
  assert.equal(await page.locator('#feed').inputValue(), url + '/independent/')
  await change(true)
  await page.locator('#cancel').click()
  await page.locator('#settings').click()
  assert.equal(await page.locator('#settingsBody').evaluate(body => body.scrollTop), 0)
  assert.equal(await page.locator('#server').inputValue(), '')
  await change(false)

  await page.locator('#server').fill(url)
  await page.locator('#save').click()
  await page.waitForSelector('#update:visible')
  await page.locator('#settings').click()
  assert.equal(await page.locator('#feed').inputValue(), url + '/updates/')
  await change(false)
  await page.locator('#settings').click()
}

async function checkPairing(page, url) {
  const meeting = 'testing-room.' + 'v'.repeat(43)
  const server = Buffer.from(url).toString('base64url')
  const board = ['tilto1', server, 'testing-room', 'd'.repeat(43)].join('.')
  const grant = ['tilto-control1', server, 'another-room', 'o'.repeat(43)].join('.')

  const code = page.getByRole('textbox', { name: 'Control code' })
  assert(await code.isVisible())
  assert(await page.locator('#pairArm').isHidden())
  assert(await page.locator('#unpairArm').isHidden())
  await page.locator('#link').fill(meeting)
  await code.fill(board)
  await page.locator('#join').click()
  assert.match(await page.locator('#message').textContent(), /control code from the board app/)

  await code.fill(grant)
  await code.press('Enter')
  assert.match(await page.locator('#message').textContent(), /different meeting/)
  assert.equal(await page.locator('#connection').textContent(), 'Offline')
  await page.locator('#settings').click()
  await page.locator('#language').selectOption('ru')
  assert.equal(await page.locator('#updateStatus').textContent(), 'Доступна версия ' + nextVersion)
  await page.locator('#save').click()
  assert.equal(await page.locator('#message').textContent(), 'Код управления относится к другой встрече.')
  assert.equal(await page.locator('#link').inputValue(), meeting)
  assert.equal(await page.locator('#controlCode').inputValue(), grant)
  assert.equal(await page.locator('#update').getAttribute('title'), 'Установить версию ' + nextVersion)
  assert(await page.locator('#torque').isDisabled())
  assert(await page.evaluate(() => !JSON.stringify(localStorage).includes('testing-room')))
  await page.locator('#controlCode').clear()
  await page.locator('#link').clear()
}

async function armSide(page, side, visible = true) {
  const docked = visible && side === 'left'
  const parent = docked ? '#armLeft' : '#controls'
  const toggle = page.locator(parent + ' > #armView #toggleArmView')
  await toggle.waitFor({ state: 'visible' })
  assert.equal(await toggle.getAttribute('aria-expanded'), String(visible))
  assert.equal(await page.locator('#armHeading').innerText(), '3D view')
  assert.equal(await toggle.getAttribute('aria-label'), visible ? 'Hide 3D view' : 'Show 3D view')
  assert.equal(await page.locator('#armView').count(), 1)
  assert.equal(await page.locator('#armLeft').isVisible(), docked)
  for (const id of ['moveArmView', 'armViewport', 'armReadings']) {
    assert.equal(await page.locator('#' + id).isVisible(), visible, id)
  }

  const settings = await page.evaluate(() => JSON.parse(localStorage.getItem('tilto.receiver.v1')))
  assert.equal(settings.armSide, side)
  assert.equal(settings.armVisible, visible)

  if (!docked) {
    const order = '#controls > section:has(#device) + #armView + section:has(#returnHome)'
    assert.equal(await page.locator(order).count(), 1, 'Arm preview belongs between Arm and Motion')
  }

  if (!visible) {
    assert.equal(await page.locator('#armCanvas, #armSpace').count(), 0)
    return
  }

  await page.locator(parent + ' > #armView #armCanvas').scrollIntoViewIfNeeded()
  const canvas = page.locator(parent + ' > #armView #armCanvas[data-rendered="true"]')
  await canvas.waitFor({ state: 'visible', timeout: 10000 })
  const destination = side === 'left' ? 'right' : 'left'
  assert.equal(await page.locator('#moveArmView').getAttribute('aria-label'), 'Move 3D view to ' + destination + ' panel')
  assert(await page.locator('#armSpace').evaluate(c => c.width > 0 && c.height > 0))
}

async function toggleArmView(page, side, visible) {
  await page.locator('#toggleArmView').click()
  await armSide(page, side, visible)
}

async function moveArmView(page, side) {
  const view = await page.locator('#armView').elementHandle()
  await page.locator('#moveArmView').click()
  await armSide(page, side)
  assert(await view.evaluate(node => node === document.getElementById('armView')))
  await view.dispose()
}

async function checkArmView(page) {
  await armSide(page, 'right')
  const canvas = page.locator('#armCanvas')
  await canvas.scrollIntoViewIfNeeded()
  const snapshot = async () => {
    await page.mouse.move(0, 0)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    return canvas.screenshot({ animations: 'disabled' })
  }

  const before = await snapshot()
  const joints = page.locator('#joints output')
  const angles = await joints.allTextContents()
  const settings = await page.evaluate(() => localStorage.getItem('tilto.receiver.v1'))

  const { x, y, width, height } = await canvas.boundingBox()
  await page.mouse.move(x + width * 0.4, y + height * 0.5)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.7, y + height * 0.6, { steps: 8 })
  await page.mouse.up()
  const rotated = await snapshot()
  assert(!before.equals(rotated), 'Dragging should rotate the preview')
  assert.deepEqual(await joints.allTextContents(), angles)

  await page.locator('#armZoomIn').click()
  const enlarged = await snapshot()
  assert(!rotated.equals(enlarged), 'Zoom in should enlarge the arm')
  await page.locator('#armZoomOut').click()
  const reduced = await snapshot()
  assert(!enlarged.equals(reduced), 'Zoom out should reduce the arm')

  await canvas.hover()
  await page.mouse.wheel(0, -120)
  assert(!reduced.equals(await snapshot()), 'Wheel input should zoom the preview')
  await canvas.dblclick()
  assert(before.equals(await snapshot()), 'Double-click should reset both zoom and orbit')

  assert.deepEqual(await joints.allTextContents(), angles)
  assert.equal(await page.evaluate(() => localStorage.getItem('tilto.receiver.v1')), settings)
  assert(await page.locator('#torque').isDisabled())

  const flip = page.getByRole('switch', { name: 'Flipped phone' })
  assert.equal(await flip.getAttribute('aria-checked'), 'false')
  await flip.click()
  assert.equal(await flip.getAttribute('aria-checked'), 'true')
  assert(!before.equals(await snapshot()), 'Reversing the phone should turn its preview and camera cone')
  assert.deepEqual(await joints.allTextContents(), angles)
  await flip.click()
  assert(before.equals(await snapshot()), 'Restoring the mount should restore the original preview')
  await flip.click()

  await toggleArmView(page, 'right', false)
  await toggleArmView(page, 'right', true)
  await moveArmView(page, 'left')
  await checkPanelCollapse(page, true)
  await toggleArmView(page, 'left', false)
  await toggleArmView(page, 'left', true)
  await toggleArmView(page, 'left', false)
}

async function exercise(url, calls) {
  const { instance, page } = await start()

  try {
    await preferences(page, url)
    await checkArmView(page)
    await checkPairing(page, url)
    assert.deepEqual(calls, ['/updates/latest.json', '/updates/latest.json'])
    calls.length = 0

    const actual = await page.evaluate(async base => {
      const library = await import('/shared/meeting.js')
      const available = await window.tiltoDesktop.checkUpdate(base + '/updates/')
      const status = await fetch(base + '/test').then(response => response.text())

      return [location.origin, isSecureContext, typeof window.require, typeof window.process, typeof library.parseInvite, available.version, status]
    }, url)

    assert.deepEqual(actual, ['tilto://app', true, 'undefined', 'undefined', 'function', nextVersion, 'ready'])
    assert.equal(calls.length, 2)

    await instance.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (window, options) => {
        dialog.lastPrompt = options.message
        return { response: 1 }
      }
    })

    await page.locator('#update').click()
    await page.waitForFunction(() => !document.getElementById('update').disabled)
    assert.equal(await instance.evaluate(({ dialog }) => dialog.lastPrompt), 'Установить TILTO ' + nextVersion + '?')
    assert.equal(calls.length, 2)

    await instance.evaluate(({ dialog, app }) => {
      dialog.showMessageBox = async () => ({ response: 0 })

      // The test runner controls both application processes.
      const quit = app.quit
      app.relaunch = () => {}
      app.quit = () => { app.quit = quit }
    })

    assert.equal(await page.evaluate(() => window.tiltoDesktop.installUpdate()), true)
    assert.equal(calls.length, 3)
  } finally {
    await instance.close()
  }
}

async function verifyLaunch(url, side) {
  const { instance, page } = await start()

  try {
    assert.equal(await page.evaluate(() => window.tiltoDesktop.version), nextVersion)
    assert.equal(await page.locator('#flippedPhone').getAttribute('aria-checked'), 'true')
    assert.equal(await page.locator('#levelHorizon').getAttribute('aria-checked'), 'false')

    if (side === 'left') {
      assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
      assert.equal((await page.locator('#look').textContent()).trim(), 'Мышкой')
      await page.locator('#settings').click()
      assert.equal(await page.locator('#language').inputValue(), 'ru')
      await page.locator('#language').selectOption('en')
      await page.locator('#save').click()
    }

    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    const result = await page.evaluate(async () => (await fetch('/receiver/installed.json')).json())
    assert.deepEqual(result, { activated: true })
    if (side === 'left') {
      // The update starts hidden. Loading the model is deferred until the previous dock is restored.
      await armSide(page, side, false)
      const assets = (await page.requests()).map(request => new URL(request.url()).pathname)
      assert.deepEqual(assets.filter(path => /\/(arm-model\.js|vendor\/three\..*\.js|model\/arm\.json)$/.test(path)), [])
      await toggleArmView(page, side, true)
      await moveArmView(page, 'right')
    } else {
      await armSide(page, side)
    }

    await page.locator('#settings').click()
    assert.equal(await page.locator('#server').inputValue(), url)
    assert.equal(await page.locator('#feed').inputValue(), url + '/updates/')
    assert.equal(await page.locator('#save').isDisabled(), true)
  } finally {
    await instance.close()
  }
}

const server = createServer()

try {
  const { bytes, release } = await prepare()
  const calls = []
  let firstCheck = true

  server.on('request', (request, response) => {
    calls.push(request.url)
    response.setHeader('Access-Control-Allow-Origin', 'tilto://app')

    if (request.url === '/updates/latest.json' && firstCheck) {
      firstCheck = false
      return response.writeHead(503).end()
    }

    if (request.url === '/updates/latest.json') response.end(JSON.stringify(release))
    else if (request.url === '/updates/' + archiveName(release)) response.end(bytes)
    else if (request.url === '/test' && request.headers.origin === 'tilto://app') response.end('ready')
    else response.writeHead(404).end()
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const url = 'http://127.0.0.1:' + server.address().port
  await exercise(url, calls)
  await verifyLaunch(url, 'left')
  await verifyLaunch(url, 'right')

  console.log('PASS isolated renderer, arm preview, visibility and placement, loopback request, update cancellation, signed install, activation and persistence')
} finally {
  server.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
