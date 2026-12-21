import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { app, Menu, shell, ipcMain, clipboard, BrowserWindow, powerMonitor, powerSaveBlocker } from 'electron'

import { reportBoard } from './diagnostics.mjs'
import { startLog } from './history.mjs'
import { pairing } from '../src/pairing.mjs'
import { registerUpdates } from './updates.mjs'
import { listBoards, startBoard } from './runtime.mjs'
import { bridge, publicPair } from '../src/bridge.mjs'

const page = path.join(import.meta.dirname, 'index.html')
const testOnly = process.argv.includes('--preview-only')
const resources = app.isPackaged
  ? path.join(process.resourcesPath, 'station')
  : path.resolve(app.getAppPath(), '.private', 'board', process.platform + '-' + process.arch)

const messages = {
  code: 'Copy the Arm board code from the phone and paste it here.',
  busy: 'Another board is connected. Disconnect it first.',
  ended: 'The meeting ended. Start a new meeting on the phone.',
  invalid: 'The board code expired or was rejected. Copy it from the live meeting.',
  network: 'Could not reach the meeting. Check the phone, network and board code.',
  timeout: 'The server took too long to reply. Check the connection and try again.',
  protocol: 'The server needs an update to support separate control codes.',
  port: 'Choose a compatible USB board and refresh the list.',
  station: 'Cannot open the board. Check USB access and close other arm controls.',
  runtime: 'Board service unavailable. Extract the complete package and try again.',
  station_timeout: 'The board service took too long to start. Try reconnecting the USB cable.',
  feedback: 'Check motor power, USB and the six motor references. Close any other arm controls.',
  backpressure: 'The connection stalled. Reconnect when the network is stable.',
  suspended: 'Disconnected while the computer was asleep. Connect again when ready.',
  internal: 'The board session stopped. See the latest log and reconnect.'
}

let window,
  log,
  logs,
  current,
  closing,
  quitting,
  failedLog = false
const uploads = new Set()
let build
let ports = []
let state = { phase: 'idle' }

let installing = () => false

function record(event, data) {
  log?.record(event, data)
}

function publish(fields) {
  state = { ...fields, failedLog }
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('board:state', state)
  return state
}

function stop(reason = 'local', detail) {
  if (closing) return closing
  const attempt = current
  if (!attempt) return Promise.resolve()
  current = null
  const message = detail || messages[reason] || ''
  record('disconnect', { reason })
  publish({ phase: 'closing' })

  // Stop accepting commands and close both sockets before retiring the serial worker.
  attempt.connection?.close()
  attempt.device?.close()
  attempt.abort.abort()
  if (attempt.awake !== undefined) powerSaveBlocker.stop(attempt.awake)
  closing = Promise.resolve(attempt.station?.stop()).finally(async () => {
    // Seal the log segment before opening another meeting. Network retries never delay the USB stop.
    await log.close()
    const upload = attempt.report.close()
    uploads.add(upload)
    upload.finally(() => uploads.delete(upload))
    closing = null
    publish({ phase: 'idle', message })
  })
  return closing
}

function lookup(value) {
  if (typeof value !== 'string' || value.length > 2048) return
  try {
    return pairing(value)
  } catch {
    return
  }
}

async function scan() {
  if (current || closing) return []
  ports = []
  record('scan')
  try {
    if (!testOnly) ports = await listBoards(resources, record)
    record('ports', { count: ports.length, compatible: ports.filter((p) => p.compatible).length })
    return { ports, testOnly }
  } catch {
    record('scan_failed')
    return { ports, testOnly, error: messages.runtime }
  }
}

async function connect({ code, port, release }) {
  if (current || closing || quitting || installing()) return
  const credentials = lookup(code)
  const simulated = port === 'preview'
  const error = !credentials ? 'code' : !simulated && !ports.some((p) => p.port === port && p.compatible) ? 'port' : null

  if (error) {
    record('invalid', { reason: error })
    return publish({ phase: 'idle', message: messages[error] })
  }

  const attempt = { abort: new AbortController(), report: reportBoard(credentials, logs, log.files) }
  current = attempt
  const exited = (reason) => {
    if (attempt === current) void stop(reason)
  }
  record('connect', { ...build, simulated, release: release === true })
  publish({ phase: 'checking', simulated })

  try {
    attempt.awake = powerSaveBlocker.start('prevent-app-suspension')
    attempt.station = startBoard(resources, {
      port,
      logs: attempt.report.directory,
      release: release === true,
      signal: attempt.abort.signal,
      record,
      exited
    })
    const device = await attempt.station.connect()
    if (current !== attempt) return device.close()
    attempt.device = device
    publish({ phase: 'pairing', simulated })

    attempt.connection = bridge(device, credentials, {
      record,
      ended: exited,
      paired(grant) {
        if (attempt !== current) return
        attempt.control = grant
        publish({ phase: 'paired', simulated, code: grant, operator: false, engaged: device.engaged })
      },
      status(data) {
        if (attempt === current) publish({ ...state, ...data })
      }
    })
  } catch (error) {
    if (current === attempt) void stop(Object.hasOwn(messages, error.message) ? error.message : 'feedback', error.detail)
  }
}

function handle(channel, action) {
  ipcMain.handle('board:' + channel, (event, arg) => {
    if (
      event.sender !== window?.webContents ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href
    ) {
      throw Error('Unauthorized window')
    }
    return action(arg)
  })
}

export async function boot({ store, release, feedAddress }) {
  await app.whenReady()
  logs = path.join(app.getPath('userData'), 'logs')
  log = startLog(logs, () => {
    failedLog = true
    publish(state)
  })
  build = { version: release.version, platform: process.platform, arch: process.arch, testOnly }
  record('startup', build)

  installing = registerUpdates({
    store,
    release,
    feedAddress,
    handle,
    record,
    busy: () => !!(current || closing || quitting),
    parent: () => window
  })
  handle('scan', scan)
  handle('inspect', (value) => {
    const row = lookup(value)
    return row ? publicPair(row.address).origin : ''
  })
  handle('connect', connect)
  handle('disconnect', () => stop())
  handle('logs', () => shell.openPath(logs))
  handle('copy', () => {
    if (!current?.control) return false
    clipboard.writeText(current.control)
    record('copied')
    return true
  })

  Menu.setApplicationMenu(
    process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null
  )
  window = new BrowserWindow({
    title: 'Tilto Board',
    width: 450,
    height: 604,
    minWidth: 380,
    minHeight: 420,
    useContentSize: true,
    show: false,
    backgroundColor: '#0c1817',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: !app.isPackaged
    }
  })
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.session.setPermissionRequestHandler((_, __, answer) => answer(false))
  contents.on('render-process-gone', () => app.quit())
  contents.on('unresponsive', () => void stop('internal'))
  contents.on('did-start-loading', () => void stop('local'))
  powerMonitor.on('suspend', () => void stop('suspended'))
  app.on('second-instance', () => {
    window.restore()
    window.focus()
  })
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    app.quit()
  })
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    stop('quit').finally(async () => {
      record('exit')
      await log.close()
      if (uploads.size) await Promise.race([Promise.all(uploads), new Promise((resolve) => setTimeout(resolve, 1800))])
      app.quit()
    })
  })
  await window.loadFile(page)
  release.confirm?.()
  window.show()
}
