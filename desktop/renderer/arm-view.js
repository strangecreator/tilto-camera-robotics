import { el } from './instruments.js'

export function setupArmView(settings, saveView) {
  const view = el('armView')
  const left = el('armLeft')
  const move = el('moveArmView')
  const toggle = el('toggleArmView')
  const viewport = el('armViewport')
  const readings = el('armReadings')
  const source = el('armSource')
  let session
  let camera
  let showPose
  let latest
  let paired = false

  function place() {
    const onLeft = settings.armVisible && settings.armSide === 'left'
    left.hidden = !onLeft
    if (onLeft) left.append(view)
    else if (view.parentElement === left) el('motion').before(view)
    move.title = onLeft ? 'Move 3D view to right panel' : 'Move 3D view to left panel'
    move.setAttribute('aria-label', move.title)
  }

  async function mount(signal) {
    const { mountScene, defaultCamera } = await import('./arm-scene.js')
    if (signal.aborted) return
    camera ??= defaultCamera()
    viewport.prepend(el('armScene').content.cloneNode(true))
    showPose = mountScene(camera, signal)
    showPose(latest, paired, settings.flippedPhone)
  }

  function visibility() {
    const visible = settings.armVisible
    move.hidden = viewport.hidden = readings.hidden = source.hidden = !visible
    toggle.title = visible ? 'Hide 3D view' : 'Show 3D view'
    toggle.setAttribute('aria-expanded', String(visible))
    toggle.setAttribute('aria-label', toggle.title)
    place()

    if (visible) {
      session = new AbortController()
      void mount(session.signal)
    } else {
      session?.abort()
      session = showPose = null
      viewport.querySelectorAll('canvas').forEach(canvas => canvas.remove())
    }
  }

  toggle.onclick = () => {
    settings.armVisible = !settings.armVisible
    visibility()
    saveView()
    toggle.focus({ preventScroll: true })
    if (left.hidden) view.scrollIntoView({ block: 'nearest' })
  }

  move.onclick = () => {
    settings.armSide = left.hidden ? 'left' : 'right'
    place()
    saveView()
    move.focus({ preventScroll: true })
    if (left.hidden) view.scrollIntoView({ block: 'nearest' })
  }

  visibility()
  return (state, connected) => {
    latest = state
    paired = connected
    showPose?.(state, connected, settings.flippedPhone)
  }
}
