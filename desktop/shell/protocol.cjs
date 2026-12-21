const path = require('node:path')
const { readFile } = require('node:fs/promises')

const ENTRY = 'tilto://app/receiver/index.html'
const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
  ['.json', 'application/json'],
  ['.wasm', 'application/wasm']
])

const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "worker-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* http://[::1]:* ws://localhost:* ws://127.0.0.1:* ws://[::1]:*",
  "object-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'"
].join('; ')

function serve(roots) {
  return async request => {
    const url = new URL(request.url)
    const [, area, ...parts] = url.pathname.split('/')
    const type = TYPES.get(path.extname(url.pathname))

    if (url.protocol !== 'tilto:' || url.host !== 'app' || url.username || url.password || request.method !== 'GET') {
      return new Response(null, { status: 403 })
    }

    if (!type || !['receiver', 'shared'].includes(area) || parts.some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))) {
      return new Response(null, { status: 404 })
    }

    try {
      const file = await readFile(path.join(roots[area], ...parts))

      return new Response(file, {
        headers: {
          'Content-Type': type,
          'Content-Security-Policy': POLICY,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store'
        }
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  }
}

module.exports = { ENTRY, serve }
