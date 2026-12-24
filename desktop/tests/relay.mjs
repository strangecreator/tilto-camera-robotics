import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { createSocket } from 'node:dgram'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { execFileSync, spawn } from 'node:child_process'

import electron from 'electron'
import { chromium, _electron as desktop } from 'playwright-core'

import { armPose } from '../renderer/arm-pose.js'
import { checkSiteLanguage, checkMeetingLanguage } from './website.mjs'

const profile = await mkdtemp(join(tmpdir(), 'tilto-relay-'))
const binary = join(profile, process.platform === 'win32' ? 'relay.exe' : 'relay')
const loopback = '127.0.0.1'

async function localAddress() {
  const tcp = createServer()
  const udp = createSocket('udp4')

  tcp.listen(0, loopback)
  udp.bind(0, loopback)
  await Promise.all([once(tcp, 'listening'), once(udp, 'listening')])

  const address = { http: loopback + ':' + tcp.address().port, port: String(udp.address().port) }

  tcp.close()
  udp.close()

  return address
}

async function checkBrand(page, phone) {
  if (phone) {
    const logo = page.getByRole('img', { name: 'TILTO Camera Robotics' })
    assert.equal(await logo.isVisible(), true)
    assert.equal(await logo.getAttribute('src'), '/shared/brand/tilto-horizontal.svg?v=crystal')
    assert.equal(await page.locator('#placeholder svg').count(), 1)
  } else {
    assert.equal(await page.locator('aside img').count(), 0)
    assert.equal(await page.locator('#idle .emblem').isVisible(), true)
    assert.equal(await page.locator('#turn, #path, #response, [data-action=mark], [data-action=glide]').count(), 0)
    assert.equal(await page.getByText('Shortcuts', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Travel W' }).count(), 1)
    assert.equal(await page.locator('#speed').getAttribute('max'), '1')
  }

  for (const size of [16, 32]) {
    const icon = page.locator(`link[rel="icon"][sizes="${size}x${size}"]`)
    const width = await icon.evaluate(async link => {
      const image = new Image()

      image.src = link.href
      await image.decode()

      return image.naturalWidth
    })

    assert.equal(width, size)
  }

  await page.evaluate(() => Promise.all(Array.from(document.images, image => image.decode())))
}

async function startPhone(page, server) {
  // Keep the private invite in this test page instead of overwriting the user's clipboard.
  await page.addInitScript(() => {
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(...args) {
        super(...args)
        window.sender = this
      }
    }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.invitation = text } } })
  })

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        async request() {
          const lock = new EventTarget()
          lock.released = false
          lock.release = async () => {
            lock.released = true
            lock.dispatchEvent(new Event('release'))
          }
          window.screenLock = lock
          return lock
        }
      }
    })

    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    let cameraBlocked = true, micBlocked = true
    navigator.mediaDevices.getUserMedia = constraints => {
      if (constraints.video && cameraBlocked) {
        cameraBlocked = false
        return Promise.reject(new DOMException('Denied', 'NotAllowedError'))
      }
      if (constraints.audio && micBlocked) {
        micBlocked = false
        return Promise.reject(new DOMException('Denied', 'NotAllowedError'))
      }
      if (constraints.audio) {
        // A continuous tone makes audio assertions independent of the fake microphone's silent intervals.
        const context = new AudioContext()
        const tone = context.createOscillator()
        const output = context.createMediaStreamDestination()
        tone.connect(output)
        tone.start()
        return context.resume().then(() => output.stream)
      }
      return capture(constraints)
    }
  })

  await page.goto(server + '/meetings/')
  await checkBrand(page, true)
  assert.equal(await page.locator('details, [data-diagnostics], [data-copy=link], [data-copy=watch]').count(), 0)
  await page.locator('#start').click()
  await page.waitForSelector('#notice:visible')
  assert.match(await page.locator('#notice').textContent(), /^Camera access blocked/)
  await page.locator('#key').click()
  assert(await page.locator('#key').evaluate(input => document.activeElement === input))
  await page.locator('#start').click()
  await page.waitForSelector('#live', { timeout: 15000 })
  await checkMeetingLanguage(page)
  assert.match(await page.locator('#micNotice').textContent(), /^Microphone access blocked/)
  assert.equal(await page.locator('#mute').getAttribute('aria-label'), 'Retry microphone')
  const tools = await page.locator('#tools button').evaluateAll(buttons => buttons.map(button => ({
    icon: !!button.querySelector('svg'),
    text: button.textContent.trim(),
    square: button.offsetWidth === button.offsetHeight && button.offsetWidth >= 44,
    label: button.getAttribute('aria-label')
  })))
  assert.deepEqual(tools.map(item => item.label), ['Retry microphone', 'Turn camera off', 'Switch camera'])
  assert(tools.every(item => item.icon && !item.text && item.square))
  // A repeated status event must preserve the camera icon while the mic is off.
  for (let i = 0; i < 2; i++) {
    await page.locator('#local').dispatchEvent('playing')
    assert.equal(await page.locator('#videoToggle .slash').isVisible(), false)
    assert.equal(await page.locator('#mute .slash').isVisible(), true)
  }
  assert.equal(await page.locator('#live input[readonly]').count(), 2)

  async function copy(key) {
    const button = page.locator('#live [data-copy="' + key + '"]')
    await button.click()
    const value = await page.evaluate(() => window.invitation)
    assert(value && value === await button.locator('..').locator('input').inputValue())
    return value
  }

  return { code: await copy('code'), device: await copy('device') }
}

