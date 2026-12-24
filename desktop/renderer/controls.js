import { setText, t } from '/shared/language.js'
import { armStatus } from '/shared/arm-language.js'

import { phoneInput, cameraReadings } from './phone-input.js'
import { el, paint, clamp, readout, showToggle, setupJoints } from './instruments.js'

const commands = [
  ['Travel', 'S', 'W', 'KeyS', 'KeyW'],
  ['Slide', 'A', 'D', 'KeyA', 'KeyD'],
  ['Lift', '⇧S', '⇧W', 'ShiftLeft KeyS', 'ShiftLeft KeyW'],
  ['Roll', '←', '→', 'ArrowLeft', 'ArrowRight'],
  ['Pan', '←', '→', 'PanLeft', 'PanRight'],
  ['Tilt', '↓', '↑', 'TiltDown', 'TiltUp'],
  ['Zoom', '−', '+', 'minus', 'plus']
]
const accepted = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ShiftLeft', 'ShiftRight', 'ArrowLeft', 'ArrowRight'])
const rollKeys = new Set(['ArrowLeft', 'ArrowRight'])
const stage = el('stage')
const motionTimeout = 500
const controlTimeout = 1500

export function confirmAction(title, text, label, action) {
  const dialog = el('question')
  setText(dialog.querySelector('h2'), title)
  setText(dialog.querySelector('p'), text)
  setText(el('yes'), label)
  el('back').onclick = () => dialog.close()
  el('yes').onclick = () => {
    dialog.close()
    action()
  }
  dialog.showModal()
  el('back').focus()
}

