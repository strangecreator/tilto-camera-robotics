const board = /^tilto1\.([\w-]+)\.([\w-]{12})\.([\w-]{43})$/

export function pairing(input) {
  const value = input.trim()
  const code = board.exec(value)
  let url, id, token

  if (code) {
    const encoded = code[1]
    const origin = Buffer.from(encoded, 'base64url').toString('utf8')
    url = URL.parse(origin)

    // Buffer accepts noncanonical encodings. Require the exact origin the phone would generate.
    if (url?.origin !== origin || Buffer.from(origin).toString('base64url') !== encoded) {
      throw Error('Check the server in the board code.')
    }

    id = code[2]
    token = code[3]
  } else {
    url = URL.parse(value)
    id = url?.pathname.match(/^\/meetings\/([\w-]+)\/?$/)?.[1]
    token = url?.hash.match(/^#device=([\w-]{43})$/)?.[1]

    if (!id || !token || url.username || url.password || url.search) {
      throw Error('Paste the private board code or device link from the meeting page.')
    }
  }

  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  const secure = url.protocol === 'https:'
  if (!secure && !(loopback && url.protocol === 'http:')) {
    throw Error('Use an HTTPS server. Local tests also accept HTTP on loopback.')
  }

  return { address: (secure ? 'wss://' : 'ws://') + url.host + '/control/v1/' + id + '/device', token }
}