async function checkVideoToggle(page, phone) {
  const button = phone.locator('#videoToggle')
  await phone.evaluate(() => {
    const local = document.querySelector('#local')
    const camera = local.srcObject.getVideoTracks()[0]
    window.beforeOff = { camera, audio: local.srcObject.getAudioTracks()[0], peer: window.sender }
  })
  const received = () => page.evaluate(async () => {
    const report = [...(await window.activePeer.getStats()).values()]
    return report.find(item => item.type === 'inbound-rtp' && item.kind === 'audio')?.totalSamplesReceived
  })
  await page.evaluate(() => { window.beforeOff = window.activePeer })
  await button.click()
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Camera off')
  assert(await page.locator('#returnHome').isDisabled())
  assert(await page.locator('#idle').isVisible())
  assert(await phone.locator('#placeholder').isVisible())
  assert(await phone.locator('#videoToggle.off').isVisible())
  assert(await phone.locator('#flip').isDisabled())
  assert.equal(await button.getAttribute('aria-label'), 'Turn camera on')
  assert(await phone.evaluate(() => {
    const { camera, audio, peer } = window.beforeOff
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    return camera.readyState === 'ended' && audio.readyState === 'live' && peer.getSenders().some(s => s.track === audio)
  }))

  // Longer than the normal stall timeout. Intentional camera-off keeps audio and the same peer.
  const before = await received()
  await pause(5400)
  assert((await received()) > before)
  assert(await phone.evaluate(() => !document.querySelector('#local').srcObject))
  assert.equal(await page.locator('#connection').textContent(), 'Camera off')
  await button.click()
  await phone.waitForFunction(() => document.querySelector('#status').textContent === 'Live')
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Live')
  assert(await page.evaluate(() => window.activePeer === window.beforeOff))
  assert(await phone.evaluate(() => {
    const { audio, peer } = window.beforeOff
    const stream = document.querySelector('#local').srcObject
    return stream.getVideoTracks()[0].readyState === 'live' && stream.getAudioTracks()[0] === audio && window.sender === peer
  }))
  assert(await page.locator('#returnHome').isDisabled())
  assert(await phone.locator('#flip').isEnabled())
  assert.equal(await button.getAttribute('aria-label'), 'Turn camera off')
}

async function checkAudioJoin(page, phone, invite, control) {
  const button = phone.locator('#videoToggle')
  await button.click()
  await phone.waitForSelector('#videoToggle.off:enabled')

  async function joinWithAudio() {
    await page.locator('#link').fill(invite)
    await page.locator('#controlCode').fill(control)
    await page.locator('#join').click()
    await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Camera off')
    await page.waitForFunction(() => window.activePeer.connectionState === 'connected')
    const audio = () => page.evaluate(async () => {
      const video = document.querySelector('#video')
      const stats = [...(await window.activePeer.getStats()).values()]
      const track = stats.find(item => item.type === 'inbound-rtp' && item.kind === 'audio')
      return {
        playing: !video.muted && !video.paused,
        time: video.currentTime,
        samples: track?.totalSamplesReceived ?? 0,
        energy: track?.totalAudioEnergy ?? 0
      }
    })
    const start = await audio()
    await pause(1800)
    const end = await audio()
    assert(end.playing && end.time > start.time, 'The receiver must play audio before the first video frame')
    assert(end.samples > start.samples && end.energy > start.energy, 'The receiver must hear the generated tone')
    assert.equal(await page.locator('#connection').textContent(), 'Camera off')
    assert(await page.locator('#returnHome').isDisabled())
    assert(await phone.locator('#flip').isDisabled())
  }

  await joinWithAudio()
  await page.evaluate(() => { window.audioPeer = window.activePeer })
  await button.click()
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Live')
  assert(await page.evaluate(() => window.activePeer === window.audioPeer))
  await page.locator('#leave').click()

  // A new publisher may have no video codec yet. Keep the meeting audio-only until the user taps the camera.
  await button.click()
  await phone.waitForSelector('#videoToggle.off:enabled')
  await phone.evaluate(() => {
    window.sender.close()
    window.sender.dispatchEvent(new Event('connectionstatechange'))
  })
  await phone.waitForSelector('#videoToggle.off:enabled')
  assert.equal(await phone.locator('#status').textContent(), 'Camera off')
  await joinWithAudio()
  await button.click()
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Live')
  await page.waitForFunction(() => document.querySelector('#device').textContent === 'Simulated')
  await phone.locator('#flip').click()
  await phone.waitForFunction(() => document.querySelector('#status').textContent === 'Live')
  await page.locator('#leave').click()
}

