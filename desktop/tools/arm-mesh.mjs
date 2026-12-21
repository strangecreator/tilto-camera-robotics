import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { gunzipSync, gzipSync } from 'node:zlib'

import rig from '../../controller/src/geometry.json' with { type: 'json' }

const source = process.argv[2]
if (!source) throw new Error('Usage: node desktop/tools/arm-mesh.mjs <path to standalone movement HTML>')

const html = await readFile(source, 'utf8')

// Read the embedded data without executing the page or bundling the other variants.
function embedded(name) {
  const line = html.match(new RegExp(`^const ${name}=(.+);$`, 'm'))
  assert(line, `Missing embedded ${name}`)
  return JSON.parse(line[1])
}

const model = embedded('MEAS').modes.E
const meshes = embedded('MESHES')
const licenses = html.match(/<script[^>]*\bid="licenses"[^>]*>([\s\S]*?)<\/script>/)?.[1].trim()

assert(licenses?.includes('Apache License') && licenses.includes('The MIT License'), 'Missing source notices')
assert.deepEqual(model.hs, rig.hs)
assert.deepEqual(model.lens, rig.lens)
assert.deepEqual(model.objects.map(({ a, g, tag, lo, hi }) => ({ a, g, tag, lo, hi })), rig.objects)

// Each little-endian record holds n vertices (xyz at 50 units/mm, xyz normal at 1023 units)
// followed by count unsigned 16-bit indices. The dimensions must match the controller within half a quantization step.
function checkMesh({ tag, lo, hi }, n, bytes) {
  assert(Number.isInteger(n) && n > 0 && n <= 65536, `Invalid vertex count for ${tag}`)
  const count = (bytes.length - n * 12) / 2
  assert(count > 0 && count % 3 === 0, `Invalid triangle data for ${tag}`)

  for (let axis = 0; axis < 3; axis++) {
    let min = Infinity
    let max = -Infinity
    for (let i = axis * 2; i < n * 12; i += 12) {
      const position = bytes.readInt16LE(i) / 50
      min = Math.min(min, position)
      max = Math.max(max, position)
      assert(Math.abs(bytes.readInt16LE(i + 6)) <= 1023, `Invalid normal for ${tag}`)
    }
    assert(Math.abs(min - lo[axis]) <= 0.01 && Math.abs(max - hi[axis]) <= 0.01, `Unexpected bounds for ${tag}`)
  }
  for (let i = n * 12; i < bytes.length; i += 2) {
    assert(bytes.readUInt16LE(i) < n, `Invalid index for ${tag}`)
  }
  return count
}

const buffers = []
const parts = model.objects.map(part => {
  const { a, g, tag, v } = part
  assert(Number.isInteger(a) && a >= 0 && a <= 6, `Invalid joint for ${tag}`)
  const [n, data] = meshes[v]
  const bytes = gunzipSync(Buffer.from(data, 'base64'))
  const count = checkMesh(part, n, bytes)
  buffers.push(bytes)
  return { a, g, tag, n, count }
})

const data = gzipSync(Buffer.concat(buffers), { level: 9 }).toString('base64')
const notice = `TILTO Receiver • SO-101 Variant E

The receiver uses the Variant E meshes from the SO-101 movement demo.
The mesh bundle preserves the original vertices, normals and triangles.
TILTO repackaged the parts into a single compressed stream and supplies its own materials and lighting.

${licenses}
`

const directory = new URL('../renderer/model/', import.meta.url)
await mkdir(directory, { recursive: true })
await writeFile(new URL('arm.json', directory), JSON.stringify({ parts, data }) + '\n')
await writeFile(new URL('NOTICE.txt', directory), notice)
