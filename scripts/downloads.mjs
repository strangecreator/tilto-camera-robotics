import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'

const release = /^Tilto-(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/
const root = join(import.meta.dirname, '..')
const update = 'Tilto-0.1.1.asar'
const updateHash = 'a2572da82b878397c3047be74d7e917eee35ccdb4f19d661188308ed6fd83f35'

function platforms(board) {
  const targets = new Map()
  if (board) targets.set('Setup.exe', ['win', 'universal'])

  for (const arch of ['arm64', 'x64']) {
    targets.set('mac-' + arch + (board ? '.app.zip' : '.zip'), ['mac', arch])
    if (!board) targets.set('win-' + arch + '.zip', ['win', arch])
    targets.set('linux-' + arch + '.tar.gz', ['linux', arch])
  }
  return targets
}

async function verify(directory, name, os, arch, expected) {
  const path = join(directory, name)
  const info = await lstat(path)
  if (!info.isFile() || !info.size) throw new Error('Expected a regular, nonempty release file for ' + name)

  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  const sha256 = hash.digest('hex')
  if (sha256 !== expected) throw new Error('Checksum mismatch for ' + name)

  return { name, os, arch, bytes: info.size, sha256 }
}

async function installers(directory, version, board) {
  const prefix = (board ? 'Tilto-Board-' : 'Tilto-') + version + '-'
  const entries = new Set(await readdir(directory))
  const lines = (await readFile(join(directory, 'SHA256SUMS'), 'utf8')).split(/\r?\n/)
  const hashes = lines.map(line => line.match(/^([a-f0-9]{64}) +\*?(.+)$/))
  const files = []

  // Only inspect the exact installer names for this product and release.
  for (const [suffix, [os, arch]] of platforms(board)) {
    const name = prefix + suffix
    const sums = hashes.filter(match => match?.[2] === name)
    if (!entries.has(name) && !sums.length) continue
    if (sums.length !== 1) throw new Error('Expected exactly one checksum for ' + name)

    files.push(await verify(directory, name, os, arch, sums[0][1]))
  }
  if (!files.length) throw new Error('No installers found for ' + prefix.slice(0, -1))
  return { version, files }
}

export async function releases(directory, feed) {
  const receiver = []
  const board = []
  const entries = await readdir(directory, { withFileTypes: true })

  for (const entry of entries) {
    if (!entry.isDirectory() || !release.test(entry.name)) continue
    const version = entry.name.slice('Tilto-'.length)
    if (version === '0.1.1') continue

    const folder = join(directory, entry.name)
    receiver.push(await installers(folder, version, false))
    if ((await readdir(folder)).includes('Board')) {
      const path = join(folder, 'Board')
      if (!(await lstat(path)).isDirectory()) throw new Error('Expected a Board directory for ' + version)
      board.push(await installers(path, version, true))
    }
  }

  if (!receiver.length) throw new Error('Select the outputs folder containing the Tilto releases.')
  if (feed) {
    // The only published 0.1.1 artifact was an update. Its original installer was a local test build.
    const file = await verify(feed, update, 'update', 'universal', updateHash)
    receiver.push({ version: '0.1.1', files: [file] })
  }

  const newest = (a, b) => b.version.localeCompare(a.version, 'en', { numeric: true })
  return { receiver: receiver.sort(newest), board: board.sort(newest) }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/downloads.mjs ../outputs')
  const manifest = await releases(process.argv[2], join(root, 'desktop/update-feed'))

  const downloads = join(root, 'site/downloads')
  await mkdir(downloads, { recursive: true })
  await writeFile(join(downloads, 'releases.json'), JSON.stringify(manifest, null, 2) + '\n')
}