async function checkWake(phone) {
  await phone.locator('#mute').click()
  await phone.evaluate(async () => {
    const local = document.querySelector('#local')
    const camera = local.srcObject.getVideoTracks()[0]
    window.beforeSleep = {
      camera, mic: local.srcObject.getAudioTracks()[0], peer: window.sender, lock: window.screenLock,
      code: document.querySelector('#meetingCode').value
    }
    function background(hidden) {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }

    background(true)
    await window.screenLock.release()
    camera.stop()
    camera.dispatchEvent(new Event('ended'))
    background(false)
  })

  await phone.waitForFunction(() => {
    const stream = document.querySelector('#local').srcObject
    const { camera, mic, peer, lock, code } = window.beforeSleep
    const next = stream.getVideoTracks()[0]

    return window.screenLock !== lock && !window.screenLock.released && peer === window.sender &&
      next !== camera && next.readyState === 'live' && peer.getSenders().some(sender => sender.track === next) &&
      stream.getAudioTracks()[0] === mic && !mic.enabled && code === document.querySelector('#meetingCode').value &&
      document.querySelector('#status').textContent === 'Live'
  }, null, { timeout: 9500 })
}

async function checkSparseVideo(page) {
  await page.waitForFunction(() => window.sparseFrames.length >= 3)
  const frames = await page.evaluate(() => {
    window.sparse = false
    return window.sparseFrames
  })

  for (const frame of frames) {
    assert.equal(frame.live, false)
    assert.equal(frame.drive, false)
    assert.equal(frame.idle, false)
    assert.equal(frame.samePeer, true)
  }
  assert(frames.slice(1).every(frame => frame.warned))
  assert.match(await page.locator('#videoHint').textContent(), /phone.*preview/)
}

async function checkTorquePermission(page) {
  const start = await page.evaluate(() => {
    const socket = window.controlSocket
    const deliver = socket.onmessage
    socket.onmessage = event => {
      const state = JSON.parse(event.data)
      if (state.type !== 'state') return deliver(event)
      if (!state.simulated) throw Error('Expected simulated torque feedback')
      state.canRelease = false
      deliver({ data: JSON.stringify(state) })
    }
    window.restorePermission = () => { socket.onmessage = deliver }
    return window.sent.length
  })

  await page.waitForSelector('#releaseLock:visible')
  assert(await page.locator('#torque').isDisabled())
  assert(await page.locator('#stop').isEnabled())
  await page.locator('#releaseLock').click()
  assert.match(await page.locator('#releaseHelp p').innerText(), /Allow remote torque release/)
  await page.evaluate(() => window.restorePermission())
  await page.waitForSelector('#releaseHelp', { state: 'hidden' })
  assert(await page.locator('#torque').isEnabled())

  await page.locator('#torque').click()
  await page.locator('#back').click()
  assert.equal(await page.evaluate(n => window.sent.slice(n).some(i => i.action === 'release'), start), false)
  await page.waitForSelector('#enable:visible')
  await page.locator('#torque').click()
  await page.locator('#yes').click()
  await page.waitForSelector('#torque[aria-checked=false]')
  await page.locator('#torque').click()
  await page.waitForSelector('#returnHome:enabled')
  console.log('PASS locked torque explanation, delegated release, cancellation and reacquisition')
}

async function checkOrbit(page) {
  const canvas = page.locator('#armCanvas')
  await canvas.scrollIntoViewIfNeeded()
  await page.waitForSelector('#armCanvas[data-rendered="true"]')
  await page.waitForSelector('#returnHome:enabled')
  await page.evaluate(() => {
    window.controlSocket.addEventListener('message', event => {
      const state = JSON.parse(event.data)
      if (state.type === 'state') window.armFrame = state
    })
  })
  await page.waitForFunction(() => window.armFrame?.active && window.armFrame.simulated)

  const { x, y, width, height } = await canvas.boundingBox()
  const start = await page.evaluate(() => window.sent.length)
  await page.mouse.move(x + width * 0.4, y + height * 0.5)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.7, y + height * 0.6, { steps: 8 })
  await page.mouse.up()

  const zoom = await page.locator('#resolution').textContent()
  await page.mouse.wheel(0, -120)
  await page.locator('#armZoomIn').click()
  await page.locator('#toggleArmView').click()
  assert.equal(await canvas.count(), 0)
  await page.locator('#toggleArmView').click()
  await page.waitForSelector('#armCanvas[data-rendered="true"]')
  await page.waitForFunction(() => document.querySelector('#armSource').textContent === 'Simulated')
  assert.equal((await page.locator('#resolution').textContent()).split('·').at(-1), zoom.split('·').at(-1))

  // Include the first heartbeat after pointer release, when buffered mouse deltas would be sent.
  const end = await page.evaluate(() => window.sent.length)
  await page.waitForFunction(n => window.sent.length > n, end)
  const inputs = await page.evaluate(n => window.sent.slice(n), start)
  assert(inputs.every(p => !p.keys.length && p.dx === 0 && p.dy === 0 && !p.joint && !p.action && !p.look))
  assert(await page.locator('#returnHome').isEnabled())
}

