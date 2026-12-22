import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'

const release = /^Tilto-(Board-)?((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2})$/
const root = join(import.meta.dirname, '..')
const receiverUpdates = new Map([
  ['0.1.1', 'a2572da82b878397c3047be74d7e917eee35ccdb4f19d661188308ed6fd83f35'],
  ['0.1.9', '70cef15f3cfce8dd15c585fd4751fa2c4dce4c763c75197e74e2518a01aabbe7'],
  ['0.1.10', '57f6e3ad8cfe3fe3729b4ba5da1765b2566b84172eb01ad22fbe6866d4e050aa'],
  ['0.1.11', '229c3ed1ccb39b83c4cbc9ed2c4daaeda3787517952b026817b8789585c8ebd6'],
  ['0.1.12', '7a56428b3ba374bfb5af04ba29984471b99784f12275c643b2ffc75d457ef926'],
  ['0.1.13', '33c460d5a6160fc283462ddd5b8286b0e4bc0f6989304b568918580fd2bb141d']
])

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
  const targets = platforms(board)
  const files = []

  const available = new Set([...entries, ...hashes.map(match => match?.[2])])
  const includes = start => [...targets.keys()].some(suffix => available.has(start + suffix))
  const revised = board && includes(prefix + 'r2-')
  if (revised && includes(prefix)) throw new Error('Mixed Board package revisions for ' + version)

  // Only inspect the exact installer names for this product and release.
  for (const [suffix, [os, arch]] of targets) {
    const name = prefix + (revised ? 'r2-' : '') + suffix
    if (!available.has(name)) continue
    const sums = hashes.filter(match => match?.[2] === name)
    if (sums.length !== 1) throw new Error('Expected exactly one checksum for ' + name)

    files.push(await verify(directory, name, os, arch, sums[0][1]))
  }
  if (!files.length) throw new Error('No installers found for ' + prefix.slice(0, -1))
  return { version, files }
}

function history(product, entries) {
  const versions = new Map()
  for (const entry of entries) {
    const previous = versions.get(entry.version)
    if (previous && !isDeepStrictEqual(previous, entry)) {
      // A new packaging revision supersedes the original across all platforms.
      const revised = file => file.name.startsWith('Tilto-Board-' + entry.version + '-r2-')
      const replaces = name => entry.files.some(file => file.name.replace('-r2-', '-') === name)
      if (product !== 'Board' || !entry.files.every(revised) || !previous.files.every(file => replaces(file.name))) {
        throw new Error('Conflicting ' + product + ' packages for ' + entry.version)
      }
    }

    versions.set(entry.version, entry)
  }

  return [...versions.values()].sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))
}

export async function releases(directory, feed, { product, previous = {} } = {}) {
  if (product !== undefined && !['receiver', 'board'].includes(product)) throw new Error('Choose receiver or board.')
  const receiver = []
  const board = []
  const entries = await readdir(directory, { withFileTypes: true })

  for (const entry of entries) {
    const match = entry.name.match(release)
    if (!entry.isDirectory() || !match) continue
    const [, standaloneBoard, version] = match
    const folder = join(directory, entry.name)

    if (standaloneBoard) {
      if (product !== 'receiver') board.push(await installers(folder, version, true))
      continue
    }

    if (product !== 'board' && !receiverUpdates.has(version)) receiver.push(await installers(folder, version, false))
  }

  if (!receiver.length && !board.length) throw new Error('Select the outputs folder containing the Tilto releases.')
  if (feed && receiver.length) {
    // These versions ship through the in-app updater. Keep the platform download on the latest installer.
    for (const [version, digest] of receiverUpdates) {
      const file = await verify(feed, 'Tilto-' + version + '.asar', 'update', 'universal', digest)
      receiver.push({ version, files: [file] })
    }
  }

  return {
    receiver: history('Receiver', [...(previous.receiver ?? []), ...receiver]),
    board: history('Board', [...(previous.board ?? []), ...board])
  }
}

if (import.meta.main) {
  const [, , directory, product] = process.argv
  if (!directory || process.argv.length > 4) throw new Error('Usage: node scripts/downloads.mjs ../outputs [receiver|board]')

  const downloads = join(root, 'site/downloads')
  const catalog = join(downloads, 'releases.json')
  const previous = product ? JSON.parse(await readFile(catalog, 'utf8')) : {}
  const feed = product ? undefined : join(root, 'desktop/update-feed')
  const manifest = await releases(directory, feed, { product, previous })

  await mkdir(downloads, { recursive: true })
  await writeFile(catalog, JSON.stringify(manifest, null, 2) + '\n')
}
