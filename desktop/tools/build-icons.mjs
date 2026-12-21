import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

// Use the same vector for the Dock tile, desktop window and phone icon.
const tile = new URL('../build/icon.svg', import.meta.url)
const source = readFileSync(tile, 'utf8')
const href = source.match(/xlink:href="([^"]+)"/)[1]
const symbolPath = new URL(href, tile)
const symbol = readFileSync(symbolPath)
const png = execFileSync('rsvg-convert', ['--width=512', '--height=512'], { input: symbol })

writeFileSync(new URL('tilto-symbol.png', symbolPath), png)

// Resolve the relative image here because librsvg limits reads to the SVG's own directory.
const input = source.replace(href, 'data:image/svg+xml;base64,' + symbol.toString('base64'))
const icon = execFileSync('rsvg-convert', ['--format=png'], { input })

writeFileSync(new URL('icon.png', tile), icon)