async function checkCollapsedControls(page) {
  const start = await page.evaluate(() => window.sent.length)
  await page.keyboard.down('KeyA')
  await page.locator('#hidePanel').click()
  await page.waitForSelector('#showPanel:visible')
  const end = await page.evaluate(() => window.sent.length)
  await page.waitForFunction(n => window.sent.length >= n + 2, end)
  await page.keyboard.up('KeyA')

  const inputs = await page.evaluate(n => window.sent.slice(n), start)
  const hold = inputs.findIndex(input => input.action === 'hold')
  assert(hold > 0 && inputs.slice(0, hold).some(input => input.keys.includes('KeyA')))
  assert(inputs.slice(hold).every(input => !input.keys.length && !input.dx && !input.dy))
  await page.waitForFunction(() => {
    const stage = document.querySelector('#stage')
    const video = document.querySelector('#video')
    const fit = Math.min(stage.clientWidth, stage.clientHeight * video.videoWidth / video.videoHeight)
    return Math.abs(document.querySelector('#frame').clientWidth - fit) < 1
  })
  const stop = await page.locator('#stop').boundingBox()
  const readout = await page.locator('#location').boundingBox()
  assert(stop && readout && readout.x + readout.width < stop.x)

  await page.keyboard.down('KeyD')
  await page.waitForFunction(n => window.sent.slice(n).some(input => input.keys.includes('KeyD')), end)
  await page.keyboard.up('KeyD')
  assert(await page.locator('#rightPanel').isHidden())
  await page.locator('#stop').click()
  await page.waitForFunction(() => !window.armFrame.active)
  if (await page.locator('#showPanel').isVisible()) await page.locator('#showPanel').click()
}

async function checkHorizonSwitch(page, home) {
  const horizon = page.getByRole('switch', { name: 'Auto roll correction' })
  assert(await horizon.isEnabled())
  assert(await horizon.isChecked())
  assert(await page.evaluate(() => window.sent.every(input => input.levelHorizon === true)))

  const left = page.getByRole('button', { name: 'Roll ←' })
  const right = page.getByRole('button', { name: 'Roll →' })
  assert(await left.isDisabled())
  assert(await right.isDisabled())
  const start = await page.evaluate(() => window.sent.length)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.down('KeyA')
  await page.waitForFunction(() => window.armFrame.delta[0] < -2)
  await horizon.click()
  const end = await page.evaluate(() => window.sent.length)
  await page.waitForFunction(n => window.sent.length >= n + 2, end)
  await page.keyboard.up('KeyA')

  const inputs = await page.evaluate(n => window.sent.slice(n), start)
  const hold = inputs.findIndex(input => input.action === 'hold')
  assert(hold > 0)
  assert(inputs.every(input => !input.keys.some(key => key === 'ArrowLeft' || key === 'ArrowRight')))
  assert(inputs.slice(hold).every(input => input.levelHorizon === false && !input.keys.length && !input.dx && !input.dy))
  assert.equal(await horizon.isChecked(), false)
  assert(await left.isEnabled())
  assert(await right.isEnabled())
  await page.keyboard.down('ArrowLeft')
  await page.waitForFunction(n => window.sent.slice(n).some(input => input.keys.includes('ArrowLeft')), end)
  await horizon.click()
  await page.keyboard.up('ArrowLeft')
  assert(await horizon.isChecked())
  assert(await left.isDisabled())
  assert(await right.isDisabled())
  await page.locator('#returnHome').click()
  await page.waitForFunction(old => document.querySelector('#location').textContent === old, home)
}

