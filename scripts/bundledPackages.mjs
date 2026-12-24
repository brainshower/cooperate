// =============================================================================
// Which npm packages a build's output holds, for the third-party notices
// (scripts/third-party-notices.mjs). The main, preload and renderer builds are
// Vite builds: this plugin writes bundled-packages.json beside their output
// (electron-builder.cjs keeps it out of the app). The artifact frame, the
// extension kit, the runtime daemon and the CLI are esbuild builds: their
// metafile lists the same.
// =============================================================================

import { lockKeyOf } from './thirdPartyNotices.mjs'

export const BUNDLED_PACKAGES_FILE = 'bundled-packages.json'

const STYLE = /\.(css|scss|less)($|\?)/

const sorted = keys => [...new Set(keys.filter(Boolean))].sort()

/** Vite plugin: list the packages whose code (or styles) the output holds. Code
 *  tree-shaken away entirely doesn't count; a stylesheet always does. */
export function bundledPackagesPlugin() {
  return {
    name: 'bundled-packages',
    generateBundle(_options, bundle) {
      const keys = []
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue
        for (const [id, module] of Object.entries(output.modules)) {
          if (module.renderedLength > 0 || STYLE.test(id)) keys.push(lockKeyOf(id))
        }
      }
      this.emitFile({ type: 'asset', fileName: BUNDLED_PACKAGES_FILE, source: `${JSON.stringify({ packages: sorted(keys) }, null, 2)}\n` })
    },
  }
}

/** The packages among an esbuild metafile's inputs, as lock keys. */
export function metafilePackages(metafile) {
  return sorted(Object.keys(metafile.inputs).map(lockKeyOf))
}
