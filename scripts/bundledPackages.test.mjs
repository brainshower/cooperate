// Bundled packages — each Vite build records which npm packages its output holds, for the third-party notices.
// NO-TRACE: License Notices Brief §4 step 1 (public repository project 4) has no Test Plan.
import { describe, expect, it } from 'vitest'
import { BUNDLED_PACKAGES_FILE, bundledPackagesPlugin, metafilePackages } from './bundledPackages.mjs'

describe('the Vite build record', () => {
  it('lists the packages whose code is in the output, styles included, and leaves out code shaken away and the app\'s own files', () => {
    const emitted = []
    const plugin = bundledPackagesPlugin()
    plugin.generateBundle.call({ emitFile: file => emitted.push(file) }, {}, {
      'index.js': { type: 'chunk', modules: {
        '/repo/node_modules/react/index.js': { renderedLength: 120 },
        '/repo/node_modules/a/node_modules/b/x.js': { renderedLength: 5 },
        '/repo/node_modules/unused/index.js': { renderedLength: 0 },
        '/repo/node_modules/@xterm/xterm/css/xterm.css': { renderedLength: 0 },
        '/repo/src/main/index.ts': { renderedLength: 900 },
      } },
      'lazy.js': { type: 'chunk', modules: { '/repo/node_modules/elkjs/lib/elk.bundled.js': { renderedLength: 9 } } },
      'style.css': { type: 'asset', source: '' },
    })

    expect(emitted).toStrictEqual([{ type: 'asset', fileName: BUNDLED_PACKAGES_FILE, source: `${JSON.stringify({ packages: [
      'node_modules/@xterm/xterm', 'node_modules/a/node_modules/b', 'node_modules/elkjs', 'node_modules/react',
    ] }, null, 2)}\n` }])
  })
})

describe('an esbuild metafile', () => {
  it('lists the packages among its inputs', () => {
    expect(metafilePackages({ inputs: { 'node_modules/react/index.js': {}, 'src/x.ts': {}, 'node_modules/react/cjs/react.js': {}, 'kit-entry:react': {} } })).toStrictEqual(['node_modules/react'])
  })
})