async function checkLook(page, flipped) {
  // Simulate pointer capture without taking over the desktop pointer.
  await page.evaluate(() => {
    const stage = document.querySelector('#stage')
    stage.requestPointerLock = async () => {
      Object.defineProperty(document, 'pointerLockElement', { value: stage, configurable: true })
      document.dispatchEvent(new Event('pointerlockchange'))
    }
  })

  await page.locator('#look').click()
  await page.waitForSelector('#look[aria-pressed="true"]')

  for (const dy of [-40, 80]) {
    const start = await page.evaluate(movementY => {
      const state = { joints: window.armFrame.joints, count: window.sent.length }
      document.dispatchEvent(new MouseEvent('mousemove', { movementY }))
      return state
    }, dy)

    await page.waitForFunction(({ count }) => window.sent.slice(count).some(input => input.look && input.dy), start)
    const input = await page.evaluate(n => window.sent.slice(n).find(input => input.look && input.dy), start.count)
    assert.equal(Math.sign(input.dy), flipped ? -Math.sign(dy) : Math.sign(dy))

    // Measure against the mounted lens's up vector, independently of the Board's tilt convention.
    const before = armPose(start.joints, flipped)
    await page.waitForFunction(({ count }) => window.sent.length >= count + 10, start)
    const result = await page.evaluate(() => ({
      joints: window.armFrame.joints,
      tilt: window.armFrame.tilt,
      display: document.querySelector('#tilt').textContent,
      scale: document.querySelector('#pitchScale').lastElementChild.textContent
    }))
    const after = armPose(result.joints, flipped)
    const rise = after.forward.reduce((sum, f, i) => sum + (f - before.forward[i]) * before.up[i], 0)
    assert.ok(-Math.sign(dy) * rise > Math.sin(Math.PI / 180), 'The lens must aim in the direction of the mouse')
    const expected = (flipped ? -result.tilt : result.tilt).toFixed(1).replace('-', '−') + '°'
    assert.equal(result.display, expected)
    assert.equal(result.scale, expected + ' ▸')
  }

  await page.evaluate(() => {
    delete document.querySelector('#stage').requestPointerLock
    delete document.pointerLockElement
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  await page.waitForFunction(() => !window.armFrame.active)
  await page.locator('#enable').click()
  await page.waitForSelector('#returnHome:enabled')
  console.log('PASS Mouse aims up and down and stops on pointer unlock, flipped:', flipped)
}

async function checkMotionBanks(page, flipped) {
  const button = name => page.getByRole('button', { name, exact: true })
  const atHome = () => page.waitForFunction(() => window.armFrame.active && !window.armFrame.moving &&
    window.armFrame.joints.every((v, i) => Math.abs(v - [0, -21, -39, 60, 0, 0][i]) < 1e-6))
  const range = (input, value) => input.evaluate((el, v) => {
    el.value = v
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
  assert.equal(await page.locator('#flippedPhone').isChecked(), flipped)
  assert(await page.evaluate(() => window.armFrame.simulated))
  await page.locator('#returnHome').click()
  await atHome()
  await checkLook(page, flipped)
  await page.keyboard.press('KeyR')
  await atHome()

  const horizon = page.locator('#levelHorizon')
  assert(await horizon.isChecked())
  for (const dir of ['←', '→']) assert(await button('Roll ' + dir).isDisabled())
  await horizon.click()
  const start = await page.evaluate(() => window.sent.length)
  for (const [label, normal, reverse] of [
    ['Travel S', 'KeyS', 'KeyW'], ['Travel W', 'KeyW', 'KeyS'],
    ['Slide A', 'KeyA', 'KeyD'], ['Slide D', 'KeyD', 'KeyA'],
    ['Lift ⇧S', 'ShiftLeft KeyS'], ['Lift ⇧W', 'ShiftLeft KeyW'],
    ['Roll ←', 'ArrowLeft', 'ArrowRight'], ['Roll →', 'ArrowRight', 'ArrowLeft'],
    ['Pan ←', 'PanLeft'], ['Pan →', 'PanRight'],
    ['Tilt ↓', 'TiltDown', 'TiltUp'], ['Tilt ↑', 'TiltUp', 'TiltDown']
  ]) {
    const expected = flipped && reverse ? reverse : normal
    const offset = await page.evaluate(() => window.sent.length)
    await button(label).click()
    const packet = await page.evaluate(n => window.sent.slice(n).find(p => p.keys.length), offset)
    assert.deepEqual(packet.keys, expected.split(' '), label)
    assert.equal(packet.flippedPhone, flipped)
    if (/^(Key|Arrow|Shift)/.test(normal)) {
      const count = await page.evaluate(() => window.sent.length)
      const chord = normal.split(' ')
      for (const key of chord) await page.keyboard.down(key)
      for (const key of chord.reverse()) await page.keyboard.up(key)
      assert(await page.evaluate(([n, keys]) => window.sent.slice(n).some(p => p.keys.join(' ') === keys), [count, expected]), label)
    }
  }
  await button('Hold').click()
  assert(await page.evaluate(n => window.sent.slice(n).some(p => p.action === 'hold'), start))
  await horizon.click()
  await page.locator('#returnHome').click()
  await atHome()

  await range(page.locator('#speed'), 0.1)
  await page.waitForFunction(() => window.sent.at(-1).speed === 0.1)
  await range(page.locator('#speed'), 1)
  await page.waitForFunction(() => window.sent.at(-1).speed === 1)
  await page.locator('#motors summary').click()
  const sliders = page.locator('#joints input')
  for (const [axis, angle] of [2, -23, -37, 58, 2, -2].entries()) {
    await range(sliders.nth(axis), angle)
    await page.waitForFunction(([i, target]) => Math.abs(window.armFrame.joints[i] - target) < 1e-6, [axis, angle])
  }
  await page.locator('#motors summary').click()
  await page.keyboard.press('KeyR')
  await atHome()

  const zoom = factor => page.waitForFunction(v => document.querySelector('#resolution').textContent.endsWith(v + '×'), factor)
  await button('Zoom +').click()
  await zoom('1.12')
  await button('Zoom −').click()
  await zoom('1.00')
  await page.keyboard.press('Equal')
  await zoom('1.08')
  await page.keyboard.press('Minus')
  await zoom('1.00')
  await page.locator('#stage').hover()
  await page.mouse.wheel(0, -100)
  await zoom('1.22')
  await page.mouse.wheel(0, 100)
  await zoom('1.00')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !window.armFrame.active && window.armFrame.engaged === 6)
  await page.locator('#enable').click()
  await page.waitForSelector('#returnHome:enabled')
  console.log('PASS motion buttons, keyboard, speed, joints, zoom, Hold, Return, Esc and Acquire, flipped:', flipped)
}

async function checkFlippedPhone(page, home) {
  const flip = page.getByRole('switch', { name: 'Flipped phone' })
  await checkMotionBanks(page, false)
  await flip.click()
  await checkTorquePermission(page)
  await checkMotionBanks(page, true)
  const start = await page.evaluate(() => window.sent.length)
  await page.keyboard.down('KeyA')
  await page.waitForFunction(() => window.armFrame.delta[0] > 2)
  await checkArmPosition(page, true)

  // Changing the mount mid-slide must wait for a fresh key press before moving again.
  await flip.click()
  const end = await page.evaluate(() => window.sent.length)
  await page.waitForFunction(n => window.sent.length >= n + 2, end)
  await page.keyboard.up('KeyA')
  const inputs = await page.evaluate(n => window.sent.slice(n), start)
  const hold = inputs.findIndex(input => input.action === 'hold')
  assert(hold > 0)
  assert(inputs.slice(0, hold).some(input => input.keys.includes('KeyD')))
  assert(inputs.slice(hold).every(input => !input.keys.length && !input.dx && !input.dy))
  assert(await page.locator('#returnHome').isEnabled())

  await flip.click()
  await page.getByRole('button', { name: 'Tilt ↑' }).click()
  assert(await page.evaluate(() => window.sent.some(input => input.keys.includes('TiltDown'))))
  const { x, y, width, height } = await page.locator('#stage').boundingBox()
  const startX = x + width / 2
  const startY = y + height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 8, startY + 6)
  await page.mouse.up()
  await page.waitForFunction(n => window.sent.slice(n).some(input => input.dx > 0 && input.dy < 0), end)
  await flip.click()
  await page.locator('#returnHome').click()
  await page.waitForFunction(old => document.querySelector('#location').textContent === old, home)
}

async function checkArmPosition(page, moved) {
  // Sample the frame and displayed coordinates together while the arm is still moving.
  const pose = await page.evaluate(() => {
    const text = id => document.getElementById(id).textContent
    return {
      source: text('armSource'),
      delta: ['armX', 'armY', 'armZ'].map(text),
      height: document.querySelector('#armHeight span').textContent,
      gap: text('armGap'),
      frame: window.armFrame
    }
  })

  assert.equal(pose.source, 'Simulated')
  assert.equal(pose.frame.active, true)
  assert.deepEqual(pose.delta, pose.frame.delta.map(value => String(Math.round(value)).replace('-', '−')))
  assert.equal(pose.height, '◂ ' + Math.round(pose.frame.height) + ' mm')
  assert.match(pose.gap, /^-?\d+$/)
  if (moved) assert(Number(pose.delta[0]) > 0)
  else assert.deepEqual(pose.delta, ['0', '0', '0'])
}

async function checkControlGaps(page) {
  const start = await page.evaluate(() => {
    const socket = window.controlSocket
    const deliver = socket.onmessage
    socket.onmessage = event => {
      if (!window.dropStates || JSON.parse(event.data).type !== 'state') deliver.call(socket, event)
    }
    window.dropStates = true
    return window.sent.length
  })

  // Keep the picture live and interrupt each direction independently.
  await pause(943)
  assert(await page.locator('#returnHome').isDisabled())
  assert(await page.locator('#stop').isEnabled())
  assert(await page.locator('#enable').isHidden())
  await page.evaluate(() => { window.dropStates = false })
  await page.waitForSelector('#returnHome:enabled', { timeout: 3000 })

  await page.evaluate(() => { window.dropInputs = true })
  await page.keyboard.down('KeyW')
  await page.waitForFunction(() => window.armFrame.inputHeld)
  assert(await page.locator('#returnHome').isDisabled())
  const resume = await page.evaluate(() => {
    window.dropInputs = false
    return window.sent.length
  })
  await page.waitForSelector('#returnHome:enabled', { timeout: 3000 })
  await page.waitForFunction(index => window.sent.length >= index + 3, resume)
  await page.keyboard.up('KeyW')
  assert(await page.evaluate(index => window.sent.slice(index).every(input => !input.action), start))
  assert(await page.evaluate(index => window.sent.slice(index).every(input => !input.keys.length), resume))

  await page.evaluate(() => { window.dropInputs = true })
  await page.waitForFunction(() => window.armFrame.signalExpired, null, { timeout: 3000 })
  await page.evaluate(() => { window.dropInputs = false })
  assert(await page.locator('#returnHome').isDisabled())
  assert.equal(await page.locator('#torque').getAttribute('aria-checked'), 'true')
  await page.locator('#enable').click()
  await page.waitForSelector('#returnHome:enabled')
  console.log('PASS short control gaps recover without replay and long gaps require Acquire')
}

async function exercise(page, invite, phone, server, control) {
  page.setDefaultTimeout(10000)
  await page.waitForLoadState('load')
  await page.evaluate(() => {
    // Keep WebRTC connected but present just one frame per second, including on initial join.
    const video = document.querySelector('#video')
    const request = video.requestVideoFrameCallback.bind(video)
    window.sparse = true
    window.sparseFrames = []
    let last = -Infinity, firstPeer

    video.requestVideoFrameCallback = callback => {
      function present(now, metadata) {
        if (window.sparse && now - last < 1000) return request(present)
        last = now
        firstPeer ??= window.activePeer
        callback(now, metadata)

        if (window.sparse && window.activePeer.connectionState === 'connected') {
          window.sparseFrames.push({
            live: document.querySelector('#connection').textContent === 'Live',
            drive: !document.querySelector('#returnHome').disabled || !document.querySelector('#torque').disabled,
            idle: !document.querySelector('#idle').hidden,
            warned: !document.querySelector('#videoNotice').hidden,
            samePeer: firstPeer === window.activePeer
          })
        }
      }

      return request(present)
    }

    window.sent = []
    const send = WebSocket.prototype.send

    WebSocket.prototype.send = function (data) {
      const packet = JSON.parse(data)
      if (packet.type === 'input') {
        window.sent.push(packet)
        window.controlSocket = this
        if (window.dropInputs && !packet.action) return
      }
      send.call(this, data)
    }

    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(...args) {
        super(...args)
        window.activePeer = this
      }
    }
  })

  await checkBrand(page)
  await page.locator('#settings').click()
  await page.locator('#server').fill(server)
  await page.locator('#save').click()
  await page.locator('#link').fill(invite)
  await page.locator('#controlCode').fill(control)
  await page.locator('#join').click()
  await checkSparseVideo(page)
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Live')
  await page.waitForFunction(() => document.querySelector('#device').textContent === 'Simulated')
  assert.equal(await page.locator('#videoNotice').isVisible(), false)

  await phone.evaluate(() => { window.videoPeer = window.sender })
  await phone.locator('#mute').click()
  await phone.waitForFunction(() => document.querySelector('#mute').title === 'Mute microphone')
  assert(await phone.evaluate(() => window.sender === window.videoPeer))
  assert.equal(await phone.locator('#micNotice').textContent(), '')
  await phone.locator('#mute').click()
  assert(await phone.locator('#mute.off svg').isVisible())
  await phone.locator('#mute').click()
  assert.equal(await phone.locator('#mute.off').count(), 0)

  await page.waitForFunction(async () => {
    const stats = await window.activePeer.getStats()
    const received = [...stats.values()].filter(item => item.type === 'inbound-rtp')

    return received.some(item => item.kind === 'video' && item.framesDecoded > 3) &&
      received.some(item => item.kind === 'audio' && item.totalSamplesReceived > 0 && item.totalAudioEnergy > 0)
  })

  assert.equal(await page.locator('#idle .emblem').isVisible(), false)

  const peer = await page.evaluateHandle(() => window.activePeer)
  const id = await page.locator('#id').textContent()

  for (const [language, connection, device, label] of [['ru', 'В эфире', 'Симуляция', 'Мышкой'], ['en', 'Live', 'Simulated', 'Mouse']]) {
    await page.locator('#settings').click()
    await page.locator('#language').selectOption(language)
    await page.locator('#save').click()

    assert(await peer.evaluate(original => original === window.activePeer && original.connectionState === 'connected'))
    assert.equal(await page.locator('#id').textContent(), id)
    assert.equal(await page.locator('#connection').textContent(), connection)
    assert.equal(await page.locator('#device').textContent(), device)
    assert.equal((await page.locator('#look').textContent()).trim(), label)
    assert(await page.locator('#unpairArm').isVisible())
  }

  await peer.dispose()
  console.log('PASS Receiver keeps its live peer and paired Board across language changes')
  await page.locator('#torque').click()
  await page.waitForFunction(() => document.querySelector('#torque').getAttribute('aria-checked') === 'true')

  await checkTorquePermission(page)
  await checkOrbit(page)
  await checkControlGaps(page)
  await checkArmPosition(page, false)
  const before = await page.locator('#location').textContent()

  await page.keyboard.down('KeyD')
  await page.waitForFunction(old => window.armFrame.delta[0] > 2 && document.querySelector('#location').textContent !== old, before)
  await page.keyboard.up('KeyD')
  await checkArmPosition(page, true)
  await page.locator('#returnHome').click()
  await page.waitForFunction(() => window.sent.some(input => input.action === 'reset'))
  await page.waitForFunction(old => document.querySelector('#location').textContent === old, before)
  await checkArmPosition(page, false)
  await checkHorizonSwitch(page, before)
  await checkFlippedPhone(page, before)
  await checkCollapsedControls(page)
  assert(await page.evaluate(() => window.sent.every(input => input.speed <= 1 && input.path === 'best' && input.smooth)))
  await page.waitForFunction(() => document.querySelector('#stop').disabled)
  assert.equal(await page.locator('#torque').getAttribute('aria-checked'), 'true')

  // Drop only the receiver, then lose the publisher. Both must recover in the same meeting.
  const meeting = await page.locator('#id').textContent()
  const restored = async () => {
    await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Live', null, { timeout: 35000 })
    await page.waitForFunction(() => document.querySelector('#device').textContent === 'Simulated')
    assert.equal(await page.locator('#id').textContent(), meeting)
    assert.equal(await page.locator('#returnHome').isDisabled(), true)
    assert.equal(await page.locator('#enable').isEnabled(), true)
    assert.equal(await page.locator('#audio').textContent(), 'Unmute')
  }
  await page.locator('#audio').click()
  await page.locator('#enable').click()
  await page.waitForSelector('#returnHome:enabled')

  await checkVideoToggle(page, phone)
  await restored()
  await page.locator('#enable').click()
  await page.waitForSelector('#returnHome:enabled')

  // Rate drops during active control must stop motion once and require a new acquisition.
  await page.evaluate(() => {
    window.sparseFrames = []
    window.sparse = true
  })
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Paused')
  await checkSparseVideo(page)
  await restored()
  assert.equal(await page.locator('#videoNotice').isVisible(), false)
  await page.locator('#enable').click()
  await page.waitForSelector('#returnHome:enabled')

  await page.evaluate(() => {
    window.activePeer.close()
    window.activePeer.dispatchEvent(new Event('connectionstatechange'))
  })
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Reconnecting')
  await restored()
  assert.equal(await phone.locator('#status').textContent(), 'Live')

  // A stalled picture can also occur while both peers still report connected.
  await page.evaluate(() => document.querySelector('#video').pause())
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Paused')
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Reconnecting')
  await restored()

  await page.waitForFunction(() => window.controlSocket.readyState === WebSocket.OPEN)
  await page.evaluate(() => {
    window.controlSocket.dispatchEvent(new CloseEvent('close', { code: 1006 }))
    window.controlSocket.close()
  })
  await page.waitForFunction(() => document.querySelector('#device').textContent !== 'Simulated')
  await restored()

  await phone.evaluate(() => {
    window.sender.close()
    window.sender.dispatchEvent(new Event('connectionstatechange'))
  })
  await page.waitForFunction(() => document.querySelector('#connection').textContent !== 'Live')
  await restored()
  assert.equal(await phone.locator('#status').textContent(), 'Live')

  // Leaving during the retry delay must cancel the pending attempt.
  await page.evaluate(() => {
    window.activePeer.close()
    window.activePeer.dispatchEvent(new Event('connectionstatechange'))
  })
  await page.locator('#leave').click()
  await pause(900)
  assert.equal(await page.evaluate(() => window.activePeer.connectionState), 'closed')
  assert.equal(await page.locator('#connection').textContent(), 'Offline')
}

let relay, gateway, camera, receiver

async function startBoard(device) {
  gateway = spawn(process.execPath, ['gateway.mjs', '--simulate'], {
    cwd: '../controller', stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, TILTO_BOARD_CODE: device, TILTO_DEVICE_URL: '' }
  })

  const [grant] = await once(gateway, 'message', { signal: AbortSignal.timeout(10000) })
  assert.equal(grant.type, 'paired')
  assert(grant.code.startsWith('tilto-control1.'))
  return grant.code
}

