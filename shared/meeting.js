// Capability tokens travel in URL fragments, outside HTTP request paths and access logs.
const meetingId = /^[\w-]{12}$/
const credential = /^[\w-]{43}$/

export function serverAddress(value, allowPath = false) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('Enter the server address including https://')
  }

  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('Use HTTPS for the server.')
  if (url.username || url.password || url.search || url.hash)
    throw new Error('Enter a server address without credentials or a query.')
  if (!allowPath && url.pathname !== '/') throw new Error('Enter the server origin only, without a path.')

  return allowPath ? url.href.replace(/\/?$/, '/') : url.origin
}

export function invite(room, origin, control = true) {
  const { id, viewToken, operatorToken } = room
  const hash = new URLSearchParams({ view: viewToken })
  if (control && operatorToken) hash.set('operator', operatorToken)

  return `${origin}/meetings/${id}#${hash}`
}

export function parseInvite(raw, defaultServer = '') {
  let origin, id, viewToken, operatorToken
  const value = raw.trim()

  if (/^https?:/i.test(value)) {
    const url = new URL(value)
    origin = serverAddress(url.origin)
    const match = url.pathname.match(/^\/meetings\/([\w-]+)\/?$/)
    const hash = new URLSearchParams(url.hash.slice(1))
    if (url.username || url.password || url.search || !match) throw new Error('Use the full meeting link from the phone.')

    id = match[1]
    viewToken = hash.get('view')
    operatorToken = hash.get('operator')
  } else {
    if (!defaultServer) throw new Error('Set the server in Settings before entering a meeting code.')
    origin = serverAddress(defaultServer)
    const fields = value.split('.')
    if (fields.length > 3) throw new Error('Check the meeting code.')
    ;[id, viewToken, operatorToken] = fields
  }

  if (!meetingId.test(id) || !credential.test(viewToken) || (operatorToken != null && !credential.test(operatorToken))) {
    throw new Error('Incomplete invitation. Copy the meeting code from the phone.')
  }

  return { origin, id, viewToken, operatorToken }
}

export function meetingCode(room) {
  return [room.id, room.viewToken, room.operatorToken].filter(Boolean).join('.')
}

// A board can pair without a saved server. URL.origin normalizes the host to ASCII.
export function boardCode(room, origin = room.origin) {
  const { id, deviceToken } = room
  if (typeof id !== 'string' || !meetingId.test(id) || typeof deviceToken !== 'string' || !credential.test(deviceToken)) {
    throw new Error('A board code needs the meeting ID and device credential.')
  }

  const encoded = btoa(serverAddress(origin)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  return `tilto1.${encoded}.${id}.${deviceToken}`
}

export async function api(url, method, data, token, signal) {
  const headers = {}
  if (token) headers.Authorization = 'Bearer ' + token
  if (data) headers['Content-Type'] = 'application/json'

  const response = await fetch(url, {
    method,
    headers,
    signal,
    body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  })

  if (!response.ok) {
    const messages = {
      401: 'Check the access key or ask for a new invitation.',
      403: 'Access denied. Check the key and server settings.',
      404: 'Meeting unavailable. Copy a fresh code from the phone.',
      409: 'Waiting for the camera…',
      410: 'This meeting has ended.',
      429: 'Too many requests. Try again shortly.',
      503: 'The server is at capacity. Try again shortly.'
    }
    const error = new Error(messages[response.status] || `Server returned HTTP ${response.status}.`)
    error.status = response.status
    throw error
  }

  if (method !== 'DELETE') return response.json()
}

function waitForIce(pc, signal) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', change)
      signal.removeEventListener('abort', abort)
      resolve()
    }
    const change = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }
    const abort = () => {
      reject(new Error('Cancelled'))
      finish()
    }
    const timer = setTimeout(finish, 2500)

    pc.addEventListener('icegatheringstatechange', change)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

export async function negotiate(pc, room, signal, stream = null, maxRate = 3_000_000) {
  const { origin, id } = room
  const role = stream ? 'publish' : 'subscribe'
  const token = stream ? room.publishToken : room.viewToken

  if (stream) {
    for (const track of stream.getTracks()) {
      const encodings = track.kind === 'video' ? [{ maxBitrate: maxRate, maxFramerate: 30 }] : [{}]
      pc.addTransceiver(track, { direction: 'sendonly', streams: [stream], sendEncodings: encodings })
    }
  } else {
    for (const kind of ['video', 'audio']) pc.addTransceiver(kind, { direction: 'recvonly' })
  }

  await pc.setLocalDescription(await pc.createOffer())
  await waitForIce(pc, signal)
  const url = `${origin}/stream/v1/${id}/${role}`
  const answer = await api(url, 'POST', pc.localDescription.toJSON(), token, signal)
  await pc.setRemoteDescription(answer)
}
