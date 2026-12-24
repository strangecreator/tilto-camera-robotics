import russian, { endings as russianEndings } from './ru.js?v=mouse-mode'
import { initLanguage, setText, t } from '../language.js'

initLanguage(russian)

const $ = (selector) => document.querySelector(selector)
const menu = $('#nav-toggle')
const palette = $('.palette')
const product = $('#product')
const poses = $('.poses')
const viewer = $('#viewer')
const media = $('#media')
const film = $('#film')
const detail = $('#media img')
let finish = 'pearl'
let model
let session

function rotateEndings(cycle) {
  const interval = 5000
  let visible = false
  let timer
  let index = 0

  function prepareLines() {
    const endings = document.documentElement.lang === 'ru' ? russianEndings : [
      cycle.previousElementSibling.textContent,
      'Take control of your point of view.',
      'Explore the room on your own terms.',
      'Look around as if you were there.',
      'Your perspective is yours to control.'
    ]

    cycle.replaceChildren()

    for (const sentence of endings) {
      const line = document.createElement('span')

      for (const word of sentence.split(' ')) {
        const part = document.createElement('span')
        part.textContent = word

        if (line.childElementCount) line.append(' ')

        line.append(part)
      }

      cycle.append(line)
    }
  }

  function advance() {
    cycle.children[index].className = 'leaving'
    index = (index + 1) % cycle.childElementCount
    cycle.children[index].className = 'arriving'
    timer = setTimeout(advance, interval)
  }

  function sync() {
    clearTimeout(timer)

    for (const line of cycle.children) line.className = ''

    cycle.children[index].className = 'current'

    if (visible && !document.hidden) timer = setTimeout(advance, interval)
  }

  function reset() {
    index = 0
    prepareLines()
    cycle.hidden = false
    sync()
  }

  document.addEventListener('tilto:language', reset)
  document.addEventListener('visibilitychange', sync)

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    sync()
  }).observe(cycle.parentElement)

  reset()
}

if ($('#cycle')) rotateEndings($('#cycle'))

function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open))
  menu.querySelector('use').setAttribute('href', open ? '#close' : '#menu')
}

menu.hidden = false
menu.onclick = () => setMenu(menu.getAttribute('aria-expanded') === 'false')
document.addEventListener('click', (event) => {
  if (!menu.contains(event.target)) setMenu(false)
})
document.addEventListener('focusin', (event) => {
  if (!event.target.closest('header')) setMenu(false)
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    setMenu(false)
    menu.focus()
  }
})

const readings = {
  upright: 'Lens height · 44 cm',
  reach: 'Horizontal reach · 37 cm',
  overhead: 'Tilt · 90° down'
}

function describeProduct() {
  const color = palette.querySelector('[aria-pressed=true]').title
  const pose = poses.querySelector('[aria-pressed=true]')
  const suffix = finish === 'pearl' ? '' : '-' + finish
  const language = document.documentElement.lang === 'ru' ? '-ru' : ''

  palette.querySelector('span').textContent = color
  product.alt = t('TILTO camera arm in {color} holding a smartphone', { color })
  $('.sequence img').alt = [t('TILTO camera position'), pose.textContent, color].join(' — ')
  setText($('#pose-reading'), readings[pose.dataset.pose])

  const images = [
    [product, finish],
    [$('.sequence img'), pose.dataset.pose + suffix],
    [$('.preview img'), 'receiver' + language + suffix]
  ]

  for (const [image, name] of images) {
    const path = '/product/' + name + '.webp'

    if (image.getAttribute('src') !== path) image.src = path
  }
}

document.addEventListener('tilto:language', describeProduct)

function activate(group, select, initial) {
  const buttons = group.querySelectorAll('button')

  function mark(clicked) {
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button === clicked))
    }
  }

  if (initial) mark(initial)

  group.hidden = false
  group.onclick = (event) => {
    const clicked = event.target.closest('button')

    if (!clicked || clicked.getAttribute('aria-pressed') === 'true') return

    mark(clicked)
    select(clicked)
  }
}

