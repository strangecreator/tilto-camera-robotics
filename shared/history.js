// Keep a bounded on-device copy even during a network outage or a failed join.
// The relay keeps the longer history. The database never stores meeting credentials.
const limit = 14400
let database

async function store(mode) {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const open = indexedDB.open('tilto.diagnostics', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('events', { autoIncrement: true })
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
  }
  const db = await database
  return db.transaction('events', mode).objectStore('events')
}

export async function remember(record) {
  try {
    const events = await store('readwrite')
    const request = events.add(record)
    request.onsuccess = () => {
      const oldest = request.result - limit
      if (oldest > 0) events.delete(IDBKeyRange.upperBound(oldest))
    }
  } catch {
    // Private browsing or a full disk must leave the video and remote diagnostics running.
  }
}

export async function downloadDiagnostics() {
  const events = await store('readonly')
  const rows = await new Promise((resolve, reject) => {
    const request = events.getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  if (!rows.length) return 0

  const link = document.createElement('a')
  const content = new Blob([JSON.stringify(rows)], { type: 'application/json' })
  link.href = URL.createObjectURL(content)
  link.download = 'Tilto-diagnostics-' + new Date().toISOString().replaceAll(':', '-') + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  return rows.length
}
