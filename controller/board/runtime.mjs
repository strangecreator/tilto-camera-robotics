import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'

import { openStation } from '../src/station.mjs'

export function runtime(resources, args, { secret, record, signal, exited }) {
  const interpreter = process.platform === 'win32' ? 'python/python.exe' : 'python/bin/python3'
  const child = spawn(path.join(resources, interpreter), ['-IBS', '-X', 'utf8', path.join(resources, 'board.py'), ...args], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: resources
  })

  let closing, finished
  const lines = createInterface({ input: child.stdout })
  const done = new Promise((resolve) => {
    child.once('close', (code) => {
      finished = true
      record('station_exit', { code })
      resolve()
    })
  })

  function stop() {
    if (!finished && !closing) {
      closing = true
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 5000)
      done.then(() => clearTimeout(timer))
    }
    return done
  }

  const ready = new Promise((resolve, reject) => {
    const fail = (reason, detail) => {
      reject(Object.assign(Error(reason), { detail }))
      stop()
    }

    child.once('error', () => fail('runtime'))
    child.stdin.on('error', () => fail('runtime'))
    // Station logs go straight to disk. A traceback may contain a private path or socket credential.
    child.stderr.once('data', () => record('station_stderr'))
    child.stderr.resume()
    child.once('close', () => {
      if (!closing) {
        reject(Error('runtime'))
        exited?.('runtime')
      }
    })
    lines.on('line', (line) => {
      try {
        const event = JSON.parse(line)
        if (event.type === 'error') return fail('station', event.message)
        if (event.type !== (secret ? 'ready' : 'ports')) return fail('runtime')
        resolve(event)
      } catch {
        fail('runtime')
      }
    })
    const timer = setTimeout(() => fail('station_timeout'), 15000)
    lines.once('line', () => clearTimeout(timer))
    done.then(() => clearTimeout(timer))
    if (signal?.aborted) return fail('cancelled')
    signal?.addEventListener('abort', () => fail('cancelled'), { once: true })
    if (secret) child.stdin.write(secret + '\n')
    else child.stdin.end()
  })

  return { ready, stop }
}

export async function listBoards(resources, record) {
  const app = runtime(resources, ['--list'], { record })
  try {
    const { ports } = await app.ready
    if (!Array.isArray(ports)) throw Error('runtime')
    return ports.filter((item) => typeof item.port === 'string' && typeof item.label === 'string')
  } finally {
    await app.stop()
  }
}

export function startBoard(resources, { port, logs, release, signal, record, exited }) {
  const preview = port === 'preview'
  const secret = randomBytes(32).toString('base64url')
  const args = ['--logs', logs, ...(preview ? ['--preview'] : ['--port', port])]
  const child = runtime(resources, args, { secret, record, signal, exited })

  async function connect() {
    const { origin } = await child.ready
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('station')

    record('station_ready')
    const device = await openStation(origin, preview || release, () => exited('feedback'), preview ? 'test' : 'usb', secret, signal)
    if (!device.online || device.joints.length !== 6) {
      device.close()
      throw Error('feedback')
    }

    record('verified', { simulated: device.simulated, engaged: device.engaged })
    return device
  }

  return { connect, stop: child.stop }
}
