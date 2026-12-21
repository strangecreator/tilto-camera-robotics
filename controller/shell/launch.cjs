const path = require('node:path')
const { readFileSync } = require('node:fs')

const { app } = require('electron')

app.enableSandbox()
app.setName('Tilto Board')

if (!app.requestSingleInstanceLock()) app.quit()
else launch()

function launch() {
  const root = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../desktop/shell')
  const bundle = app.isPackaged ? path.join(root, 'board.asar') : path.resolve(__dirname, '../.private/board.asar')
  const { releaseStore, feedAddress } = require(path.join(root, 'updates.cjs'))
  const store = releaseStore({
    product: 'tilto-board',
    directory: path.join(app.getPath('userData'), 'updates'),
    publicKey: readFileSync(path.join(root, 'publisher.pub'), 'utf8'),
    installed: app.getVersion()
  })
  const release = store.select(bundle)

  const { boot } = require(path.join(release.file, 'main.cjs'))
  boot({ store, release, feedAddress }).catch(() => app.exit(1))
}
