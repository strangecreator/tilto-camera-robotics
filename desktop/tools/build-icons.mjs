import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const build = new URL('../build/', import.meta.url)
const shared = new URL('../../shared/brand/', import.meta.url)
const docs = new URL('../../docs/brand/', import.meta.url)

function render(input, size) {
  return execFileSync('rsvg-convert', ['--width=' + size, '--height=' + size], { input, maxBuffer: 4 * 1024 * 1024 })
}

function embedded(png) {
  return 'data:image/png;base64,\n' + png.toString('base64').match(/.{1,136}/g).join('\n')
}

function template(file, png) {
  const svg = readFileSync(new URL(file, build), 'utf8')

  return svg.replace('../../shared/brand/tilto-symbol.png', embedded(png))
}

// Bake the waiting screen's hue-rotate(-24deg) brightness(1.13) into the artwork once.
// Native launchers and browser tabs display the PNG without any stylesheet.
function crystal(size) {
  const source = readFileSync(new URL('crystal.png', build))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512">
    <filter id="glass" color-interpolation-filters="sRGB">
      <feColorMatrix type="hueRotate" values="-24"/>
      <feComponentTransfer>
        <feFuncR type="linear" slope="1.13"/>
        <feFuncG type="linear" slope="1.13"/>
        <feFuncB type="linear" slope="1.13"/>
      </feComponentTransfer>
    </filter>
    <image width="512" height="512" filter="url(#glass)" xlink:href="${embedded(source)}"/>
  </svg>`

  return render(svg, size)
}

const symbol = crystal(512)
const wordmark = template('wordmark.svg', crystal(192))
const light = wordmark.replace('#EDF4F0', '#152B28').replace('#AAC5BC', '#375E54')

writeFileSync(new URL('tilto-symbol.png', shared), symbol)
writeFileSync(new URL('tilto-horizontal.svg', shared), wordmark)
writeFileSync(new URL('tilto-light.svg', docs), light)
writeFileSync(new URL('icon.png', build), render(template('icon.svg', symbol), 1024))

// Use the available pixels at tab sizes. A small lift in contrast keeps the rim visible on dark tabs.
function tabIcon(size) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="20 20 472 472">
    <filter id="rim" color-interpolation-filters="sRGB">
      <feComponentTransfer>
        <feFuncR type="linear" slope="1.26" intercept="-0.01"/>
        <feFuncG type="linear" slope="1.26" intercept="-0.01"/>
        <feFuncB type="linear" slope="1.26" intercept="-0.01"/>
      </feComponentTransfer>
    </filter>
    <image width="512" height="512" filter="url(#rim)" xlink:href="${embedded(symbol)}"/>
  </svg>`

  return render(svg, size)
}

// Browsers that request /favicon.ico directly receive both PNG sizes in an ICO directory.
const sizes = [16, 32]
const directory = Buffer.alloc(6 + sizes.length * 16)
const images = []
let offset = directory.length

directory.writeUInt16LE(1, 2)
directory.writeUInt16LE(sizes.length, 4)

for (const size of sizes) {
  const image = tabIcon(size)
  const entry = 6 + images.length * 16

  directory[entry] = directory[entry + 1] = size
  directory.writeUInt16LE(1, entry + 4)
  directory.writeUInt16LE(32, entry + 6)
  directory.writeUInt32LE(image.length, entry + 8)
  directory.writeUInt32LE(offset, entry + 12)

  writeFileSync(new URL('tilto-' + size + '.png', shared), image)
  images.push(image)
  offset += image.length
}

writeFileSync(new URL('../../site/favicon.ico', import.meta.url), Buffer.concat([directory, ...images]))
