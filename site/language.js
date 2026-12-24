const preference = 'tilto.language'
const languages = { en: 'English', ru: 'Русский' }
const originals = new WeakMap()
let locale = 'en'
let translations

export function chooseLanguage(saved, preferred) {
  if (Object.hasOwn(languages, saved)) return saved

  for (const tag of preferred) {
    const code = tag.split('-')[0].toLowerCase()

    if (Object.hasOwn(languages, code)) return code
  }

  return 'en'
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

export function t(english) {
  return locale === 'ru' && Object.hasOwn(translations, english) ? translations[english] : english
}

export function setText(element, english) {
  element.textContent = t(english)

  if (element.firstChild) originals.set(element.firstChild, english)
}

export function setLabel(element, english) {
  for (const name of ['title', 'aria-label']) {
    element.setAttribute(name, t(english))
    originals.set(element.getAttributeNode(name), english)
  }
}

// Bind only known copy at startup. Later switches leave form values, meeting codes and live readouts alone.
function translate(node, initial) {
  if (initial) {
    const english = node.nodeValue.trim().replace(/\s+/g, ' ')

    if (Object.hasOwn(translations, english)) originals.set(node, english)
  }

  const original = originals.get(node)

  if (original) {
    const value = node.nodeValue
    const translated = value.replace(value.trim(), () => t(original))

    if (value !== translated) node.nodeValue = translated
  }
}

function render(initial = false) {
  document.documentElement.lang = locale
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT)

  while (walker.nextNode()) translate(walker.currentNode, initial)

  for (const element of document.querySelectorAll('[title], [aria-label], [alt], [placeholder], meta[content]')) {
    for (const attr of element.attributes) {
      if (['title', 'aria-label', 'alt', 'placeholder', 'content'].includes(attr.name)) translate(attr, initial)
    }
  }

  const picker = document.querySelector('.language')
  const trigger = picker.querySelector('button')
  const label = locale === 'ru' ? 'Язык' : 'Language'
  trigger.querySelector('span').textContent = locale.toUpperCase()
  trigger.setAttribute('aria-label', label + ' · ' + languages[locale])
  picker.querySelector('[role=group]').setAttribute('aria-label', label)

  for (const option of picker.querySelectorAll('[lang]')) {
    option.setAttribute('aria-pressed', String(option.lang === locale))
  }

  if (!initial) document.dispatchEvent(new Event('tilto:language'))
}

function change(code) {
  if (locale === code) return

  locale = code
  render()
}

export function initLanguage(russian) {
  const picker = document.querySelector('.language')

  // An older cached page can request a newer script during deployment.
  if (!picker) return

  translations = russian
  locale = readPreference()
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

      change(code)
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
    if (event.key === preference || event.key === null) change(readPreference())
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) change(readPreference())
  })

  render(true)
}
