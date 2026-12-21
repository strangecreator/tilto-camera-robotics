import { readFile, mkdir, writeFile } from 'node:fs/promises'

import { archiveName, authenticate, signRelease } from '../shell/updates.cjs'

const keyPath = process.env.TILTO_SIGNING_KEY

if (!keyPath) throw new Error('Set TILTO_SIGNING_KEY to the publisher private key path.')

await import('./bundle.mjs')

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const publisher = await readFile('shell/publisher.pub', 'utf8')
const bytes = await readFile('generated/receiver.asar')
const signature = signRelease(version, bytes, await readFile(keyPath))

authenticate(signature, publisher)

const name = archiveName(signature)

await mkdir('update-feed', { recursive: true })
await writeFile(`update-feed/${name}`, bytes)
await writeFile('update-feed/latest.json', JSON.stringify(signature, null, 2) + '\n')
console.log(`Upload ${name} first, then latest.json to your update directory.`)