async function checkPairing(page, code, device, control) {
  const field = page.locator('#controlCode')
  const paired = () => page.waitForFunction(() => document.querySelector('#device').textContent === 'Simulated')
  const pair = async value => {
    await field.fill(value)
    await page.locator('#pairArm').click()
  }

  // Even a legacy invitation carrying a valid operator token can only join video.
  let sockets = 0
  const count = () => sockets++
  page.on('websocket', count)
  await page.locator('#link').fill(code + '.' + control.split('.').at(-1))
  await page.locator('#join').click()
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'Live')
  await page.evaluate(() => { window.pairingPeer = window.activePeer })
  page.off('websocket', count)
  assert.equal(sockets, 0)
  assert(await page.locator('#torque').isDisabled())

  await pair(control)
  await paired()
  gateway.kill()
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('Board disconnected'))
  assert(await page.locator('#torque').isDisabled())

  const next = await startBoard(device)
  assert(next !== control)
  await pair(control)
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('expired'))
  await pair(next)
  await paired()
  assert(await page.evaluate(() => window.activePeer === window.pairingPeer))

  await page.locator('#unpairArm').click()
  assert.equal(await page.locator('#device').textContent(), 'Unpaired')
  assert.equal(await page.locator('#armSource').textContent(), 'Preview')
  assert(await page.locator('#torque').isDisabled())
  assert(await field.isVisible())
  assert.equal(await page.locator('#connection').textContent(), 'Live')
  await page.locator('#leave').click()
  assert.equal(await field.inputValue(), '')
  assert.equal(await page.locator('#link').inputValue(), '')
  console.log('PASS video-only join, board grant rotation, re-pair and unpair without interrupting video')
  return next
}

