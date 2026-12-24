import { el, track, clamp } from './instruments.js'
import { serverAddress } from '/shared/meeting.js'
import deployment from './deployment.json' with { type: 'json' }
import { migrateServer } from './server-settings.js'
import { setLanguage, setLabel, setText } from '/shared/language.js'

export { deployment }

export const defaults = {
  language: '',
  armSide: 'right',
  armVisible: true,
  flippedPhone: false,
  levelHorizon: true,
  speed: 1,
  steady: 'steady',
  strength: 90,
  smoothing: 180,
  margin: 7,
  server: deployment.server || '',
  feed: deployment.feed || '',
  instruments: true,
  fill: false,
  volume: 80,
  sensitivity: 1
}

const store = 'tilto.receiver.v1'
export const settings = { ...defaults }

try {
  const previous = JSON.parse(localStorage.getItem(store))
  const saved = migrateServer(previous, deployment)

  // Previous releases saved empty addresses even if the user had never configured them.
  for (const key of Object.keys(defaults)) {
    if (typeof saved?.[key] !== typeof defaults[key]) continue
    if (key === 'server' && !saved.server && !saved.configured) continue
    if (key === 'feed' && !saved.feed && !saved.server && !saved.configured) continue
    settings[key] = saved[key]
  }
  if (saved !== previous) localStorage.setItem(store, JSON.stringify(saved))
} catch {
  // A fresh profile can always open a pasted meeting URL.
}

settings.speed = clamp(settings.speed, 0.1, 1)
settings.volume = clamp(settings.volume, 0, 100)

export function save(onError) {
  try {
    localStorage.setItem(store, JSON.stringify({ ...settings, configured: true, deploymentServer: deployment.server }))
  } catch {
    onError('Settings are available for this session only.')
  }
}

function directory(origin) {
  if (!origin) return ''
  try {
    return serverAddress(origin) + '/updates/'
  } catch {
    return ''
  }
}

export function updateDirectory() {
  return settings.feed || directory(settings.server)
}

const fields = ['language', 'server', 'feed', 'instruments', 'fill', 'volume', 'sensitivity']

function values() {
  const next = {}
  for (const key of fields) {
    const input = el(key)
    next[key] =
      input.type === 'checkbox' ? input.checked : input.type === 'range' ? Number(input.value) : input.value.trim()
  }

  return next
}

export function preferences(arm, applied, message) {
  let linked, original

  function edit(event) {
    const server = el('server').value.trim()
    const feed = el('feed')

    if (event?.target === el('language')) setLanguage(event.target.value)
    if (event?.target === feed) linked = feed.value.trim() === directory(server)
    if (linked && event?.target === el('server')) feed.value = directory(server)

    const current = values()
    const changed = fields.some((key) => original[key] !== current[key])

    setText(el('error'), '')
    el('cancel').disabled = el('save').disabled = !changed

    for (const slider of el('options').querySelectorAll('input[type=range]')) track(slider)
  }

  function panel(open) {
    if (open) arm.stop()

    setLanguage(settings.language)
    setText(el('panelTitle'), open ? 'Settings' : 'Meeting')
    el('controls').hidden = open
    el('preferences').hidden = !open
    el('settings').setAttribute('aria-pressed', String(open))
    setLabel(el('settings'), open ? 'Back to meeting' : 'Settings')

    if (open) {
      el('settingsBody').scrollTop = 0

      for (const key of fields) {
        const prop = typeof defaults[key] === 'boolean' ? 'checked' : 'value'
        el(key)[prop] = key === 'feed' ? updateDirectory() : settings[key]
      }

      linked = !settings.feed
      original = values()
      edit()
    }

    arm.draw()
  }

  el('settings').onclick = () => panel(el('preferences').hidden)
  el('cancel').onclick = () => panel(false)
  el('options').oninput = el('options').onchange = edit
  el('options').onsubmit = (event) => {
    event.preventDefault()
    if (el('save').disabled) return

    const next = values()
    try {
      if (next.server) next.server = serverAddress(next.server)
      if (next.feed) next.feed = serverAddress(next.feed, true)
      if (next.feed === directory(next.server)) next.feed = ''
    } catch (error) {
      setText(el('error'), error.message)
      return
    }

    const previous = updateDirectory()
    Object.assign(settings, next)
    save(message)
    panel(false)
    applied(previous !== updateDirectory())
  }

  return panel
}
