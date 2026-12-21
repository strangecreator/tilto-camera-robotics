import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'

import { releases } from '../scripts/downloads.mjs'

const bytes = Buffer.from('sample')
const sha256 = createHash('sha256').update(bytes).digest('hex')

async function sample(t, name) {
  const root = await mkdtemp(join(tmpdir(), 'tilto-downloads-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const folder = join(root, 'Tilto-0.1.8')
  await installer(folder, name)
  return { root, folder }
}

async function installer(folder, name) {
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, name), bytes)
  await writeFile(join(folder, 'SHA256SUMS'), sha256 + '  ' + name + '\n')
}

test('download catalog separates products, uses numeric version order and excludes other exports', async t => {
  const name = 'Tilto-0.1.8-win-x64.zip'
  const board = 'Tilto-Board-0.1.9-Setup.exe'
  const { root, folder } = await sample(t, name)
  await installer(join(folder, 'Board'), 'Tilto-Board-0.1.8-Setup.exe')
  await installer(join(root, 'Tilto-Board-0.1.9'), board)
  await installer(join(root, 'Tilto-0.1.100'), 'Tilto-0.1.100-mac-arm64.zip')
  await installer(join(root, 'Tilto-0.1.11'), 'Tilto-0.1.11-mac-arm64.zip')
  await installer(join(root, 'Tilto-0.1.10'), 'Tilto-0.1.10-mac-arm64.zip')
  await installer(join(root, 'Tilto-0.1.1'), 'Tilto-0.1.1-mac-arm64.zip')
  await writeFile(join(folder, 'Tilto-0.1.8-source.zip'), bytes)
  await writeFile(join(folder, 'Tilto-0.1.8-win-x64-debug.zip'), bytes)

  const result = await releases(root)
  assert.deepEqual(result.receiver.map(release => release.version), ['0.1.100', '0.1.8'])
  assert.deepEqual(result.receiver[1].files, [{ name, os: 'win', arch: 'x64', bytes: bytes.length, sha256 }])
  assert.deepEqual(result.board.map(release => release.version), ['0.1.9'])
  assert.deepEqual(result.board[0].files, [{ name: board, os: 'win', arch: 'universal', bytes: bytes.length, sha256 }])
})

test('Board and Receiver publish independently without dropping either history', async t => {
  const { root, folder } = await sample(t, 'Tilto-0.1.8-win-x64.zip')
  const original = await releases(root)
  await rm(folder, { recursive: true })

  const first = join(root, 'Tilto-Board-0.1.1')
  await installer(first, 'Tilto-Board-0.1.1-Setup.exe')
  const standalone = await releases(root)
  assert.deepEqual(standalone.receiver, [])
  assert.deepEqual(standalone.board.map(row => row.version), ['0.1.1'])

  const added = await releases(root, undefined, { product: 'board', previous: original })
  assert.deepEqual(added.receiver, original.receiver)
  assert.deepEqual(added.board, standalone.board)

  await rm(first, { recursive: true })
  await installer(join(root, 'Tilto-0.2.0'), 'Tilto-0.2.0-win-x64.zip')
  await installer(join(root, 'Tilto-Board-0.1.10'), 'Tilto-Board-0.1.10-Setup.exe')
  const board = await releases(root, undefined, { product: 'board', previous: added })
  assert.deepEqual(board.receiver, original.receiver)
  assert.deepEqual(board.board.map(row => row.version), ['0.1.10', '0.1.1'])

  const receiver = await releases(root, undefined, { product: 'receiver', previous: added })
  assert.deepEqual(receiver.receiver.map(row => row.version), ['0.2.0', '0.1.8'])
  assert.deepEqual(receiver.board, standalone.board)
  await assert.rejects(releases(root, undefined, { product: 'other' }), /receiver or board/)
})

test('Board package revisions retire old filenames and preserve the signed app version', async t => {
  const { root, folder } = await sample(t, 'Tilto-0.1.8-win-x64.zip')
  const board = join(root, 'Tilto-Board-0.1.8')
  const original = 'Tilto-Board-0.1.8-Setup.exe'
  await installer(join(folder, 'Board'), original)
  assert.deepEqual((await releases(root)).board, [])
  await assert.rejects(releases(root, undefined, { product: 'board' }), /Select the outputs folder/)

  const previous = { board: [{ version: '0.1.8', files: [{ name: original }] }] }
  const files = ['Setup.exe', 'mac-x64.app.zip', 'mac-arm64.app.zip', 'linux-x64.tar.gz', 'linux-arm64.tar.gz']
    .map(suffix => 'Tilto-Board-0.1.8-r2-' + suffix)
  await mkdir(board)
  for (const name of files) await writeFile(join(board, name), bytes)
  await writeFile(join(board, 'SHA256SUMS'), files.map(name => sha256 + '  ' + name).join('\n'))

  const incomplete = { board: [{ version: '0.1.8', files: [{ name: 'Tilto-Board-0.1.8-linux-x64.tar.gz' }] }] }
  const linux = join(board, 'Tilto-Board-0.1.8-r2-linux-x64.tar.gz')
  await rm(linux)
  await writeFile(join(board, 'SHA256SUMS'), files.filter(name => !name.endsWith('linux-x64.tar.gz')).map(name => sha256 + '  ' + name).join('\n'))
  await assert.rejects(releases(root, undefined, { product: 'board', previous: incomplete }), /Conflicting Board packages/)
  await writeFile(linux, bytes)
  await writeFile(join(board, 'SHA256SUMS'), files.map(name => sha256 + '  ' + name).join('\n'))

  const result = await releases(root, undefined, { product: 'board', previous })
  assert.deepEqual(result.board.map(row => row.version), ['0.1.8'])
  assert.deepEqual(result.board[0].files.map(file => file.name).sort(), files.sort())
  assert.deepEqual(await releases(root, undefined, { product: 'board', previous: result }), result)

  await writeFile(join(board, original), bytes)
  await assert.rejects(releases(root), /Mixed Board package revisions/)
  await rm(board, { recursive: true })
  await installer(board, original)
  await assert.rejects(releases(root, undefined, { product: 'board', previous: result }), /Conflicting Board packages/)
})

test('reusing a published Board filename with changed bytes fails', async t => {
  const { root } = await sample(t, 'Tilto-0.1.8-win-x64.zip')
  const board = join(root, 'Tilto-Board-0.1.9')
  const name = 'Tilto-Board-0.1.9-Setup.exe'
  await installer(board, name)
  const previous = await releases(root)
  const replacement = createHash('sha256').update('replacement').digest('hex')
  await writeFile(join(board, name), 'replacement')
  await writeFile(join(board, 'SHA256SUMS'), replacement + '  ' + name + '\n')
  await assert.rejects(releases(root, undefined, { product: 'board', previous }), /Conflicting Board packages for 0.1.9/)
})

test('changed or unlisted packages and substituted historical updates fail verification', async t => {
  const name = 'Tilto-0.1.8-linux-arm64.tar.gz'
  const { root, folder } = await sample(t, name)
  await writeFile(join(root, 'Tilto-0.1.1.asar'), bytes)
  await assert.rejects(releases(root, root), /Checksum mismatch for Tilto-0.1.1.asar/)

  await writeFile(join(folder, name), 'changed')
  await assert.rejects(releases(root), /Checksum mismatch/)
  await writeFile(join(folder, 'SHA256SUMS'), '')
  await assert.rejects(releases(root), /one checksum/)
})
