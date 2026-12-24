const path = require('node:path')
const { readFileSync } = require('node:fs')

const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } = require('electron')

const { releaseStore } = require('./updates.cjs')
const { ENTRY, serve } = require('./protocol.cjs')

protocol.registerSchemesAsPrivileged([
  { scheme: 'tilto', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
])

app.enableSandbox()

let window
let installing = false

function restrictSession(current) {
  const permissions = new Set([
    'clipboard-sanitized-write', 'fullscreen', 'local-network', 'local-network-access', 'pointerLock', 'screen-wake-lock'
  ])

  function allowed(page, permission) {
    return page && page === window?.webContents && page.getURL() === ENTRY && permissions.has(permission)
  }

  current.setPermissionCheckHandler(allowed)
  current.setPermissionRequestHandler((page, permission, respond) => respond(Boolean(allowed(page, permission))))
}

function trusted(event) {
  const frame = event.senderFrame

  if (event.sender !== window?.webContents || !frame || frame !== event.sender.mainFrame || frame.url !== ENTRY) {
    throw new Error('Only the desktop receiver may access updates.')
  }
}

function handleUpdates(store, version) {
  let available
  let sequence = 0

  ipcMain.handle('updates:check', async (event, url) => {
    trusted(event)

    if (installing) throw new Error('An update is in progress.')

    const request = ++sequence
    available = null

    const result = await store.check(url, version)

    if (request !== sequence || !result) return null

    available = result

    return { version: result.manifest.version }
  })

  ipcMain.handle('updates:install', async (event, language) => {
    trusted(event)

    if (installing || !available) throw new Error('Check for an update first.')

    const { manifest, url } = available
    const origin = new URL(url).origin
    const russian = language === 'ru'
    installing = true

    try {
      const answer = await dialog.showMessageBox(window, {
        type: 'question',
        message: russian ? `Установить TILTO ${manifest.version}?` : `Install TILTO ${manifest.version}?`,
        detail: russian
          ? `Загрузить обновление с ${origin} и перезапустить TILTO. Текущая встреча завершится.`
          : `Download from ${origin} and restart TILTO. This closes the current meeting.`,
        buttons: russian ? ['Установить и перезапустить', 'Отмена'] : ['Install and restart', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      })

      if (answer.response !== 0) return false

      window.setEnabled(false)
      window.setProgressBar(2)
      await store.stage(available, version)

      app.relaunch()
      app.quit()
      return true
    } finally {
      installing = false
      if (window && !window.isDestroyed()) {
        window.setEnabled(true)
        window.setProgressBar(-1)
      }
    }
  })
}

async function start() {
  const store = releaseStore({
    publicKey: readFileSync(path.join(__dirname, 'publisher.pub'), 'utf8'),
    directory: path.join(app.getPath('userData'), 'updates'),
    installed: app.getVersion()
  })

  const base = app.isPackaged ? path.join(process.resourcesPath, 'receiver.asar') : null
  const release = store.select(base)
  const roots = release.file
    ? { receiver: path.join(release.file, 'receiver'), shared: path.join(release.file, 'shared') }
    : { receiver: path.resolve(__dirname, '../renderer'), shared: path.resolve(__dirname, '../../shared') }

  protocol.handle('tilto', serve(roots))
  restrictSession(session.defaultSession)
  handleUpdates(store, release.version)

  const menu = process.platform === 'darwin'
    ? [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]
    : [{ role: 'editMenu' }, { role: 'windowMenu' }]

  Menu.setApplicationMenu(Menu.buildFromTemplate(menu))

  if (app.dock && !app.isPackaged) {
    app.dock.setIcon(path.join(__dirname, '../build/icon.png'))
  }

  window = new BrowserWindow({
    title: 'TILTO',
    icon: path.join(roots.shared, 'brand', 'tilto-symbol.png'),
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 660,
    backgroundColor: '#0d1a19',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: [`--tilto-build=${release.version}`],
      nodeIntegration: false,
      sandbox: true,
      contextIsolation: true,
      webSecurity: true,
      webviewTag: false,
      devTools: !app.isPackaged,
      spellcheck: false
    }
  })

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-attach-webview', event => event.preventDefault())
  window.once('ready-to-show', () => window.show())

  window.webContents.once('did-finish-load', () => release.confirm?.())

  try {
    await window.loadURL(ENTRY)
  } catch (error) {
    // Closing or reloading the window can interrupt the first navigation.
    if (error.code !== 'ERR_ABORTED') throw error
  }
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()

    window.focus()
  })

  app.on('window-all-closed', () => app.quit())

  app.whenReady().then(start).catch(async error => {
    await dialog.showMessageBox({ type: 'error', message: 'TILTO could not start', detail: error.message })
    app.quit()
  })
} else {
  app.quit()
}
