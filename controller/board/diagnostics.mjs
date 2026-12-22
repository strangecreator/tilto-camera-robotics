import { randomBytes } from 'node:crypto'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import schema from '../../server/board_fields.json' with { type: 'json' }

const compress = promisify(gzip)
const fields = new Set(schema.fields)
const events = new Set(schema.events)
const values = new Set(schema.values)
const stationEvents = [
  'request',
  'confirmed',
  'unconfirmed',
  'cancelled',
  'readback',
  'thermal',
  'edge',
  'packet',
  'fault',
  'closed',
  'connected'
]
const skipped = { event: 'skipped', data: { count: 1 } }

// Both sides enforce the same schema. Even local exceptions can include a private path or a device identifier.
function filter(value, depth = 0) {
  if (depth >= 8) return null
  if (typeof value === 'string') return values.has(value) ? value : 'other'
  if (Array.isArray(value)) return value.map((item) => filter(item, depth + 1))
  if (!value || typeof value !== 'object') return value
  const result = {}
  for (const [key, item] of Object.entries(value)) {
    if (!fields.has(key)) continue
    if (['version', 'available'].includes(key) && typeof item === 'string') {
      if (/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(item)) result[key] = item.split('.').map(Number)
    } else result[key] = filter(item, depth + 1)
  }
  return result
}

export function project(source, row) {
  const ms = Date.parse(row.time)
  if (!Number.isFinite(ms)) throw Error('Missing event time')
  const { event, ...rest } = row
  const data = filter(rest)
  // The relay's existing input mode field accepts a boolean on older deployments too.
  if (event === 'input' && typeof row.levelHorizon === 'boolean') data.mode = row.levelHorizon
  let kind = event
  if (source === 'station') {
    kind = stationEvents.find((key) => Object.hasOwn(row, key)) ?? (row.positions ? 'sample' : event)
    // Only the station's bounded servo error trace is binary. Never include a WebSocket frame.
    const hex = row.packet?.hex
    if (typeof hex === 'string' && /^(?:[0-9a-f]{2}){1,256}$/.test(hex)) data.packet.bytes = [...Buffer.from(hex, 'hex')]
    const failure = /\bJ([1-6]) (read|write) failed \((-?\d+)\)/.exec(row.fault || row.reason)
    if (failure) {
      data.joint = Number(failure[1])
      data.operation = failure[2]
      data.sdkCode = Number(failure[3])
    }
  }
  return events.has(kind) ? { source, ms, event: kind, data } : { source, ms, ...skipped }
}

// The original files double as the queue. Read only paths created for this attempt.
// Bound work on the Electron thread, even after a prolonged outage.
function cursor(source, files) {
  let index = 0,
    offset = 0,
    discarding = false
  const chunk = Buffer.alloc(48 * 1024)
  const rows = []

  async function fill() {
    if (rows.length || !files[index]) return
    const handle = await open(files[index], 'r')
    try {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset)
      if (!bytesRead && index + 1 < files.length) {
        index++
        offset = 0
        discarding = false
        return fill()
      }
      let start = 0
      while (start < bytesRead && rows.length < 160) {
        const end = chunk.subarray(start, bytesRead).indexOf(10)
        if (end < 0) {
          if (!start && bytesRead === chunk.length) {
            discarding = true
            offset += bytesRead
            return true
          }
          break
        }
        try {
          if (discarding) throw Error('Oversized event')
          const item = project(source, JSON.parse(chunk.toString('utf8', start, start + end)))
          const size = Buffer.byteLength(JSON.stringify(item))
          if (size > 25000) throw Error('Oversized event')
          rows.push({ item, size })
        } catch {
          rows.push({ item: { source, ms: Date.now(), ...skipped }, size: 128 })
        }
        discarding = false
        start += end + 1
        offset += end + 1
      }
    } finally {
      await handle.close()
    }
  }
  return { rows, fill }
}

export function reportBoard({ address, token }, logs, boardFiles, send = fetch) {
  const url = new URL(address)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = url.pathname.replace(/\/device$/, '/diagnostics')
  const run = randomBytes(8).toString('hex')
  const directory = join(logs, run)
  const stationFiles = []
  const board = cursor('board', boardFiles)
  const station = cursor('station', stationFiles)
  let batch = 0,
    pending,
    timer,
    busy = false,
    failures = 0,
    complete = false,
    deadline = Infinity
  let resolve
  const done = new Promise((finish) => {
    resolve = finish
  })

  async function page() {
    if (!stationFiles.length) {
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
      const entry = entries.find((file) => file.isFile() && /^\d{8}-\d{6}-\d{6}-station\.jsonl$/.test(file.name))
      if (entry) stationFiles.push(join(directory, entry.name))
    }
    const progress = await Promise.all([board.fill(), station.fill()])
    const events = []
    let size = 0
    while (events.length < 160 && (board.rows.length || station.rows.length)) {
      const queue =
        !station.rows.length || (board.rows.length && board.rows[0].item.ms <= station.rows[0].item.ms)
          ? board.rows
          : station.rows
      size += queue[0].size + 1
      if (size > 26000) break
      events.push(queue.shift().item)
    }
    if (events.length) return JSON.stringify({ run, batch: ++batch, events })
    // An oversized row can span several reads. Yield between chunks without treating it as EOF.
    if (progress.includes(true)) return ''
  }

  function schedule(ms) {
    clearTimeout(timer)
    if (!complete) timer = setTimeout(pump, ms).unref()
  }

  async function pump() {
    if (busy || complete) return
    busy = true
    let wait = 500
    try {
      if (Date.now() >= deadline) return finish()
      pending ??= await page()
      if (pending === '') {
        pending = undefined
        wait = 20
        return
      }
      if (!pending) {
        if (deadline !== Infinity) finish()
        return
      }
      const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
      let body = pending
      if (pending.length >= 2048) {
        body = await compress(pending, { level: 1 })
        headers['Content-Encoding'] = 'gzip'
      }
      const response = await send(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
        headers,
        body
      })
      await response.body?.cancel()
      if ([401, 403, 404, 410].includes(response.status)) return finish()
      if (response.status !== 204) throw Error('Upload failed')
      pending = undefined
      failures = 0
      wait = board.rows.length || station.rows.length || deadline !== Infinity ? 150 : 400
    } catch {
      wait = Math.min(10000, 500 * 2 ** Math.min(failures++, 5))
    } finally {
      busy = false
      schedule(wait)
    }
  }

  function finish() {
    complete = true
    clearTimeout(timer)
    resolve()
  }

  schedule(300)
  return {
    directory,
    close() {
      deadline = Date.now() + 300000
      schedule(0)
      return done
    }
  }
}
