import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { basename, join, resolve } from 'node:path'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'

import { authenticate, validateArchive } from '../../desktop/shell/updates.cjs'

process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
process.env.COPYFILE_DISABLE = '1'
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= '1'
process.env.GOMAXPROCS ??= '2'

const desktop = createRequire(new URL('../../desktop/package.json', import.meta.url))
const { Arch, Platform, build } = desktop('electron-builder')
const { listPackage, extractFile } = await import(desktop.resolve('@electron/asar'))
const root = resolve(import.meta.dirname, '..')
const shell = resolve(root, '../desktop/shell')
const icon = resolve(root, '../desktop/build/icon.png')
const launcher = join(root, 'shell/launch.cjs')
const board = join(root, '.private/board.asar')
const publisher = await readFile(join(shell, 'publisher.pub'))
const manifest = JSON.parse(await readFile(join(root, '.private/feed/latest.json'), 'utf8'))
const { version, productName, author, description, main } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const output = join(root, 'dist', 'Tilto-Board-' + version)
const prefix = 'Tilto-Board-' + version
const installer = prefix + '-Setup.exe'
const windows = Platform.WINDOWS
const targets = {
  win: windows.createTarget('nsis', Arch.x64, Arch.arm64),
  'mac-arm64': Platform.MAC.createTarget('dir', Arch.arm64),
  'mac-x64': Platform.MAC.createTarget('dir', Arch.x64),
  'linux-x64': Platform.LINUX.createTarget('dir', Arch.x64),
  'linux-arm64': Platform.LINUX.createTarget('dir', Arch.arm64)
}
const selected = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(targets)
for (const name of selected) assert(Object.hasOwn(targets, name), 'Unknown package target ' + name)

assert.equal(main, 'shell/launch.cjs')
assert.equal(version, manifest.version)
authenticate(manifest, publisher, 'tilto-board')
validateArchive(await readFile(board), manifest)
assert(listPackage(board).includes('/main.cjs'))

await mkdir(output, { recursive: true, mode: 0o700 })
const stage = await mkdtemp(join(output, '.launcher-'))
const artifacts = []

async function prepare({ appOutDir, arch, electronPlatformName }) {
  const match = electronPlatformName + '-' + Arch[arch]
  const resources =
    electronPlatformName === 'darwin'
      ? join(appOutDir, productName + '.app/Contents/Resources')
      : join(appOutDir, 'resources')
  const bundle = join(resources, 'app.asar')

  assert.deepEqual(listPackage(bundle).sort(), ['/package.json', '/shell', '/shell/launch.cjs'])
  assert(extractFile(bundle, main).equals(await readFile(launcher)))
  for (const file of ['publisher.pub', 'updates.cjs']) await copyFile(join(shell, file), join(resources, file))
  await copyFile(board, join(resources, 'board.asar'))
  validateArchive(await readFile(join(resources, 'board.asar')), manifest)
  const station = join(root, '.private/board', match)
  const adapter = JSON.parse(await readFile(join(station, 'adapter.json'), 'utf8'))
  assert.deepEqual(Object.keys(adapter).sort(), ['pid_hex', 'serial_sha256', 'vid_hex'], 'Rebuild USB resources before publishing.')
  assert.match(adapter.serial_sha256, /^[a-f0-9]{64}$/)
  await cp(station, join(resources, 'station'), { recursive: true })
}

async function packageTarget(target) {
  await build({
    projectDir: stage,
    publish: 'never',
    targets: targets[target],
    config: {
      appId: 'robotics.tilto.board',
      productName,
      electronVersion: desktop('./node_modules/electron/package.json').version,
      directories: { output },
      asar: true,
      files: [main, 'package.json'],
      npmRebuild: false,
      afterPack: prepare,
      mac: { icon, category: 'public.app-category.utilities', identity: '-', notarize: false, hardenedRuntime: false },
      win: { icon, signExecutable: false },
      nsis: {
        artifactName: installer,
        buildUniversalInstaller: true,
        oneClick: true,
        perMachine: false,
        packElevateHelper: false,
        differentialPackage: false
      },
      toolsets: { nsis: '1.2.1' },
      linux: { icon, executableName: 'tilto-board', category: 'Utility' }
    }
  })

  if (target === 'win') return installer

  const name = prefix + '-' + target
  const folder = target.replace('-x64', '')
  const run = (binary, args, cwd) => execFileSync(binary, args, { cwd, stdio: 'inherit' })

  if (target.startsWith('mac-')) {
    const dir = join(output, folder)
    const file = name + '.app.zip'
    const app = productName + '.app'
    run('codesign', ['--verify', '--strict', '--deep', app], dir)
    await rm(join(output, file), { force: true })
    run('zip', ['-rqyX', '-1', '../' + file, app], dir)
    return file
  }

  const file = name + '.tar.gz'
  // BSD tar preserves permissions and symlinks, with neutral ownership and no macOS metadata.
  const flags = ['--no-xattrs', '--no-mac-metadata', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root']
  const unpacked = folder + '-unpacked'
  run(
    'tar',
    [...flags, '--options', 'gzip:compression-level=1', '-czf', file, '-s', ',^' + unpacked + ',' + name + ',', unpacked],
    output
  )
  return file
}

try {
  // Stage a minimal package to keep controller dependencies and private build inputs outside app.asar.
  const metadata = {
    name: 'tilto-board',
    version,
    productName,
    author,
    description,
    main,
    private: true,
    license: 'UNLICENSED'
  }
  await mkdir(join(stage, 'shell'))
  await copyFile(launcher, join(stage, main))
  await writeFile(join(stage, 'package.json'), JSON.stringify(metadata))

  for (const target of selected) {
    const name = await packageTarget(target)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(output, name))) hash.update(chunk)
    const line = hash.digest('hex') + '  ' + basename(name)
    artifacts.push(line)
    console.log(line)
  }
  if (Object.keys(targets).every((key) => selected.includes(key))) {
    await writeFile(join(output, 'SHA256SUMS'), artifacts.join('\n') + '\n')
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
