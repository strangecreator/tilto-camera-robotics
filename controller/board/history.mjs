import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdirSync, createWriteStream } from 'node:fs'

export function startLog(directory, onError) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const id = new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8)
  let stream,
    size = 0,
    index = 0,
    failed = false

  function roll() {
    stream?.end()
    size = 0
    const name = id + '-board-' + String(index++).padStart(3, '0') + '.jsonl'
    stream = createWriteStream(join(directory, name), { flags: 'wx', mode: 0o600 })
    stream.once('error', () => {
      failed = true
      onError()
    })
  }

  function record(event, data = {}) {
    if (failed) return
    if (!stream || size >= 16 * 1024 * 1024) roll()

    // Only application-owned event fields. The WebSocket frames and IPC payloads contain secrets.
    const row = JSON.stringify({ time: new Date().toISOString(), event, ...data }) + '\n'
    size += Buffer.byteLength(row)
    stream.write(row)
  }

  function close() {
    if (!stream || failed) return
    return new Promise((resolve) => stream.end(resolve))
  }

  return { record, close }
}
