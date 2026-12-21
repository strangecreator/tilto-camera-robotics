import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdirSync, createWriteStream } from 'node:fs'

export function startLog(directory, onError) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const id = new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8)
  let files = [],
    stream,
    size = 0,
    index = 0,
    failed = false

  function roll() {
    stream?.end()
    size = 0
    const name = id + '-board-' + String(index++).padStart(3, '0') + '.jsonl'
    const path = join(directory, name)
    files.push(path)
    stream = createWriteStream(path, { flags: 'wx', mode: 0o600 })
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
    const last = stream
    stream = undefined
    files = []
    if (!last || failed) return
    return new Promise((resolve) => last.end(resolve))
  }

  return {
    record,
    close,
    get files() {
      return files
    }
  }
}
