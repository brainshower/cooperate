// =============================================================================
// Keeps the copyright and license comments of the packages listed here in the
// built code. Minifiers keep only "legal" comments (/*! … */), and most
// packages' headers are plain /* … */ comments, so they are dropped. For most
// licenses THIRD_PARTY_NOTICES.txt carries the notice instead; elkjs's
// license (EPL-2.0 §3.3) asks that the notices in the program stay in every
// copy, so its headers are marked as legal comments before bundling.
// =============================================================================

import { readFileSync } from 'node:fs'

/** Files whose license and copyright comments the build keeps. */
export const KEEP_HEADERS = /[\\/]node_modules[\\/]elkjs[\\/].*\.m?js$/

const HEADER = /^([ \t]*)\/\*(?!!)([\s\S]*?)\*\//gm

/** Marks each block comment that starts a line and names a copyright or license as one minifiers keep. */
export function markLicenseHeaders(code) {
  return code.replace(HEADER, (comment, indent, body) => (/copyright|license/i.test(body) ? `${indent}/*!${body}*/` : comment))
}

/** The marked license headers in `code`, in order. */
function headersIn(code) {
  return [...markLicenseHeaders(code).matchAll(/\/\*![\s\S]*?\*\//g)].map(match => match[0]).filter(header => /copyright|license/i.test(header))
}

/** For the Vite builds. Rollup drops a module's comments as it bundles it,
 *  and the minifier drops the rest, so the headers are collected as each
 *  listed file loads and put back, as kept comments, at the end of every
 *  finished chunk that holds its code (at the end, so the chunk's source map
 *  still lines up; before the source map link, if there is one). */
export function licenseHeadersVitePlugin() {
  const headers = new Map()
  return {
    name: 'license-headers',
    transform(code, id) {
      const file = id.split('?')[0]
      if (!KEEP_HEADERS.test(file)) return null
      const found = headersIn(code)
      if (found.length) headers.set(file, found)
      return null
    },
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        const kept = [...new Set(Object.keys(chunk.modules).flatMap(id => headers.get(id.split('?')[0]) ?? []))]
        if (!kept.length) continue
        const link = chunk.code.match(/\n\/\/# sourceMappingURL=[^\n]*\n?$/)
        const body = link ? chunk.code.slice(0, link.index) : chunk.code
        chunk.code = `${body}\n${kept.join('\n')}\n${link ? link[0].replace(/^\n/, '') : ''}`
      }
    },
  }
}

/** For the esbuild builds (the artifact frame and the extension kit). */
export const licenseHeadersEsbuildPlugin = {
  name: 'license-headers',
  setup(build) {
    build.onLoad({ filter: KEEP_HEADERS }, args => ({ contents: markLicenseHeaders(readFileSync(args.path, 'utf8')), loader: 'js' }))
  },
}
