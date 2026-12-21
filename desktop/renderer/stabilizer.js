// Match a grid of small luminance patches. Background consensus keeps moving subjects
// from dragging the viewport. All history is causal so no decoded frame has to wait.
const clamp = (x, max) => Math.min(max, Math.max(-max, x))
const median = (values) => values.sort((a, b) => a - b)[values.length >> 1]

function cost(a, b, offset, delta, width, limit = Infinity) {
  let total = 0
  for (let y = -4; y <= 4; y += 2) {
    for (let x = -4; x <= 4; x += 2) {
      const i = offset + y * width + x
      total += Math.abs(a[i] - b[i + delta])
    }
    if (total >= limit) break
  }
  return total
}

function match(a, b, center, width) {
  let low = 255,
    high = 0
  for (let i = -4; i <= 4; i++) {
    low = Math.min(low, a[center + i], a[center + i * width])
    high = Math.max(high, a[center + i], a[center + i * width])
  }
  if (high - low < 18) return

  let score = Infinity,
    second = Infinity,
    u = 0,
    v = 0
  for (let dy = -7; dy <= 7; dy++) {
    for (let dx = -7; dx <= 7; dx++) {
      const n = cost(a, b, center, dy * width + dx, width, second)
      if (n < score) {
        second = score
        score = n
        u = dx
        v = dy
      } else if (n < second) second = n
    }
  }
  if (score > 23 * 25 || second < score * 1.03 + 4) return

  const offset = u + v * width
  function subpixel(stride) {
    const l = cost(a, b, center, offset - stride, width)
    const r = cost(a, b, center, offset + stride, width)
    return clamp((l - r) / (2 * Math.max(1, l + r - 2 * score)), 0.5)
  }
  return [u + subpixel(1), v + subpixel(width)]
}

export function estimate(previous, next, width, height) {
  const matches = []
  for (let y = 14; y < height - 13; y += Math.ceil((height - 26) / 5)) {
    for (let x = 14; x < width - 13; x += Math.ceil((width - 26) / 8)) {
      const result = match(previous, next, y * width + x, width)
      if (result) matches.push(result)
    }
  }
  if (matches.length < 5) return

  const x = median(matches.map((pair) => pair[0]))
  const y = median(matches.map((pair) => pair[1]))
  const group = matches.filter(([u, v]) => Math.hypot(u - x, v - y) < 1.15)
  if (group.length < Math.max(4, matches.length * 0.55)) return

  const mean = (axis) => group.reduce((sum, pair) => sum + pair[axis], 0) / group.length
  return [mean(0), mean(1)]
}

export class Stabilizer {
  reset() {
    this.previous = null
    this.shift = [0, 0]
    this.trend = [0, 0]
    this.lost = 0
    this.locked = false
  }

  update(pixels, width, height, time, settings) {
    const elapsed = time - this.time
    if (!this.previous || elapsed > 200 || elapsed <= 0 || this.width !== width || this.height !== height) this.reset()

    this.time = time
    this.width = width
    this.height = height
    const motion = this.previous && estimate(this.previous, pixels, width, height)
    this.previous = pixels
    this.locked = !!motion
    this.lost = motion ? 0 : this.lost + 1
    if (this.lost > 2) this.shift.fill(0)

    const result = [0, 0]
    if (!(elapsed > 0) || elapsed > 200) return result

    for (const axis of [0, 1]) {
      const delta = motion ? motion[axis] / (axis ? height : width) : 0
      // Subtract sustained panning velocity and return to center after each move.
      const k = Math.exp(-elapsed / 240)
      this.trend[axis] = k * this.trend[axis] + ((1 - k) * delta) / elapsed
      const jitter = delta - this.trend[axis] * elapsed
      const decay = Math.exp(-elapsed / (motion ? settings.smoothing : 55))
      this.shift[axis] = clamp((this.shift[axis] - jitter) * decay, settings.margin / 100)
      result[axis] = (this.shift[axis] * settings.strength) / 100
    }
    return result
  }
}

export function videoOutput(video, frame, stage, settings, onFrame) {
  const stabilizer = new Stabilizer()
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  const buffers = [new Uint8Array(192 * 108), new Uint8Array(192 * 108)]
  let next = 0,
    request,
    started = 0,
    count = 0,
    fps = 0,
    zoom = 1,
    lastSize = ''

  function resize() {
    const ratio = video.videoWidth / video.videoHeight
    if (!Number.isFinite(ratio)) return

    const { clientWidth: w, clientHeight: h } = stage
    frame.style.width = (settings.fill ? w : Math.min(w, h * ratio)) + 'px'
    frame.style.height = (settings.fill ? h : Math.min(h, w / ratio)) + 'px'
  }

  new ResizeObserver(resize).observe(stage)
  function render(now) {
    request = video.requestVideoFrameCallback(render)
    const { videoWidth: w, videoHeight: h } = video
    if (!w || !h) return
    const size = w + ' × ' + h
    if (lastSize !== size) {
      lastSize = size
      resize()
      stabilizer.reset()
      canvas.width = w >= h ? 192 : 108
      canvas.height = w >= h ? 108 : 192
    }
    let dx = 0,
      dy = 0,
      crop = 1
    if (settings.steady === 'steady') {
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data
      const pixels = buffers[(next ^= 1)]
      for (let i = 0, j = 0; i < pixels.length; i++, j += 4) pixels[i] = (rgba[j] + 2 * rgba[j + 1] + rgba[j + 2]) >> 2

      const shift = stabilizer.update(pixels, canvas.width, canvas.height, now, settings)
      const aspect = frame.clientWidth / Math.max(1, frame.clientHeight)
      const rel = w / h / Math.max(0.001, aspect)
      dx = clamp(shift[0] * Math.max(1, rel), settings.margin / 100)
      dy = clamp(shift[1] * Math.max(1, 1 / rel), settings.margin / 100)
      crop -= (2 * settings.margin) / 100
    }
    video.style.transform = `scale(${zoom / crop}) translate(${dx * 100}%,${dy * 100}%)`
    count++
    if (!started) started = now
    if (now - started >= 950) {
      fps = Math.round((count * 1000) / (now - started))
      count = 0
      started = now
    }
    onFrame(now, size, fps, zoom, stabilizer.locked)
  }

  return {
    resize,
    get zoom() {
      return zoom
    },
    changeZoom(factor) {
      zoom = Math.min(5, Math.max(1, zoom * factor))
    },
    reset() {
      stabilizer.reset()
      resize()
    },
    start() {
      request = video.requestVideoFrameCallback(render)
    },
    stop() {
      video.cancelVideoFrameCallback(request)
      stabilizer.reset()
      video.style.transform = ''
      lastSize = ''
      started = count = fps = 0
      zoom = 1
    }
  }
}
