const one = (selector) => document.querySelector(selector)
const products = { receiver: 'Tilto Receiver', board: 'Tilto Board' }
const systems = { win: 'Windows', mac: 'macOS', linux: 'Linux', update: 'Update only' }
const switches = document.querySelectorAll('[data-os]')
const dialog = one('dialog')
const key = one('#key')
const problem = one('.problem')
const notes = {
  '0.1.8': 'Tilto Board and separate control codes',
  '0.1.7': 'Camera and microphone controls',
  '0.1.6': 'Stream recovery and simpler pairing',
  '0.1.5': 'Video diagnostics and low frame rate handling',
  '0.1.4': 'Connection recovery and arm controls',
  '0.1.3': 'New Tilto app icon',
  '0.1.2': 'Updated interface colors',
  '0.1.1': 'Receiver update only',
  '0.1.0': 'First desktop release'
}

const preferred = { win: 'x64', mac: 'arm64', linux: 'x64' }
let catalog, system, requested, pending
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
  return bytes >= 1000000 ? Math.round(bytes / 1000000) + ' MB' : Math.ceil(bytes / 1000) + ' KB'
}

function metadata(file) {
  const format = file.name.endsWith('tar.gz') ? 'TAR.GZ' : file.name.split('.').pop().toUpperCase()
  return format + ' · ' + size(file.bytes)
}

function checksum(file) {
  const button = node('button', 'checksum', 'SHA-256')
  button.title = file.sha256
  button.setAttribute('aria-label', 'Copy SHA-256 for ' + file.name)
  button.setAttribute('aria-live', 'polite')
  button.append(icon('copy'))

  let reset
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(file.sha256)
      button.firstChild.textContent = 'Copied'
      clearTimeout(reset)
      reset = setTimeout(() => (button.firstChild.textContent = 'SHA-256'), 1800)
    } catch {
      window.prompt('SHA-256 for ' + file.name, file.sha256)
    }
  }
  return button
}

function download(product, file, label) {
  const link = node('a', 'download', label)
  const folder = file.os === 'update' ? '/updates/' : '/downloads/files/' + product + '/'
  link.href = folder + encodeURIComponent(file.name)
  link.download = file.name
  link.prepend(icon(product === 'board' ? 'locked' : 'down'))
  link.setAttribute('aria-label', 'Download ' + products[product] + ' · ' + systems[file.os] + ' · ' + architecture(file))

  if (product === 'board') {
    link.title = 'Download with server access key'
    link.onclick = (event) => {
      event.preventDefault()
      void requestBoard(link)
    }
  }
  return link
}

function message(element, value = '') {
  element.textContent = value
  element.hidden = !value
}

async function requestBoard(link) {
  if (pending) return
  const attempt = new AbortController()
  pending = attempt
  const timer = setTimeout(() => attempt.abort(), 12000)
  link.setAttribute('aria-busy', 'true')
  message(problem)
  try {
    const response = await fetch(link.href, { method: 'HEAD', cache: 'no-store', signal: attempt.signal })
    if (response.status === 401) {
      requested = link
      key.value = ''
      message(one('#keyError'))
      dialog.showModal()
      return
    }

    if (!response.ok) throw Error()
    startDownload(link)
  } catch {
    message(problem, 'Could not reach this Board installer. Try the download again.')
    problem.scrollIntoView({ block: 'nearest' })
  } finally {
    clearTimeout(timer)
    pending = null
    link.removeAttribute('aria-busy')
  }
}

function startDownload(link) {
  const file = node('a')
  file.href = link.href
  file.download = link.download
  document.body.append(file)
  file.click()
  file.remove()
}

function closeDialog() {
  pending?.abort()
  requested = pending = null
  key.value = ''
  one('#unlock .primary').disabled = false
  dialog.close()
}

one('#cancel').onclick = closeDialog
dialog.oncancel = closeDialog
key.oninput = () => message(one('#keyError'))

