const $ = (selector) => document.querySelector(selector)
const menu = $('#nav-toggle')
const palette = $('.palette')
const product = $('#product')
const poses = $('.poses')
const viewer = $('#viewer')
const media = $('#media')
const video = $('#media video')
const detail = $('#media img')
let finish = 'pearl'
let model
let session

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

function swap(img, name, alt) {
  img.src = '/product/' + name + '.webp'
  img.alt = alt
}

function activate(group, select) {
  group.hidden = false
  group.onclick = (event) => {
    const clicked = event.target.closest('button')
    if (!clicked || clicked.getAttribute('aria-pressed') === 'true') return
    for (const button of group.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button === clicked))
    }
    select(clicked)
  }
}

activate(palette, (button) => {
  finish = button.dataset.color
  palette.querySelector('span').textContent = button.title
  swap(product, finish, 'TILTO camera arm in ' + button.title + ' holding a smartphone')
  if (model) model.color(finish)
  else if (viewer.open) $('#viewer img').src = product.src
})

activate(poses, (button) => {
  swap($('.sequence img'), button.dataset.pose, 'TILTO camera position — ' + button.textContent)
})

for (const dialog of [viewer, media]) {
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

if (typeof media.showModal === 'function') {
  $('#watch').onclick = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    detail.hidden = true
    video.hidden = false
    media.setAttribute('aria-label', 'TILTO film')
    media.showModal()
    video.play().catch(() => {
      if (media.open && video.error) location.assign($('#watch').href)
    })
  }
  for (const link of document.querySelectorAll('.details a')) {
    link.onclick = (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      detail.src = link.href
      detail.alt = link.querySelector('img').alt
      media.setAttribute('aria-label', detail.alt)
      video.hidden = true
      detail.hidden = false
      media.showModal()
    }
  }
  media.onclose = () => {
    video.pause()
    if (video.readyState) video.currentTime = 0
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
  status.textContent = '3D is unavailable. Preview the finishes below.'
}

$('#explore').onclick = async () => {
  session = new AbortController()
  const { signal } = session
  viewer.showModal()
  $('#model-colors').append(palette)
  status.textContent = 'Loading 3D model…'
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
