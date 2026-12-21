import { el, paint, clamp, setupJoints } from './instruments.js'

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
const stage = el('stage')

export function confirmAction(title, text, label, action) {
  const dialog = el('question')
  dialog.querySelector('h2').textContent = title
  dialog.querySelector('p').textContent = text
  el('yes').textContent = label
  el('back').onclick = () => dialog.close()
  el('yes').onclick = () => {
    dialog.close()
    action()
  }
  dialog.showModal()
  el('back').focus()
}

export function controls(settings, output, videoReady, showMessage) {
  let socket,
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
    blocked = false,
    joint,
    lastAcquisition = 0
  const keyboard = new Set()
  const held = new Map()
  const canSend = () => socket?.readyState === WebSocket.OPEN && last && performance.now() - received < 450
  const looking = () => document.pointerLockElement === stage
  const focused = () => !focusLost && !document.hidden && !el('question').open && el('preferences').hidden
  const live = () => !!(canSend() && last.online && videoReady() && !focusLost && !document.hidden)
  const ready = () => live() && focused()
  const active = () => ready() && enabled && last.active

  function clearInput() {
    dx = dy = 0
    drag = joint = null
    keyboard.clear()
    held.clear()
    document.querySelectorAll('.pressed').forEach((button) => button.classList.remove('pressed'))
  }

  function send(action = '', extra = {}) {
    if (!canSend() || (action !== 'stop' && !live())) return
    if (socket.bufferedAmount > 8192) {
      socket.close()
      return
    }
    const keys = new Set(keyboard)
    for (const group of held.values()) for (const key of group.split(' ')) keys.add(key)
    const idle = action || joint || !active()

    socket.send(
      JSON.stringify({
        type: 'input',
        seq: ++seq,
        tick: last.tick,
        keys: idle ? [] : [...keys],
        dx: idle ? 0 : clamp(dx, -8192, 8192),
        dy: idle ? 0 : clamp(dy, -8192, 8192),
        look: looking(),
        speed: settings.speed,
        smooth: settings.response === 'smooth',
        path: settings.path,
        action,
        joint: action || !active() ? null : joint,
        ...extra
      })
    )
    dx = dy = 0
    joint = null
  }

  function stop() {
    if (enabled || acquiring || last?.active) send('stop')
    clearInput()
    enabled = acquiring = false
    if (looking()) document.exitPointerLock()
    if (el('question').open) el('question').close()
    draw()
  }

  function action(name, extra = {}) {
    if (!active()) return
    clearInput()
    send(name, extra)
  }

  function acquire() {
    if (!ready() || acquiring) return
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
    const holding = state?.engaged > 0
    const label = el('device')
    label.textContent = state?.simulated
      ? 'Simulated'
      : online
        ? 'Connected'
        : paired
          ? 'Waiting'
          : blocked
            ? 'View only'
            : 'Unpaired'
    label.className = state?.simulated ? 'tag simulated' : online ? 'tag live' : 'tag'
    el('armStatus').hidden = !state
    el('armStatus').textContent = state?.status || ''
    el('armStatus').classList.toggle('warn', !!state && !online)
    el('stop').disabled = !state || (!drive && !state.active && !acquiring)
    el('torque').setAttribute('aria-checked', String(!!state?.torque))
    el('torque').querySelector('span').textContent = state?.torque ? 'On' : holding ? 'Partial' : 'Off'
    el('torque').disabled = !ready() || acquiring || (holding && !state.canRelease)
    el('torque').title = holding && !state.canRelease ? 'Local operator controls torque release' : 'Toggle holding torque'
    el('enable').hidden = !holding || drive
    el('enable').disabled = !ready() || acquiring
    stage.classList.toggle('active', !!drive)
    for (const button of document.querySelectorAll('[data-motion]')) {
      button.disabled =
        !drive ||
        (button.dataset.action === 'glide' && !state?.marked) ||
        (button.hasAttribute('data-turn') && settings.path !== 'best')
    }
    for (const button of document.querySelectorAll('#path button,#response button')) button.disabled = !!state?.moving
    if (!state && el('question').open) el('question').close()
    paint(state, drive)
  }

  function disconnect() {
    stop()
    socket?.close()
    socket = last = null
    paired = blocked = false
    draw()
  }

  function connect(room) {
    disconnect()
    if (!room.operatorToken) {
      blocked = true
      draw()
      return
    }
    const url = new URL('/control/v1/' + room.id + '/operator', room.origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = (socket = new WebSocket(url))
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: room.operatorToken }))
    ws.onmessage = (event) => {
      if (socket !== ws) return
      let data
      try {
        data = JSON.parse(event.data)
      } catch {
        return
      }
      if (data.type === 'presence') {
        paired = data.online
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

      last = data
      received = performance.now()
      if (acquiring && last.active) {
        enabled = true
        acquiring = false
      }
      if (!last.active && enabled) stop()
      draw()
    }
    ws.onclose = () => {
      if (ws !== socket) return
      socket = last = null
      paired = false
      blocked = true
      stop()
      showMessage('Control unavailable. Check the pairing or rejoin to take the free operator slot.')
    }
  }

  setInterval(() => {
    if (el('question').open) {
      if (!live()) stop()
      else send()
      return
    }
    if (acquiring && performance.now() - lastAcquisition > 2500) stop()
    if ((enabled || acquiring) && !ready()) stop()
    if (last && !canSend()) {
      last = null
      draw()
    }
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
  for (const button of document.querySelectorAll('[data-action]')) button.onclick = () => action(button.dataset.action)
  for (const button of document.querySelectorAll('[data-turn]')) {
    button.onclick = () => {
      const turn = Number(el('degrees').value) * Number(button.dataset.turn)
      if (!Number.isFinite(turn) || Math.abs(turn) < 0.1 || Math.abs(turn) > 1e6 || Number(el('degrees').value) <= 0) {
        return showMessage('Enter a positive J6 turn of 0.1 to 1,000,000 degrees.')
      }
      action('hold')
      confirmAction(
        `Turn ${Math.abs(turn)}° ${turn < 0 ? 'left' : 'right'}?`,
        'Check the full sweep and confirm the phone is untethered. Stop or Esc interrupts the turn.',
        'Start turn',
        () => action('turn', { turn })
      )
    }
  }

  for (const [name, first, second, negative, positive] of commands) {
    const bank = document.createElement('div')
    bank.className = 'bank'
    bank.innerHTML = `<label>${name}</label>`
    for (const [text, key] of [
      [first, negative],
      [second, positive]
    ]) {
      const button = document.createElement('button')
      button.textContent = text
      button.title = name + ' ' + text
      button.setAttribute('aria-label', button.title)
      if (name === 'Zoom') button.onclick = () => output.changeZoom(key === 'plus' ? 1.12 : 1 / 1.12)
      else {
        button.dataset.motion = ''
        button.onpointerdown = (e) => {
          if (!active() || e.button !== 0) return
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
          if (e.detail !== 0 || !active()) return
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
  bank.innerHTML = '<label>Motion</label><button data-motion>Hold</button>'
  bank.querySelector('button').onclick = () => action('hold')
  el('banks').append(bank)

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') return stop()
    if (e.ctrlKey || e.metaKey || e.altKey || !focused() || e.target.matches('input:not([type=range]), textarea, select'))
      return
    if (['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract'].includes(e.code)) {
      output.changeZoom(['Minus', 'NumpadSubtract'].includes(e.code) ? 1 / 1.08 : 1.08)
      return
    }
    if (!active()) return
    if (e.code === 'KeyR' && !e.repeat) return action('reset')
    if (!accepted.has(e.code)) return
    e.preventDefault()
    if (e.repeat || keyboard.has(e.code)) return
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
  return { connect, disconnect, stop, draw }
}
