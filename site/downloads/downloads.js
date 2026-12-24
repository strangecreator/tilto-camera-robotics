import russian from './ru.js'
import { initLanguage, setText, t } from '../language.js'

initLanguage(russian)

const one = (selector) => document.querySelector(selector)
const products = { receiver: 'Tilto Receiver', board: 'Tilto Board' }
const systems = { win: 'Windows', mac: 'macOS', linux: 'Linux', update: 'Update only' }
const switches = document.querySelectorAll('[data-os]')
const problem = one('.problem')
const notes = {
  receiver: {
    '0.1.21': 'English and Russian in Settings. Look is now Mouse.',
    '0.1.20': 'Improved framing with Flipped phone and help when torque release is locked',
    '0.1.19': 'Recover control after brief delays with Board 0.1.12',
    '0.1.18': 'Look, Tilt and Roll now follow the flipped lens',
    '0.1.17': 'Changed vertical Look controls for flipped phones',
    '0.1.16': 'Auto roll correction and a collapsible control panel',
    '0.1.15': 'Automatic retry for interrupted update checks',
    '0.1.14': 'New meeting server address and flipped phone controls',
    '0.1.13': 'Flipped phone controls and 3D preview',
    '0.1.12': 'Renamed the model panel to 3D view',
    '0.1.11': 'Hide or zoom the 3D arm view',
    '0.1.10': 'Live 3D arm view',
    '0.1.9': 'More space above Join',
    '0.1.8': 'Separate meeting and control codes',
    '0.1.7': 'Camera and microphone controls',
    '0.1.6': 'Stream recovery and simpler pairing',
    '0.1.5': 'Video recovery at low frame rates',
    '0.1.4': 'Connection recovery and arm controls',
    '0.1.3': 'New app icon',
    '0.1.2': 'Updated interface colors',
    '0.1.1': 'In-app update',
    '0.1.0': 'First release'
  },
  board: {
    '0.1.14': 'Switch between English and Russian in Settings.',
    '0.1.13': 'Corrected J5 roll, flipped camera framing, alternate return paths and remote torque release enabled by default',
    '0.1.12': 'Keep control for 1.5 seconds while the arm holds during delays',
    '0.1.11': 'Automatic horizon leveling while steering',
    '0.1.10': 'New update server address',
    '0.1.9': 'Control timing and motor diagnostics',
    '0.1.8': 'USB pairing and remote control'
  }
}

const preferred = { win: 'x64', mac: 'arm64', linux: 'x64' }
let catalog, system
const selected = { receiver: {}, board: {} }

function node(tag, className, label) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (label) element.textContent = label
  return element
}

function icon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  use.setAttribute('href', '#' + id)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

function architecture({ os, arch }) {
  if (os === 'update') return 'ASAR'
  if (os === 'mac') return arch === 'arm64' ? 'Apple silicon' : 'Intel'
  if (arch === 'universal') return 'x64 + ARM64'
  return arch === 'x64' ? 'Intel / AMD' : 'ARM64'
}

function size(bytes) {
  return bytes >= 1000000 ? Math.round(bytes / 1000000) + ' ' + t('MB') : Math.ceil(bytes / 1000) + ' ' + t('KB')
}

function metadata(file) {
  const format = file.name.endsWith('tar.gz') ? 'TAR.GZ' : file.name.split('.').pop().toUpperCase()
  return format + ' · ' + size(file.bytes)
}

function checksum(file) {
  const button = node('button', 'checksum', 'SHA-256')
  button.title = file.sha256
  button.setAttribute('aria-label', t('Copy SHA-256 for') + ' ' + file.name)
  button.setAttribute('aria-live', 'polite')
  button.append(icon('copy'))

  let reset
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(file.sha256)
      button.firstChild.textContent = t('Copied')
      clearTimeout(reset)
      reset = setTimeout(() => (button.firstChild.textContent = 'SHA-256'), 1800)
    } catch {
      window.prompt(t('SHA-256 for') + ' ' + file.name, file.sha256)
    }
  }
  return button
}

