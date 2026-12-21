import { parseArgs } from 'node:util'
import { Writable } from 'node:stream'
import { createInterface } from 'node:readline/promises'

import { bridge } from './src/bridge.mjs'
import { pairing } from './src/pairing.mjs'
import { Simulation } from './src/session.mjs'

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

  const credentials = await readPairing()
  let device, connection
  let finished = false

  function finish(reason, failed = true) {
    if (finished) return
    finished = true
    connection?.close()
    device?.close?.()
    console.log(reason)
    if (failed) process.exitCode = 1
  }

  process.once('SIGINT', () => finish('Stopped by local operator.', false))
  process.once('SIGTERM', () => finish('Controller shutdown.', false))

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

  let present
  connection = bridge(device, credentials, {
    paired(code) {
      console.log(device.simulated ? 'Simulator paired. USB is unused.' : 'USB gateway paired. Stop here at any time with Ctrl+C.')
      if (process.send) process.send({ type: 'paired', code })
      else if (process.stdout.isTTY) console.log('Private control code', code)
    },
    status({ operator }) {
      if (operator !== present) console.log(operator ? 'Operator connected.' : 'Waiting for operator.')
      present = operator
    },
    ended(reason) {
      finish('Board disconnected (' + reason + ').', !['local', 'ended'].includes(reason))
    }
  })
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