one('#unlock').onsubmit = async (event) => {
  event.preventDefault()
  const link = requested
  const error = one('#keyError')
  const submit = one('#unlock .primary')
  if (pending || !link) return
  if (!key.value.trim()) return message(error, 'Enter the server access key.')

  submit.disabled = true
  const attempt = new AbortController()
  pending = attempt
  const timer = setTimeout(() => attempt.abort(), 15000)
  message(error)

  try {
    const response = await fetch('/downloads/access', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.value.trim() },
      signal: attempt.signal,
      redirect: 'error'
    })
    if (response.status === 401) {
      key.select()
      return message(error, 'Check the server access key. Meeting and control codes are separate.')
    }
    if (response.status === 429) return message(error, 'Too many attempts. Try again in a few seconds.')
    if (!response.ok) throw Error()

    const file = await fetch(link.href, { method: 'HEAD', signal: attempt.signal, cache: 'no-store' })
    if (file.status === 401) return message(error, 'Allow cookies for this site and try again.')
    if (!file.ok) throw Error()
    if (pending !== attempt) return
    closeDialog()
    startDownload(link)
  } catch {
    if (pending === attempt) message(error, 'Could not start the download. Check the connection and try again.')
  } finally {
    clearTimeout(timer)
    if (pending === attempt) {
      pending = null
      submit.disabled = false
    }
  }
}

function latest(product) {
  const card = document.getElementById(product)
  const target = card.querySelector('.choice')
  const release = catalog[product].find((row) => row.files.some((file) => file.os === system))
  if (!release) {
    card.querySelector('small').textContent = ''
    return target.replaceChildren(node('p', '', 'No release for this operating system.'))
  }
  card.querySelector('small').textContent = 'v' + release.version
  const files = release.files.filter((file) => file.os === system)
  const choice = selected[product][system] || preferred[system]
  const file = files.find((item) => item.arch === choice) || files[0]
  const bar = node('div', 'action')
  const footer = node('div', 'metadata')
  const update = (installer) => {
    bar.firstChild?.remove()
    bar.prepend(download(product, installer, 'Download'))
    footer.replaceChildren(node('span', '', metadata(installer)), checksum(installer))
  }

  update(file)
  if (files.length === 1) {
    bar.append(node('span', 'fixed', architecture(file)))
  } else {
    const box = node('div', 'processor')
    const select = node('select')
    select.setAttribute('aria-label', products[product] + ' processor')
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

function archive() {
  const versions = new Set(
    Object.values(catalog)
      .flat()
      .map((release) => release.version)
  )
  const order = Array.from(versions).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))

  for (const version of order) {
    const details = node('details')
    const summary = node('summary')
    const label =
      notes[version] ||
      Object.keys(products)
        .filter((name) => catalog[name].some((row) => row.version === version))
        .map((name) => products[name])
        .join(' · ')
    summary.append(node('span', 'version', 'v' + version), node('span', 'changes', label), icon('chevron'))
    details.append(summary)

    for (const [product, title] of Object.entries(products)) {
      const release = catalog[product].find((item) => item.version === version)
      if (!release) continue
      const group = node('div', 'builds')
      group.append(node('h3', '', title))
      for (const [os, name] of Object.entries(systems)) {
        const files = release.files.filter((file) => file.os === os)
        files.sort((a, b) => Number(b.arch === preferred[os]) - Number(a.arch === preferred[os]))
        for (const file of files) {
          const row = node('div', 'build')
          const link = download(product, file, os === 'update' ? 'ASAR' : architecture(file))
          link.setAttribute('aria-label', link.getAttribute('aria-label') + ' v' + version)
          row.append(node('span', 'os', name), link, node('span', 'size', size(file.bytes)), checksum(file))
          group.append(row)
        }
      }
      details.append(group)
    }
    one('#history').append(details)
  }
  one('#releases').hidden = false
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
    platform(system)
    archive()
  } catch {
    message(problem, 'The release list could not load. Refresh the page to try again.')
  }
}

load()