function savedFinish() {
  try {
    const saved = localStorage.getItem('tilto.finish')
    return [...palette.querySelectorAll('[data-color]')].find((item) => item.dataset.color === saved)
  } catch {
    return null
  }
}

const initialFinish = savedFinish()
if (initialFinish) finish = initialFinish.dataset.color

activate(palette, (button) => {
  finish = button.dataset.color

  try {
    localStorage.setItem('tilto.finish', finish)
  } catch {
    // The page can still switch finishes when storage is disabled.
  }

  describeProduct()

  if (model) model.color(finish)
  else if (viewer.open) $('#viewer img').src = product.src
}, initialFinish)

activate(poses, describeProduct)
describeProduct()

for (const dialog of [viewer, media, film]) {
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (
      event.clientX < box.left ||
      event.clientY < box.top ||
      event.clientX > box.right ||
      event.clientY > box.bottom
    )
      dialog.close()
  })
}

async function openFilm(event) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return

  event.preventDefault()
  const player = $('#film-player').content.cloneNode(true)
  const video = player.querySelector('video')
  const stage = player.querySelector('media-container')
  video.setAttribute('aria-label', t('TILTO springs onto the letter I in its name and turns to take a photo.'))
  player.querySelector('media-controls-group').setAttribute('aria-label', t('Playback controls'))

  for (const track of video.querySelectorAll('track')) {
    if (track.srclang !== document.documentElement.lang) track.remove()
  }

  film.append(player)
  film.showModal()

  // Start during the tap so mobile browsers keep the playback gesture.
  video.play().catch(() => {
    if (video.isConnected && film.open && video.error) location.assign($('#watch').href)
  })

  try {
    await import('./player.js')

    if (!video.isConnected || !film.open) return

    stage.focus({ preventScroll: true })
  } catch {
    video.controls = true
  }
}

if (typeof media.showModal === 'function') {
  $('#watch').onclick = openFilm
  film.onclose = () => {
    film.querySelector('video')?.pause()
    film.querySelector('media-i18n')?.remove()
  }

  for (const link of document.querySelectorAll('.details a')) {
    link.onclick = (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return

      event.preventDefault()
      detail.src = link.href
      detail.alt = link.querySelector('img').alt
      media.setAttribute('aria-label', detail.alt)
      media.showModal()
    }
  }

  $('.view-product').onclick = () => $('#explore').click()
  $('#explore').hidden = $('.view-product').hidden = false
}

const canvas = $('#viewer canvas')
const status = $('#viewer [role=status]')
const fallback = $('#viewer img')

function showStill() {
  model?.dispose()
  model = null
  fallback.src = product.src
  fallback.hidden = false
  canvas.hidden = $('.tools').hidden = $('.hint').hidden = true
  status.hidden = false
  setText(status, '3D is unavailable. Preview the finishes below.')
}

$('#explore').onclick = async () => {
  session = new AbortController()
  const { signal } = session
  viewer.showModal()
  $('#model-colors').append(palette)
  setText(status, 'Loading 3D model…')
  fallback.hidden = true
  canvas.hidden = status.hidden = $('.tools').hidden = $('.hint').hidden = false

  try {
    const { mountViewer } = await import('./viewer.js')
    if (signal.aborted) return
    const instance = await mountViewer(canvas, signal)
    if (signal.aborted) return instance.dispose()
    model = instance
    model.color(finish)
    status.hidden = true
    canvas.addEventListener('webglcontextlost', showStill, { signal })
    for (const button of viewer.querySelectorAll('[data-tool]'))
      button.onclick = () => model?.command(button.dataset.tool)
  } catch {
    if (!signal.aborted) showStill()
  }
}

viewer.onclose = () => {
  session.abort()
  model?.dispose()
  model = null
  $('#palette-slot').append(palette)
}
