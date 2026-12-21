import path from 'node:path'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'

import { app, dialog } from 'electron'

export function registerUpdates({ store, release, feedAddress, handle, record, busy, parent }) {
  const file = path.join(app.getPath('userData'), 'settings.json')
  let feed = JSON.parse(readFileSync(path.join(import.meta.dirname, 'deployment.json'), 'utf8')).feed
  let approved,
    checking,
    installing = false

  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    feed = feedAddress(saved.feed)
  } catch (error) {
    if (error.code !== 'ENOENT') record('invalid_settings')
  }

  handle('settings', () => ({ feed, version: release.version }))
  handle('save', (input) => {
    if (installing || checking) return { error: 'Wait for the update check to finish.' }
    let next

    try {
      if (typeof input !== 'string' || input.length > 2048) throw Error()
      next = feedAddress(input.trim())
    } catch {
      return { error: 'Enter an HTTPS directory without credentials, parameters or fragments.' }
    }

    try {
      writeFileSync(file + '.tmp', JSON.stringify({ feed: next }), { mode: 0o600 })
      renameSync(file + '.tmp', file)
    } catch {
      return { error: 'Could not save settings. Check the folder permissions.' }
    }

    feed = next
    approved = null
    record('feed_changed')
    return { feed }
  })

  async function check() {
    approved = null
    record('update_check')

    try {
      approved = await store.check(feed, release.version)
      record('update_checked', { available: approved?.manifest.version ?? null })
      return { available: approved?.manifest.version }
    } catch (error) {
      record('update_check_failed', { type: error.name })
      return { error: 'Could not verify updates. Check the connection and directory.' }
    }
  }

  handle('check', () => {
    if (!feed) return { error: 'Enter the Board update directory in Settings.' }
    if (installing) return { error: 'Installation in progress.' }
    checking ??= check().finally(() => (checking = null))
    return checking
  })

  handle('install', async (version) => {
    if (!approved || approved.manifest.version !== version || installing || checking) return { error: 'Check for updates again.' }
    if (busy()) return { error: 'Disconnect the board to install.' }

    installing = true
    try {
      const { response } = await dialog.showMessageBox(parent(), {
        type: 'question',
        buttons: ['Cancel', 'Update and restart'],
        cancelId: 0,
        defaultId: 1,
        message: 'Install Tilto Board ' + version + '?',
        detail: 'Tilto Board will restart after verifying the download.'
      })

      if (response !== 1) {
        record('update_cancelled')
        installing = false
        return {}
      }

      record('update_approved', { version })
      await store.stage(approved, release.version)
      record('update_staged', { version })
      app.relaunch()
      app.quit()
      return { restarting: true }
    } catch (error) {
      installing = false
      record('update_failed', { type: error.name })
      return { error: 'Update failed. The current version will stay installed.' }
    }
  })

  return () => installing
}