export function controls(settings, output, videoReady, showMessage, log, unpair, showArm) {
  let socket,
    retry,
    last,
    received,
    seq = 0,
    dx = 0,
    dy = 0,
    drag,
    enabled = false,
    focusLost = false
  let paired = false,
    acquiring = false,
    waitingForState = false,
    joint,
    lastAcquisition = 0
  const keyboard = new Set()
  const held = new Map()
  const reconnecting = 'Reconnecting controls…'
  const canSend = () => socket?.readyState === WebSocket.OPEN && last && performance.now() - received < controlTimeout
  const stale = () => performance.now() - received >= motionTimeout
  const delayed = () => last?.inputHeld || stale()
  const looking = () => document.pointerLockElement === stage
  const focused = () => !focusLost && !document.hidden && !el('question').open && el('preferences').hidden
  const live = () => !!(canSend() && last.online && videoReady() && !focusLost && !document.hidden)
  const ready = () => live() && focused()
  const active = () => ready() && enabled && last.active && !delayed()
  const leveling = () => settings.levelHorizon && typeof last?.levelHorizon === 'boolean'

  function clearInput() {
    dx = dy = 0
    drag = joint = null
    keyboard.clear()
    held.clear()
    document.querySelectorAll('.pressed').forEach((button) => button.classList.remove('pressed'))
  }

  function send(action = '') {
    // Stop always takes priority. A held Board needs a neutral heartbeat on a fresh tick.
    if (socket?.readyState !== WebSocket.OPEN || !last) return
    if (action !== 'stop' && (!live() || stale() || (action && last.inputHeld))) return
    if (socket.bufferedAmount > 8192) {
      socket.close()
      return
    }
    const keys = new Set(keyboard)
    for (const group of held.values()) for (const key of group.split(' ')) keys.add(key)
    if (leveling()) for (const key of rollKeys) keys.delete(key)
    const idle = action || joint || !active()
    const input = idle ? { keys: [], dx: 0, dy: 0 } : phoneInput(keys, dx, dy, settings.flippedPhone)

    socket.send(
      JSON.stringify({
        type: 'input',
        seq: ++seq,
        tick: last.tick,
        keys: input.keys,
        dx: clamp(input.dx, -8192, 8192),
        dy: clamp(input.dy, -8192, 8192),
        look: looking(),
        flippedPhone: settings.flippedPhone,
        speed: clamp(settings.speed, 0.1, 1),
        smooth: true,
        path: 'best',
        levelHorizon: typeof last.levelHorizon === 'boolean' ? settings.levelHorizon : undefined,
        action,
        joint: action || !active() ? null : joint
      })
    )
    dx = dy = 0
    joint = null
  }

  function stop() {
    if (enabled || acquiring) log('control_stop', { active: Number(enabled), gap: performance.now() - received })
    if (enabled || acquiring || last?.active) send('stop')
    clearInput()
    enabled = acquiring = false
    if (looking()) document.exitPointerLock()
    if (el('question').open) el('question').close()
    draw()
  }

  function action(name) {
    if (!active()) return
    clearInput()
    send(name)
  }

  function toggleMotion(key) {
    // Drop held keys, drag deltas and any planned move before switching modes.
    clearInput()
    settings[key] = !settings[key]
    if (active()) send('hold')
    if (key === 'flippedPhone') log('flip', { enabled: Number(settings.flippedPhone) })
    draw()
  }

  function acquire() {
    if (!ready() || acquiring || delayed()) return
    clearInput()
    acquiring = true
    lastAcquisition = performance.now()
    send('acquire')
    draw()
  }

  function draw() {
    const state = canSend() ? last : null
    const online = state?.online
    const drive = active()
    const waiting = online && delayed()
    const holding = state?.engaged > 0
    const label = el('device')
    const device = state?.simulated
      ? 'Simulated'
      : online
        ? 'Connected'
        : socket && !paired
          ? 'Pairing'
          : !el('unpairArm').hidden
            ? 'Waiting'
            : 'Unpaired'
    const status = waiting ? t('Waiting for fresh arm data…') : armStatus(state?.status || '')
    const locked = holding && !state.canRelease
    const torque = el('torque')
    const torqueHint = t(locked ? 'Enable remote torque release in Tilto Board' : 'Toggle holding torque')

    readout(label, t(device))
    label.className = state?.simulated ? 'tag simulated' : online ? 'tag live' : 'tag'
    readout(el('armStatus'), status)
    el('armStatus').hidden = !state
    el('armStatus').classList.toggle('warn', !!state && (!online || waiting))
    el('stop').disabled = !state || (!drive && !state.active && !acquiring)
    readout(torque.querySelector('span'), t(state?.torque ? 'On' : holding ? 'Partial' : 'Off'))
    torque.setAttribute('aria-checked', String(!!state?.torque))
    torque.disabled = !ready() || waiting || acquiring || locked

    if (torque.title !== torqueHint) torque.title = torqueHint

    el('releaseHelp').hidden = !locked

    if (locked) torque.setAttribute('aria-describedby', 'releaseLock')
    else {
      el('releaseHelp').open = false
      torque.removeAttribute('aria-describedby')
    }

    el('enable').hidden = !holding || (enabled && state.active)
    el('enable').disabled = !ready() || waiting || acquiring
    const olderBoard = state && typeof state.levelHorizon !== 'boolean'
    showToggle('flippedPhone', settings.flippedPhone)
    showToggle('levelHorizon', settings.levelHorizon, olderBoard ? 'Update Board' : '')

    stage.classList.toggle('active', !!drive)
    for (const button of document.querySelectorAll('[data-motion]')) {
      button.disabled = !drive || (button.dataset.motion === 'roll' && leveling())
    }
    if (!state && el('question').open) el('question').close()
    paint(cameraReadings(state, settings.flippedPhone), drive)
    showArm(state, !el('unpairArm').hidden)
  }

  function disconnect() {
    clearTimeout(retry)
    retry = null
    stop()
    if (socket) log('control_close', { reason: 1 })
    socket?.close()
    socket = last = null
    paired = false
    draw()
  }

  function connect(room, token, attempt = 0) {
    // Live may fire again after a brief pause. Keep one control connection per viewer.
    if (!token || socket || retry || !videoReady()) return

    const url = new URL('/control/v1/' + room.id + '/operator', room.origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = (socket = new WebSocket(url))
    draw()

    ws.onopen = () => {
      if (socket !== ws) return
      if (!videoReady()) return disconnect()

      log('control_open', { attempt })
      if (settings.flippedPhone) log('flip', { enabled: 1 })
      ws.send(JSON.stringify({ type: 'auth', token, viewToken: room.viewToken }))
    }

    ws.onmessage = (event) => {
      if (socket !== ws) return
      let data
      try {
        data = JSON.parse(event.data)
      } catch {
        return
      }
      if (data.type === 'presence') {
        if (el('message').textContent === t(reconnecting)) showMessage('')
        attempt = 0
        paired = true
        last = null
        stop()
        return
      }
      if (
        data.type !== 'state' ||
        !Number.isSafeInteger(data.tick) ||
        data.joints?.length !== 6 ||
        data.limits?.length !== 6 ||
        !Array.isArray(data.delta)
      )
        return

      // The first state after a stall can arrive before the next timer callback.
      if (last && !canSend()) expireState()
      if ((data.inputHeld && !last?.inputHeld) || (last && stale())) clearInput()
      waitingForState = false
      last = data
      received = performance.now()
      if (acquiring && last.active) {
        enabled = true
        acquiring = false
      }
      if (!last.active && enabled) stop()
      draw()
    }
    ws.onerror = () => {
      if (ws === socket) log('control_error', { reason: 1 })
    }
    ws.onclose = (event) => {
      if (ws !== socket) return
      log('control_close', { code: event.code })
      socket = last = null
      paired = false
      stop()

      // A broken control socket should not take down a healthy picture. Never replay a command.
      const busy = event.reason === 'Control role unavailable'
      const transient = event.code === 1006 || event.code === 1011 || (busy && attempt > 0)

      if (transient && attempt < 5) {
        showMessage(reconnecting)
        retry = setTimeout(() => {
          retry = null
          connect(room, token, attempt + 1)
        }, Math.min(500 * 2 ** attempt, 4000))
        return
      }

      if (busy) unpair('Another operator is paired. Try again after they disconnect.')
      else if (event.reason === 'Board disconnected') unpair('Board disconnected. Pair again with the new control code.')
      else if (event.code === 1008) unpair('Invalid or expired control code. Copy the latest code from the board app.')
      else unpair('Arm disconnected. Check the board app and pair again.')
    }
  }

  function expireState() {
    log('control_error', { reason: 2, gap: performance.now() - received })
    if (enabled || acquiring) stop()
    last = null
    draw()
  }

  setInterval(() => {
    if (last && !canSend()) return expireState()
    if (last && stale() && !waitingForState) {
      waitingForState = true
      clearInput()
      draw()
    }
    if (el('question').open) {
      if (!live()) stop()
      else send()
      return
    }
    if (acquiring && performance.now() - lastAcquisition > 2500) stop()
    if ((enabled || acquiring) && !ready()) stop()
    if (ready()) send()
  }, 50)

  el('stop').onclick = stop
  el('enable').onclick = acquire
  el('torque').onclick = () => {
    if (!last?.engaged) return acquire()
    const current = socket
    stop()
    confirmAction(
      'Release torque?',
      'The arm will stop holding its weight. Confirm the phone and links are supported.',
      'Release',
      () => {
        if (current === socket && last?.canRelease && !last.active) send('release')
        else showMessage('Wait for a hold, then request torque off again.')
      }
    )
  }
  setupJoints((target) => {
    if (active()) joint = target
  })
  el('returnHome').onclick = () => action('reset')

  const commandButtons = []

  for (const [name, first, second, negative, positive] of commands) {
    const bank = document.createElement('div')
    bank.className = 'bank'
    const label = document.createElement('label')
    setText(label, name)
    bank.append(label)

    for (const [text, key] of [
      [first, negative],
      [second, positive]
    ]) {
      const button = document.createElement('button')
      button.textContent = text
      commandButtons.push([button, name])

      if (name === 'Zoom') button.onclick = () => output.changeZoom(key === 'plus' ? 1.12 : 1 / 1.12)
      else {
        button.dataset.motion = rollKeys.has(key) ? 'roll' : ''
        button.onpointerdown = (e) => {
          if (button.disabled || !active() || e.button !== 0) return
          e.preventDefault()
          button.setPointerCapture(e.pointerId)
          held.set(e.pointerId, key)
          button.classList.add('pressed')
          send()
        }
        button.onpointerup =
          button.onpointercancel =
          button.onlostpointercapture =
            (e) => {
              if (held.delete(e.pointerId)) button.classList.remove('pressed')
            }
        button.onclick = (e) => {
          if (button.disabled || e.detail !== 0 || !active()) return
          held.set('tap', key)
          send()
          held.delete('tap')
        }
      }

      bank.append(button)
    }

    el('banks').append(bank)
  }

  const bank = document.createElement('div')
  bank.className = 'bank'
  bank.innerHTML = '<label></label><button data-motion></button>'
  setText(bank.querySelector('label'), 'Motion')
  setText(bank.querySelector('button'), 'Hold')
  bank.querySelector('button').onclick = () => action('hold')
  el('banks').append(bank)

  function labelCommands() {
    for (const [button, name] of commandButtons) {
      button.title = t(name) + ' ' + button.textContent
      button.setAttribute('aria-label', button.title)
    }
  }

  labelCommands()
  document.addEventListener('tilto:language', () => {
    labelCommands()
    draw()
  })

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') return stop()
    if (e.ctrlKey || e.metaKey || e.altKey || !focused() || e.target.matches('input:not([type=range]), textarea, select')) return
    if (['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract'].includes(e.code)) {
      output.changeZoom(['Minus', 'NumpadSubtract'].includes(e.code) ? 1 / 1.08 : 1.08)
      return
    }
    if (!active()) return
    if (e.code === 'KeyR' && !e.repeat) return action('reset')
    if (!accepted.has(e.code)) return
    e.preventDefault()
    if (e.repeat || keyboard.has(e.code) || (leveling() && rollKeys.has(e.code))) return
    keyboard.add(e.code)
    send()
  })
  window.addEventListener('keyup', (e) => keyboard.delete(e.code))
  window.addEventListener('blur', () => {
    focusLost = true
    stop()
  })
  window.addEventListener('focus', () => {
    focusLost = false
    draw()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop()
  })
  stage.onpointerdown = (e) => {
    if (!active() || looking() || e.button !== 0) return
    stage.setPointerCapture(e.pointerId)
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId }
  }
  stage.onlostpointercapture =
    stage.onpointercancel =
    stage.onpointerup =
      () => {
        drag = null
      }
  stage.onpointermove = (e) => {
    if (!active() || drag?.id !== e.pointerId || looking()) return
    const scale = settings.sensitivity / output.zoom
    dx += (e.clientX - drag.x) * scale
    dy += (e.clientY - drag.y) * scale
    drag.x = e.clientX
    drag.y = e.clientY
  }
  stage.onwheel = (e) => {
    e.preventDefault()
    output.changeZoom(Math.exp(-clamp(e.deltaY * (e.deltaMode ? 20 : 1), -180, 180) * 0.002))
  }
  el('look').onclick = async () => {
    try {
      await stage.requestPointerLock()
    } catch {
      showMessage('Mouse capture unavailable. Drag the picture to aim.')
    }
  }
  document.addEventListener('mousemove', (e) => {
    if (!active() || !looking()) return
    dx += (e.movementX * settings.sensitivity) / output.zoom
    dy += (e.movementY * settings.sensitivity) / output.zoom
  })
  document.addEventListener('pointerlockchange', () => {
    el('look').setAttribute('aria-pressed', String(looking()))
    if (!looking()) stop()
  })

  draw()
  return { connect, disconnect, stop, draw, toggleMotion, hold: () => action('hold') }
}
