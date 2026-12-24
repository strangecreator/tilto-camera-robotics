// Run with @videojs/html@10.10.0 and esbuild@0.27.2 installed in the repository root.
import { build } from 'esbuild'

const components = [
  'time', 'hotkey', 'gesture', 'controls', 'container', 'play-button', 'mute-button', 'time-slider',
  'slider-fill', 'slider-track', 'slider-thumb', 'slider-buffer', 'volume-slider', 'controls-group',
  'captions-button', 'controls-content', 'status-announcer', 'fullscreen-button'
]

const modules = ['i18n', 'i18n/locales/ru/register', 'video/player', ...components.map((name) => 'ui/' + name)]

await build({
  stdin: {
    contents: modules.map((path) => "import '@videojs/html/" + path + "'").join('\n'),
    resolveDir: process.cwd()
  },
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  banner: { js: '// Video.js 10.10.0. Built with scripts/build-player.mjs. See /product/player-license.txt.' },
  outfile: 'site/product/player.js',
  plugins: [{
    name: 'site-locales',
    setup(builder) {
      // English and Russian are registered eagerly. Omit lazy imports for all other locales.
      builder.onResolve({ filter: /\/i18n\/locales\// }, (args) => {
        if (args.kind === 'dynamic-import') return { path: args.path, namespace: 'unused' }
      })
      builder.onLoad({ filter: /.*/, namespace: 'unused' }, () => ({ contents: 'export default {}' }))
    }
  }]
})
