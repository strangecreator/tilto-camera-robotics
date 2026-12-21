import { parseArgs } from 'node:util'
import { Writable } from 'node:stream'
import { createInterface } from 'node:readline/promises'

import WebSocket from 'ws'

import { pairing } from './src/pairing.mjs'
import { Simulation, Session } from './src/session.mjs'

async function readPairing() {
  const saved = process.env.TILTO_BOARD_CODE || process.env.TILTO_DEVICE_URL
  if (saved) {
    delete process.env.TILTO_BOARD_CODE
    delete process.env.TILTO_DEVICE_URL
    return pairing(saved)
  }

  if (!process.stdin.isTTY) throw Error('Use an interactive terminal or provide TILTO_BOARD_CODE.')
  const output = new Writable({
    write(_chunk, _encoding, done) {
      done()
    }
  })
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  process.stdout.write('Paste the private board code or device link (hidden) and press Enter. ')

  try {
    return pairing(await prompt.question(''))
  } finally {
    console.log()
    prompt.close()
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      simulate: { type: 'boolean' },
      preview: { type: 'string' },
      station: { type: 'string' },
      'allow-motion': { type: 'boolean' },
      'allow-release': { type: 'boolean' }
    }
  })

  if (
    [values.simulate, values.preview, values.station].filter(Boolean).length !== 1 ||
    (values.station && !values['allow-motion']) ||
    (!values.station && (values['allow-motion'] || values['allow-release']))
  ) {
    throw Error('Choose --simulate, --preview <loopback URL> or --station <loopback URL> --allow-motion [--allow-release]')
  }

  const { address, token } = await readPairing()
  const ws = new WebSocket(address, { maxPayload: 16384, perMessageDeflate: false, handshakeTimeout: 7000 })
  let device,
    session,
    timer,
    finished = false

  function finish(reason, failed = true) {
    if (finished) return
    finished = true
    clearInterval(timer)
    try {
      session?.stop()
    } finally {
      device?.close?.()
      ws.terminate()
    }
    console.log(reason)
    if (failed) process.exitCode = 1
  }

  ws.on('error', () => finish('Control socket failed. Check the board code, certificate and server.'))
  ws.on('close', (code) => finish('Control connection closed (' + code + ').', code !== 1000))
  process.once('SIGINT', () => finish('Stopped by local operator.', false))
  process.once('SIGTERM', () => finish('Controller shutdown.', false))

  ws.once('open', () => ws.send(JSON.stringify({ type: 'auth', token })))

  async function start() {
    if (values.simulate) {
      device = new Simulation()
    } else {
      const { openStation } = await import('./src/station.mjs')
      device = await openStation(
        values.station || values.preview,
        !!values['allow-release'] || !!values.preview,
        finish,
        values.preview ? 'test' : 'usb'
      )
      if (finished) return device.close()
    }

    console.log(
      device.simulated ? 'Simulator paired. USB is unused.' : 'USB gateway paired. Stop here at any time with Ctrl+C.'
    )
    session = new Session(device)
    let last = performance.now(),
      next = last

    timer = setInterval(() => {
      if (finished) return
      try {
        const now = performance.now()
        session.advance(now, (now - last) / 1000)
        last = now

        if (session.present && now >= next) {
          if (ws.bufferedAmount > 16384) return finish('Control connection stalled.')
          ws.send(JSON.stringify(session.report(now)))
          next = Math.max(next + 50, now + 25)
        }
      } catch {
        finish('Controller interrupted. Check the station and reconnect.')
      }
    }, 1000 / 60)
  }

  let starting
  ws.on('message', async (data, binary) => {
    try {
      const msg = JSON.parse(data.toString())
      if (binary || (!starting && msg.type !== 'presence')) return finish('Unexpected control handshake.')
      starting ??= start()
      await starting
      if (finished) return
      session.receive(msg, performance.now())
      if (msg.type === 'presence') console.log(msg.online ? 'Operator connected.' : 'Waiting for operator.')
    } catch {
      finish('Unable to continue. Check the station revision, configuration and connection.')
    }
  })
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
