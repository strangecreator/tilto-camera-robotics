// Bundle local ES modules for the sandboxed renderer and the loopback development page.
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const source = join(import.meta.dirname, '../node_modules/three')
const output = join(import.meta.dirname, '../renderer/vendor')
await mkdir(output, { recursive: true })

for (const name of ['three.core.min.js', 'three.module.min.js']) {
  await copyFile(join(source, 'build', name), join(output, name))
}
await copyFile(join(source, 'LICENSE'), join(output, 'three-license.txt'))
