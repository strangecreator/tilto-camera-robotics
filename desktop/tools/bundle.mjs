import './arm-library.mjs'

import { join } from 'node:path'
import { cp, mkdir, rm, stat, writeFile } from 'node:fs/promises'

import { createPackage } from '@electron/asar'

import { serverAddress } from '../../shared/meeting.js'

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

// Ship editable defaults with this signed release. Never infer an update source from an invitation.
const deployment = {}
const { TILTO_MEETING_SERVER: server, TILTO_UPDATE_DIRECTORY: feed, TILTO_PREVIOUS_MEETING_SERVER: previous } = process.env

if (server) deployment.server = serverAddress(server)
if (feed) deployment.feed = serverAddress(feed, true)
if (previous) {
  if (!server) throw new Error('Provide the new meeting server when migrating a deployment.')
  deployment.previousServer = serverAddress(previous)
}

await writeFile(join(staging, 'receiver', 'deployment.json'), JSON.stringify(deployment, null, 2) + '\n')
await stat(join(staging, 'receiver', 'index.html'))
await createPackage(staging, join('generated', 'receiver.asar'))