try {
  execFileSync('go', ['build', '-o', binary, '.'], { cwd: '../server' })

  const { http, port } = await localAddress()
  const url = 'http://' + http
  const env = {
    ...process.env, TILTO_HTTP: http, TILTO_DEV: '1', TILTO_UDP_PORT: port, TILTO_TCP_PORT: '',
    TILTO_PUBLIC_IP: '', TILTO_CREATOR_KEY: '', TILTO_ROOT: '..', TILTO_UPDATES: ''
  }

  relay = spawn(binary, [], { cwd: '../server', env, stdio: 'inherit' })

  for (let attempt = 0; attempt < 80; attempt++) {
    if (await fetch(url + '/healthz').then(response => response.ok).catch(() => false)) break
    await pause(100)
  }

  camera = await chromium.launch({
    channel: 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']
  })

  await checkSiteLanguage(camera, url)
  const phone = await camera.newPage({ locale: 'en-US', viewport: { width: 393, height: 724 } })
  const { code, device } = await startPhone(phone, url)

  const control = await startBoard(device)
  assert.equal(code.split('.').length, 2)

  const executable = process.env.TILTO_TEST_BINARY
  const args = ['--lang=en-US', '--mute-audio', '--user-data-dir=' + join(profile, 'settings')]

  if (!executable) args.push('.')

  receiver = await desktop.launch({ executablePath: executable ? resolve(executable) : electron, args, timeout: 18000 })

  const page = await receiver.firstWindow({ timeout: 10000 })
  await exercise(page, code, phone, url, control)
  const next = await checkPairing(page, code, device, control)
  await checkAudioJoin(page, phone, code, next)
  await checkWake(phone)
  await phone.locator('#end').click()
  assert(await phone.evaluate(() => window.screenLock.released))

  assert(await phone.locator('#live input').evaluateAll(inputs => inputs.every(input => !input.value)))
  console.log('PASS device errors, mic retry, camera off/on, wake recovery, separate meeting and control codes, synthetic media, simulated motion, return, peer, picture and control recovery, stop and leave')
} finally {
  await receiver?.close()
  await camera?.close()
  gateway?.kill()
  relay?.kill()

  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
