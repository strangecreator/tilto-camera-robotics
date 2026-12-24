import { languages, chooseLanguage, initLanguage as translate, setLanguage } from '../shared/language.js'

export { chooseLanguage, setLabel, setText, t } from '../shared/language.js'

const preference = 'tilto.language'
const pages = new Set(['/', '/demo/', '/downloads/', '/meetings/'])

export function linkedLanguage(params) {
  for (const key of ['lang', 'ln']) {
    const code = params.get(key)?.toLowerCase()

    if (Object.hasOwn(languages, code)) return code
  }
}

function updateLinks(locale) {
  const current = new URL(location.href)
  const params = current.searchParams

  // Keep old meeting invitations query-free so they still open in earlier Receivers.
  if (pages.has(current.pathname) || params.has('lang') || params.has('ln')) {
    params.delete('ln')
    params.set('lang', locale)

    if (current.href !== location.href) history.replaceState(history.state, '', current)
  }

  for (const link of document.querySelectorAll('a[href^="/"]:not([download])')) {
    if (link.origin !== location.origin || !pages.has(link.pathname)) continue

    const url = new URL(link.href)
    url.searchParams.set('lang', locale)
    link.setAttribute('href', url.pathname + url.search + url.hash)
  }
}

function readPreference() {
  let saved

  try {
    saved = localStorage.getItem(preference)
  } catch {
    // The picker also works when storage is disabled.
  }

  return chooseLanguage(saved, navigator.languages || [navigator.language])
}

function showSelection() {
  const locale = document.documentElement.lang
  updateLinks(locale)

  const picker = document.querySelector('.language')
  const trigger = picker.querySelector('button')
  const label = locale === 'ru' ? 'Язык' : 'Language'
  trigger.querySelector('span').textContent = locale.toUpperCase()
  trigger.setAttribute('aria-label', label + ' · ' + languages[locale])
  picker.querySelector('[role=group]').setAttribute('aria-label', label)

  for (const option of picker.querySelectorAll('[lang]')) {
    option.setAttribute('aria-pressed', String(option.lang === locale))
  }
}

export function initLanguage(russian) {
  const picker = document.querySelector('.language')

  // An older cached page can request a newer script during deployment.
  if (!picker) return

  function requested() {
    // Read storage even for shared links so WebKit subscribes to changes from other tabs.
    const fallback = readPreference()

    return linkedLanguage(new URLSearchParams(location.search)) || fallback
  }

  translate(russian, requested())
  picker.innerHTML = `
    <button type="button" class="language-toggle" aria-expanded="false" aria-controls="languages">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
        <ellipse cx="12" cy="12" rx="4.25" ry="9.5" />
        <path d="M2.5 12h19" />
      </svg>
      <span></span>
      <svg class="caret" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 6 4.5 4.5L12.5 6" /></svg>
    </button>
    <div id="languages" role="group" hidden></div>`

  const trigger = picker.querySelector('.language-toggle')
  const menu = picker.querySelector('#languages')

  function open(visible) {
    menu.hidden = !visible
    trigger.setAttribute('aria-expanded', String(visible))
  }

  for (const [code, name] of Object.entries(languages)) {
    const option = document.createElement('button')
    option.type = 'button'
    option.lang = code
    option.textContent = name
    option.onclick = () => {
      try {
        localStorage.setItem(preference, code)
      } catch {
        // Keep this selection for the current page.
      }

      setLanguage(code)
      open(false)
      trigger.focus({ preventScroll: true })
    }

    menu.append(option)
  }

  trigger.onclick = () => {
    trigger.focus({ preventScroll: true })
    open(menu.hidden)
  }

  picker.onkeydown = (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      open(false)
      trigger.focus()
      event.stopPropagation()
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      open(true)
      const next = event.key === 'ArrowDown'
      const adjacent = next ? event.target.nextElementSibling : event.target.previousElementSibling
      const edge = next ? menu.firstElementChild : menu.lastElementChild
      const target = event.target === trigger ? edge : adjacent || edge
      target.focus()
    }
  }

  function dismiss(event) {
    if (!menu.hidden && !picker.contains(event.target)) open(false)
  }

  document.addEventListener('pointerdown', dismiss)
  document.addEventListener('focusin', dismiss)
  window.addEventListener('storage', (event) => {
    if (event.key === preference || event.key === null) setLanguage(readPreference())
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) setLanguage(requested())
  })
  window.addEventListener('popstate', () => setLanguage(requested()))

  document.addEventListener('tilto:language', showSelection)
  showSelection()
}
