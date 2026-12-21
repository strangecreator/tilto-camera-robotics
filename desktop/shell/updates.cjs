const path = require('node:path')
const { createHash, sign, verify } = require('node:crypto')

// Electron normally treats ASAR as a folder. Check its exact bytes before opening it.
const fs = process.versions.electron ? require('original-fs') : require('node:fs')

const RUNTIME = 1
const MAX_BYTES = 48 * 1024 * 1024
const VERSION = /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/

function feedAddress(input) {
  const url = new URL(input)
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)

  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Use HTTPS for the update server.')
  }

  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Use the update directory without credentials, parameters or fragments.')
  }

  if (!url.pathname.endsWith('/')) url.pathname += '/'

  return url.href
}

function newer(version, installed) {
  if (!VERSION.test(version) || !VERSION.test(installed)) {
    throw new Error('Invalid release version.')
  }

  const next = version.split('.').map(Number)
  const previous = installed.split('.').map(Number)

  for (let i = 0; i < next.length; i++) {
    if (next[i] !== previous[i]) return next[i] > previous[i]
  }

  return false
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function message({ product, runtime, version, size, sha256 }) {
  if (!['tilto-receiver', 'tilto-board'].includes(product) || !Number.isSafeInteger(runtime) || typeof version !== 'string' || !VERSION.test(version)) {
    throw new Error('Invalid Tilto release metadata.')
  }

  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Invalid release size or checksum.')
  }

  return Buffer.from(JSON.stringify({ product, runtime, version, size, sha256 }))
}

function signRelease(version, bytes, key, product = 'tilto-receiver') {
  const fields = { product, runtime: RUNTIME, version, size: bytes.length, sha256: digest(bytes) }

  return { ...fields, signature: sign(null, message(fields), key).toString('base64') }
}

function authenticate(manifest, key, product = 'tilto-receiver') {
  if (manifest.product !== product) throw new Error('This update belongs to a different Tilto app.')

  const canonical = message(manifest)

  if (!verify(null, canonical, key, Buffer.from(manifest.signature, 'base64'))) {
    throw new Error('The update signature does not match the Tilto publisher.')
  }

  if (manifest.runtime !== RUNTIME) {
    throw new Error('This release requires a new Tilto desktop installer.')
  }

  return { ...JSON.parse(canonical), signature: manifest.signature }
}

function archiveName(manifest) {
  const prefix = manifest.product === 'tilto-board' ? 'Tilto-Board-' : 'Tilto-'
  return prefix + manifest.version + '.asar'
}

function validateArchive(bytes, manifest) {
  if (bytes.length !== manifest.size || digest(bytes) !== manifest.sha256) {
    throw new Error('The received files differ from the signed release.')
  }
}

async function download(url, limit, timeout) {
  const response = await fetch(url, {
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(timeout)
  })

  if (!response.ok || !response.body) {
    throw new Error(`The update server returned HTTP ${response.status}.`)
  }

  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel()
    throw new Error('The update exceeds its allowed size.')
  }

  const chunks = []
  let length = 0

  for await (const chunk of response.body) {
    length += chunk.byteLength

    if (length > limit) throw new Error('The update exceeds its allowed size.')

    chunks.push(chunk)
  }

  return Buffer.concat(chunks, length)
}

function writeAtomically(filename, data) {
  const temp = filename + '.staging'

  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 })
  fs.writeFileSync(temp, data, { mode: 0o600, flush: true })
  fs.renameSync(temp, filename)
}

function releaseStore({ directory, publicKey, installed, product = 'tilto-receiver' }) {
  const active = path.join(directory, 'active.json')
  const pending = path.join(directory, 'pending.json')
  const archive = manifest => path.join(directory, manifest.sha256 + '.asar')

  function read(filename, base) {
    if (!fs.existsSync(filename)) return null

    try {
      if (fs.statSync(filename).size > 8192) return null

      const release = authenticate(JSON.parse(fs.readFileSync(filename, 'utf8')), publicKey, product)

      if (!newer(release.version, base)) return null

      const file = archive(release)

      if (fs.statSync(file).size !== release.size) return null

      validateArchive(fs.readFileSync(file), release)
      return { file, version: release.version }
    } catch {
      return null
    }
  }

  function select(baseAsset) {
    const current = read(active, installed) || { file: baseAsset, version: installed }
    const candidate = read(pending, current.version)

    if (!candidate) return current

    // Consume this launch attempt. A failed startup falls back on the next launch.
    const trial = path.join(directory, 'trial.json')

    fs.renameSync(pending, trial)

    return { ...candidate, confirm: () => fs.renameSync(trial, active) }
  }

  async function check(input, version) {
    const url = feedAddress(input)
    const raw = await download(new URL('latest.json', url), 8192, 10000)
    const manifest = authenticate(JSON.parse(raw.toString('utf8')), publicKey, product)

    return newer(manifest.version, version) ? { url, manifest } : null
  }

  async function stage(approved, version) {
    const manifest = authenticate(approved.manifest, publicKey, product)

    if (!newer(manifest.version, version)) throw new Error('Already up to date.')

    const url = new URL(archiveName(manifest), feedAddress(approved.url))
    const bytes = await download(url, manifest.size, 90000)

    validateArchive(bytes, manifest)
    writeAtomically(archive(manifest), bytes)
    writeAtomically(pending, JSON.stringify(manifest))
  }

  return { check, stage, select }
}

module.exports = {
  archiveName, authenticate, feedAddress, newer, releaseStore, signRelease, validateArchive
}
