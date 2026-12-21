import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { generateKeyPairSync } from 'node:crypto'

const destination = process.argv[2]

if (!destination) {
  throw new Error('Provide a private key path outside the repository.')
}

const root = resolve('..')
const target = resolve(destination)

if (target === root || target.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) {
  throw new Error('Keep the update signing key outside the repository.')
}

const pair = generateKeyPairSync('ed25519')
const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' })
const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' })

writeFileSync(target, privatePem, { flag: 'wx', mode: 0o600 })
writeFileSync('shell/publisher.pub', publicPem)
console.log('Public key written to shell/publisher.pub. Save the private key in a secret store.')
