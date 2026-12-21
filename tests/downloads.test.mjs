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
  const board = 'Tilto-Board-0.1.8-Setup.exe'
  const { root, folder } = await sample(t, name)
  await installer(join(folder, 'Board'), board)
  await installer(join(root, 'Tilto-0.1.10'), 'Tilto-0.1.10-mac-arm64.zip')
  await installer(join(root, 'Tilto-0.1.1'), 'Tilto-0.1.1-mac-arm64.zip')
  await writeFile(join(folder, 'Tilto-0.1.8-source.zip'), bytes)
  await writeFile(join(folder, 'Tilto-0.1.8-win-x64-debug.zip'), bytes)

  const result = await releases(root)
  assert.deepEqual(result.receiver.map(release => release.version), ['0.1.10', '0.1.8'])
  assert.deepEqual(result.receiver[1].files, [{ name, os: 'win', arch: 'x64', bytes: bytes.length, sha256 }])
  assert.deepEqual(result.board[0].files, [{ name: board, os: 'win', arch: 'universal', bytes: bytes.length, sha256 }])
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
