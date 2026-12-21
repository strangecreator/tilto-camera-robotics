import { join } from 'node:path'
import { cp, mkdir, rm, stat } from 'node:fs/promises'

import { createPackage } from '@electron/asar'

const staging = join('generated', 'assets')
const files = { receiver: 'renderer', shared: '../shared' }

await rm(staging, { recursive: true, force: true })
await mkdir(staging, { recursive: true })

for (const [area, directory] of Object.entries(files)) {
  await cp(directory, join(staging, area), {
    recursive: true,
    filter: path => !/(^|[/\\])\.[^/\\]+$/.test(path)
  })
}

await stat(join(staging, 'receiver', 'index.html'))
await createPackage(staging, join('generated', 'receiver.asar'))
