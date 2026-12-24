import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'

import { build } from 'esbuild'

import { serverAddress } from '../../shared/meeting.js'
import { archiveName, authenticate, feedAddress, signRelease } from '../../desktop/shell/updates.cjs'

const desktop = createRequire(new URL('../../desktop/package.json', import.meta.url))
const { createPackage } = await import(desktop.resolve('@electron/asar'))
const [command, ...args] = process.argv.slice(2)
const target = '.private/board.asar'
const root = '.private/assets'
const feed = '.private/feed'
const { TILTO_MEETING_SERVER: server, TILTO_BOARD_UPDATE_DIRECTORY: directory, TILTO_SIGNING_KEY: key } = process.env
const address = directory || (server && new URL('/updates/board/', serverAddress(server)).href)

if (!['run', 'bundle', 'release'].includes(command)) throw Error('Choose run, bundle or release.')
if (command === 'release' && (!address || !key)) throw Error('Configure the update directory and signing key before release.')

await rm(root, { force: true, recursive: true })
await mkdir(root, { recursive: true })
await build({
  entryPoints: ['board/main.mjs'],
  outfile: join(root, 'main.cjs'),
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  bundle: true,
  minify: true,
  legalComments: 'eof',
  external: ['electron'],
  define: { 'import.meta.dirname': '__dirname', 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' }
})

await build({
  entryPoints: ['board/panel.js'],
  outfile: join(root, 'panel.js'),
  platform: 'browser',
  format: 'iife',
  bundle: true,
  minify: true
})

for (const name of ['index.html', 'style.css', 'preload.cjs']) await cp(join('board', name), join(root, name))
for (const name of ['ws', 'three']) await cp(join('node_modules', name, 'LICENSE'), join(root, name + '-license.txt'))

await cp('LICENSE-original-SO-ARM100.txt', join(root, 'LICENSE-original-SO-ARM100.txt'))
await cp('../shared/brand/tilto-horizontal.svg', join(root, 'tilto-horizontal.svg'))
await writeFile(join(root, 'deployment.json'), JSON.stringify({ feed: address ? feedAddress(address) : '' }))
await createPackage(root, target)

if (command === 'release') {
  const { version } = JSON.parse(await readFile('package.json', 'utf8'))
  const bytes = await readFile(target)
  const manifest = signRelease(version, bytes, await readFile(key), 'tilto-board')
  authenticate(manifest, await readFile('../desktop/shell/publisher.pub'), 'tilto-board')

  await mkdir(feed, { recursive: true })
  await writeFile(join(feed, archiveName(manifest)), bytes)
  await writeFile(join(feed, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log(archiveName(manifest), manifest.sha256)
}

if (command === 'run') {
  const app = spawn(desktop('electron'), ['.', ...args], { stdio: 'inherit' })
  app.on('exit', (code) => (process.exitCode = code ?? 1))
}