function download(product, file, label) {
  const link = node('a', 'download', label)
  const folder = file.os === 'update' ? '/updates/' : '/downloads/files/' + product + '/'
  link.href = folder + encodeURIComponent(file.name)
  link.download = file.name
  link.prepend(icon('down'))
  link.setAttribute('aria-label', t('Download') + ' ' + products[product] + ' · ' + t(systems[file.os]) + ' · ' + architecture(file))

  return link
}

function latest(product) {
  const card = document.getElementById(product)
  const target = card.querySelector('.choice')
  const release = catalog[product].find((row) => row.files.some((file) => file.os === system))

  if (!release) {
    card.querySelector('small').textContent = ''
    return target.replaceChildren(node('p', '', t('No release for this operating system.')))
  }

  card.querySelector('small').textContent = 'v' + release.version
  const files = release.files.filter((file) => file.os === system)
  const choice = selected[product][system] || preferred[system]
  const file = files.find((item) => item.arch === choice) || files[0]
  const bar = node('div', 'action')
  const footer = node('div', 'metadata')
  const update = (installer) => {
    bar.firstChild?.remove()
    bar.prepend(download(product, installer, t('Download')))
    footer.replaceChildren(node('span', '', metadata(installer)), checksum(installer))
  }

  update(file)

  if (files.length === 1) {
    bar.append(node('span', 'fixed', architecture(file)))
  } else {
    const box = node('div', 'processor')
    const select = node('select')
    select.setAttribute('aria-label', t(products[product] + ' processor'))

    for (const item of files) select.add(new Option(architecture(item), item.arch))

    select.value = file.arch
    select.onchange = () => {
      selected[product][system] = select.value
      update(files.find((item) => item.arch === select.value))
    }
    box.append(select, icon('chevron'))
    bar.append(box)
  }

  target.replaceChildren(bar, footer)
}

function platform(os) {
  system = os
  for (const button of switches) button.setAttribute('aria-pressed', String(button.dataset.os === system))
  if (catalog) Object.keys(products).forEach(latest)
}

function archive(product) {
  const history = document.getElementById(product + '-releases')
  const entries = []

  for (const { version, files } of catalog[product]) {
    const details = node('details')
    const summary = node('summary')
    const group = node('div', 'builds')
    details.open = history.children[entries.length]?.open ?? false
    summary.append(node('span', 'version', 'v' + version), node('span', 'changes', t(notes[product][version] || '')), icon('chevron'))

    for (const [os, name] of Object.entries(systems)) {
      const builds = files.filter((file) => file.os === os)
      builds.sort((a, b) => Number(b.arch === preferred[os]) - Number(a.arch === preferred[os]))

      for (const file of builds) {
        const row = node('div', 'build')
        const link = download(product, file, architecture(file))
        link.setAttribute('aria-label', link.getAttribute('aria-label') + ' v' + version)
        row.append(node('span', 'os', t(name)), link, node('span', 'size', size(file.bytes)), checksum(file))
        group.append(row)
      }
    }

    details.append(summary, group)
    entries.push(details)
  }

  history.replaceChildren(...entries)
  history.parentElement.hidden = entries.length === 0
}

function renderCatalog() {
  platform(system)
  Object.keys(products).forEach(archive)
}

async function load() {
  const agent = navigator.userAgentData
  const host = agent?.platform || navigator.platform
  const os = /mac/i.test(host) ? 'mac' : /linux/i.test(host) && !/android/i.test(navigator.userAgent) ? 'linux' : 'win'
  platform(os)

  for (const button of switches) button.onclick = () => platform(button.dataset.os)

  try {
    const response = await fetch('/downloads/releases.json', { cache: 'no-cache' })

    if (!response.ok) throw Error()

    const hardware = await agent?.getHighEntropyValues?.(['architecture']).catch(() => null)

    if (hardware?.architecture === 'x86') preferred[os] = 'x64'
    if (hardware?.architecture === 'arm') preferred[os] = 'arm64'

    catalog = await response.json()
    renderCatalog()
    document.addEventListener('tilto:language', renderCatalog)
    one('#releases').hidden = false
  } catch {
    setText(problem, 'Could not load downloads. Refresh the page to try again.')
    problem.hidden = false
  }
}

load()
