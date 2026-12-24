export const languages = { en: 'English', ru: 'Русский' }

const originals = new WeakMap()
let locale = 'en'
let translations = {}

export function chooseLanguage(saved, preferred = navigator.languages || [navigator.language]) {
  if (Object.hasOwn(languages, saved)) return saved

  for (const tag of preferred) {
    const code = tag.split('-')[0].toLowerCase()

    if (Object.hasOwn(languages, code)) return code
  }

  return 'en'
}

export function t(english, values) {
  const text = locale === 'ru' && Object.hasOwn(translations, english) ? translations[english] : english

  return values ? text.replace(/\{(\w+)\}/g, (token, key) => values[key] ?? token) : text
}

function bind(node, english, values) {
  if (!node) return

  const previous = originals.get(node)

  if (previous?.english !== english || previous?.values !== values) originals.set(node, { english, values })
}

export function setText(element, english, values) {
  const text = t(english, values)

  if (element.textContent !== text) element.textContent = text

  bind(element.firstChild, english, values)
}

export function setAttribute(element, name, english, values) {
  const text = t(english, values)

  if (element.getAttribute(name) !== text) element.setAttribute(name, text)

  bind(element.getAttributeNode(name), english, values)
}

export function setLabel(element, english) {
  setAttribute(element, 'title', english)
  setAttribute(element, 'aria-label', english)
}

// Only bind known copy. Leave form values, meeting codes and live readouts alone.
function translate(node, initial) {
  if (initial) {
    const english = node.nodeValue.trim().replace(/\s+/g, ' ')

    if (Object.hasOwn(translations, english)) bind(node, english)
  }

  const original = originals.get(node)

  if (original) {
    const value = node.nodeValue
    const translated = value.replace(value.trim(), () => t(original.english, original.values))

    if (value !== translated) node.nodeValue = translated
  }
}

function render(initial) {
  document.documentElement.lang = locale
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT)

  while (walker.nextNode()) translate(walker.currentNode, initial)

  for (const element of document.querySelectorAll('[title], [aria-label], [alt], [placeholder], meta[content]')) {
    for (const attr of element.attributes) {
      if (['title', 'aria-label', 'alt', 'placeholder', 'content'].includes(attr.name)) translate(attr, initial)
    }
  }

  if (!initial) document.dispatchEvent(new Event('tilto:language'))
}

export function initLanguage(russian, saved) {
  translations = russian
  locale = chooseLanguage(saved)
  render(true)
  return locale
}

export function setLanguage(code) {
  const next = chooseLanguage(code)

  if (locale === next) return

  locale = next
  render(false)
}
