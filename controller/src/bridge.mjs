import WebSocket from 'ws'

import { Session } from './session.mjs'

const tokenPattern = /^[\w-]{43}$/

export function publicPair(address) {
  const url = new URL(address)
  const origin = (url.protocol === 'wss:' ? 'https://' : 'http://') + url.host
  const id = url.pathname.split('/')[3]
  return { origin, id }
}

export function controlCode(address, token) {
  const { origin, id } = publicPair(address)
  if (!tokenPattern.test(token) || !/^[\w-]{12}$/.test(id)) throw Error('Invalid board handshake')

  return ['tilto-control1', Buffer.from(origin).toString('base64url'), id, token].join('.')
}

export function bridge(device, { address, token }, { paired, ended, status, record = () => {} }) {
  const socket = new WebSocket(address, { maxPayload: 16384, perMessageDeflate: false, handshakeTimeout: 7000 })
  const session = new Session(device, record)
  let code, timer, last, next, sample, previous
  let closed = false
  const timeout = setTimeout(() => finish('timeout'), 12000)

  function finish(reason, closeCode) {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    clearInterval(timer)

    try {
      session.stop()
    } finally {
      socket.terminate()
      record('relay_closed', { reason, closeCode })
      ended(reason)
    }
  }

  function tick() {
    try {
      const now = performance.now()
      const stepMs = Math.round(now - last)
      const feedbackAge = Number.isFinite(device.seen) ? Math.round(now - device.seen) : null
      if (stepMs >= 100 || feedbackAge >= 150) {
        record('delay', { stepMs, feedbackAge, buffered: socket.bufferedAmount, frame: device.f?.frame })
      }
      session.advance(now, (now - last) / 1000)
      last = now

      if (!device.online) return finish('feedback')
      if (now < next) return
      next = Math.max(next + 50, now + 25)

      const report = session.report(now)
      if (session.present) {
        if (socket.bufferedAmount > 16384) return finish('backpressure')
        socket.send(JSON.stringify(report))
      }

      const { active, arming, signalExpired, engaged, moving, simulated, joints, target, tick } = report
      const state = {
        active,
        arming,
        signalExpired,
        engaged,
        moving,
        simulated,
        operator: session.present,
        notice: report.status
      }
      const signature = JSON.stringify(state)

      if (signature !== previous || now >= sample) {
        previous = signature
        sample = now + (moving ? 100 : 1000)
        record('state', {
          ...state,
          tick,
          joints,
          target,
          stepMs,
          feedbackAge,
          buffered: socket.bufferedAmount,
          frame: device.f?.frame,
          counts: device.counts,
          blocked: device.f?.startBlock ? true : undefined,
          busy: device.f?.busy,
          returning: !!device.f?.returning,
          alarm: !!device.f?.alarm
        })
        status(state)
      }
    } catch {
      finish('feedback')
    }
  }

  socket.on('error', () => finish('network'))
  socket.on('close', (value, reason) => {
    const busy = reason.toString() === 'Control role unavailable'
    finish(value === 1008 ? (busy ? 'busy' : 'invalid') : value === 1000 ? 'ended' : 'network', value)
  })
  socket.once('open', () => {
    record('relay_open')
    socket.send(JSON.stringify({ type: 'auth', token }))
  })
  socket.on('message', (data, binary) => {
    if (closed) return

    try {
      if (binary) return finish('protocol')
      const msg = JSON.parse(data.toString())

      // The relay sends the private grant only to this board connection. Never log the wire frame.
      if (!code) {
        if (msg?.type !== 'paired' || typeof msg.token !== 'string') return finish('protocol')
        code = controlCode(address, msg.token)
        return
      }
      if (!timer) {
        if (msg?.type !== 'presence') return finish('protocol')
        clearTimeout(timeout)
        last = next = sample = performance.now()
        timer = setInterval(tick, 1000 / 60)
        record('paired')
        paired(code)
      }

      session.receive(msg, performance.now())
    } catch {
      finish('protocol')
    }
  })

  return { close: () => finish('local') }
}
