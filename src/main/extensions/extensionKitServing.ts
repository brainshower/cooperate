// =============================================================================
// How the extension proxy hands the UI kit to an extension the agent built
// (Extensions REQ-022). The panel's folder holds plain source files and no
// build step, so on the way out the proxy:
//   - compiles .jsx / .tsx / .ts to plain JavaScript modules (sucrase),
//   - points every bare import at the built kit (/ext/<token>/__kit/…), so the
//     page needs no import map and no inline script,
//   - puts the kit head (theme base colours, Tailwind) first in the page.
// A library outside the kit, or a file that doesn't compile, becomes a module
// that throws an error naming it, so the panel's console says what is wrong.
// Everything here is pure except loadExtensionKit, which reads the built kit.
// =============================================================================

import path from 'path'
import { readFileSync, statSync } from 'fs'
import { transform, type Transform } from 'sucrase'
import { BRAND } from '../../shared/brand'
import { KIT_ROUTE, injectKitHead, kitHead } from '../../extension-kit/kitHead'

export { KIT_ROUTE, injectKitHead }

/** Source files the proxy compiles before serving. */
const COMPILED: Record<string, Transform[]> = {
  '.jsx': ['jsx', 'typescript'],
  '.tsx': ['jsx', 'typescript'],
  '.ts': ['typescript'],
}
/** Plain modules: served as written, with their bare imports pointed at the kit. */
const PLAIN_MODULES = new Set(['.js', '.mjs'])

/** What a relative import with no extension may mean, in the order tried. */
export const IMPLIED_EXTENSIONS = ['.jsx', '.tsx', '.ts', '.js'] as const

export function isPanelModule(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  return ext in COMPILED || PLAIN_MODULES.has(ext)
}

export function kitModuleNotAvailable(name: string): string {
  return `module not available: ${name}. Extensions can only use the libraries bundled with ${BRAND.name}.`
}

/** A module that fails with `message` when the panel loads it. */
export function throwingModule(message: string, exported: readonly string[] = []): string {
  const named = exported.filter(name => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name))
  return `throw new Error(${JSON.stringify(message)});\n` +
    (named.length ? `export const ${named.map(name => `${name} = undefined`).join(', ')};\n` : '') +
    (exported.includes('default') ? 'export default undefined;\n' : '')
}

/** A stylesheet imported from a module (`import './panel.css'`): a module that links it. */
export function stylesheetModule(): string {
  return `const link = document.createElement('link');\nlink.rel = 'stylesheet';\n` +
    `link.href = import.meta.url.replace(/\\?.*$/, '');\ndocument.head.appendChild(link);\nexport default link.href;\n`
}

// ---------------------------------------------------------------------------
// Import rewriting
// ---------------------------------------------------------------------------

/** Where an import goes instead. `withoutBindings` drops the imported names, so
 *  a module that only throws still links and its error is the one reported. */
export interface ImportTarget { url: string; withoutBindings?: boolean }
export type ImportResolver = (specifier: string) => ImportTarget | null

const STATIC_IMPORT = /import\s*(?:([\w$*{}\s,]+?)\s*from\s*)?(['"])([^'"\n]+)\2/y
const DYNAMIC_IMPORT = /import\s*\(\s*(['"])([^'"\n]+)\1/y
const EXPORT_FROM = /export\s*(\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"\n]+)\2/y
/** After one of these, a `/` starts a regular expression, not a division. */
const BEFORE_REGEX = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^'])
const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'instanceof', 'yield', 'await'])

function skipString(code: string, start: number): number {
  const quote = code[start]
  let i = start + 1
  while (i < code.length && code[i] !== quote && code[i] !== '\n') i += code[i] === '\\' ? 2 : 1
  return i + 1
}

function skipTemplate(code: string, start: number): number {
  let i = start + 1
  while (i < code.length && code[i] !== '`') {
    if (code[i] === '\\') { i += 2; continue }
    if (code[i] === '$' && code[i + 1] === '{') {
      let depth = 1
      i += 2
      while (i < code.length && depth > 0) {
        const c = code[i]
        if (c === '{') depth++
        else if (c === '}') depth--
        else if (c === '"' || c === "'") { i = skipString(code, i); continue }
        else if (c === '`') { i = skipTemplate(code, i); continue }
        i++
      }
      continue
    }
    i++
  }
  return i + 1
}

/** The end of a regular expression literal starting at `start`, or -1 when it isn't one. */
function skipRegex(code: string, start: number): number {
  let inClass = false
  for (let i = start + 1; i < code.length; i++) {
    const c = code[i]
    if (c === '\n') return -1
    if (c === '\\') { i++; continue }
    if (c === '[') inClass = true
    else if (c === ']') inClass = false
    else if (c === '/' && !inClass) return i + 1
  }
  return -1
}

const newlines = (text: string): string => text.replace(/[^\n]/g, '')

/** Rewrite the module specifiers of `import … from`, `import '…'`,
 *  `export … from` and `import('…')`. Comments, strings, templates and regular
 *  expressions are passed over, and line numbers are kept. */
export function rewriteImports(code: string, resolve: ImportResolver): string {
  let out = ''
  let copied = 0
  let i = 0
  let before = '' // the last character of code that isn't white space
  let word = '' // the last word, when `before` ended one
  const replace = (from: number, to: number, text: string): void => { out += code.slice(copied, from) + text; copied = to }

  while (i < code.length) {
    const c = code[i]
    const next = code[i + 1]
    if (c === '/' && next === '/') { const end = code.indexOf('\n', i); i = end < 0 ? code.length : end; continue }
    if (c === '/' && next === '*') { const end = code.indexOf('*/', i + 2); i = end < 0 ? code.length : end + 2; continue }
    if (c === '"' || c === "'") { i = skipString(code, i); before = c; word = ''; continue }
    if (c === '`') { i = skipTemplate(code, i); before = c; word = ''; continue }
    if (c === '/') {
      const end = BEFORE_REGEX.has(before) || KEYWORDS_BEFORE_REGEX.has(word) ? skipRegex(code, i) : -1
      i = end < 0 ? i + 1 : end
      before = '/'; word = ''
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let end = i + 1
      while (end < code.length && /[\w$]/.test(code[end])) end++
      const found = code.slice(i, end)
      if ((found === 'import' || found === 'export') && before !== '.') {
        const matched = found === 'import' ? importAt(code, i, resolve) : exportAt(code, i, resolve)
        if (matched) { replace(i, matched.end, matched.text); i = matched.end; before = ')'; word = ''; continue }
      }
      i = end; before = 'a'; word = found
      continue
    }
    if (!/\s/.test(c)) { before = c; word = '' }
    i++
  }
  return out + code.slice(copied)
}

function importAt(code: string, at: number, resolve: ImportResolver): { end: number; text: string } | null {
  DYNAMIC_IMPORT.lastIndex = at
  const dynamic = DYNAMIC_IMPORT.exec(code)
  if (dynamic) {
    const target = resolve(dynamic[2])
    const text = target ? dynamic[0].slice(0, dynamic[0].length - dynamic[2].length - 1) + target.url + dynamic[1] : dynamic[0]
    return { end: DYNAMIC_IMPORT.lastIndex, text }
  }
  STATIC_IMPORT.lastIndex = at
  const found = STATIC_IMPORT.exec(code)
  if (!found) return null
  const target = resolve(found[3])
  if (!target) return { end: STATIC_IMPORT.lastIndex, text: found[0] }
  // eslint-disable-next-line messages/no-hardcoded-message -- this template emits JavaScript import syntax
  if (target.withoutBindings) return { end: STATIC_IMPORT.lastIndex, text: `import ${JSON.stringify(target.url)}${newlines(found[0])}` }
  return { end: STATIC_IMPORT.lastIndex, text: found[0].slice(0, found[0].length - found[3].length - 1) + target.url + found[2] }
}

function exportAt(code: string, at: number, resolve: ImportResolver): { end: number; text: string } | null {
  EXPORT_FROM.lastIndex = at
  const found = EXPORT_FROM.exec(code)
  if (!found) return null
  const target = resolve(found[3])
  if (!target) return { end: EXPORT_FROM.lastIndex, text: found[0] }
  // eslint-disable-next-line messages/no-hardcoded-message -- this template emits JavaScript import syntax
  if (target.withoutBindings) return { end: EXPORT_FROM.lastIndex, text: `import ${JSON.stringify(target.url)}${newlines(found[0])}` }
  return { end: EXPORT_FROM.lastIndex, text: found[0].slice(0, found[0].length - found[3].length - 1) + target.url + found[2] }
}

/** Same spellings the artifact frame accepts: `@/components/ui/button.jsx`. */
const withoutSourceExtension = (specifier: string): string => specifier.replace(/\.(jsx|tsx|js|ts)$/, '')

/** A path the browser resolves by itself: relative, absolute, or a full URL. */
function isPathOrUrl(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/') || /^(https?|data|blob):/i.test(specifier)
}

/** Kit names go to their built file; any other bare name goes to a module that
 *  says it isn't available; paths are left to the browser (a `.css` path
 *  becomes a module that links the stylesheet). */
export function kitImportResolver(kitUrl: string, modules: Readonly<Record<string, string>>): ImportResolver {
  return specifier => {
    if (isPathOrUrl(specifier)) return /^\.{0,2}\/[^?#]*\.css$/i.test(specifier) ? { url: `${specifier}?module` } : null
    const name = withoutSourceExtension(specifier)
    if (Object.prototype.hasOwnProperty.call(modules, name)) return { url: kitUrl + modules[name] }
    return { url: `${kitUrl}unavailable.js?name=${encodeURIComponent(specifier)}`, withoutBindings: true }
  }
}

// ---------------------------------------------------------------------------
// Compiling a panel's source file
// ---------------------------------------------------------------------------

/** Names a source file exports, read loosely: enough for a file that doesn't
 *  compile to still link, so its own error is the one the console shows. */
export function exportedNames(source: string): string[] {
  const names = new Set<string>()
  if (/^\s*export\s+default\b/m.test(source)) names.add('default')
  for (const match of source.matchAll(/^\s*export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(match[1])
  for (const match of source.matchAll(/^\s*export\s*\{([^}]*)\}/gm)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (name) names.add(name)
    }
  }
  return [...names]
}

/** One of a panel's source files as the JavaScript module the browser runs.
 *  `fileName` is the path inside the extension, for the error message. */
export function compilePanelModule(source: string, fileName: string, resolve: ImportResolver): string {
  const transforms = COMPILED[path.extname(fileName).toLowerCase()]
  let code = source
  if (transforms) {
    try {
      code = transform(source, { transforms, jsxRuntime: 'automatic', production: true, filePath: fileName }).code
    } catch (error) {
      const err = error as Error & { loc?: { line?: number } }
      const line = typeof err.loc?.line === 'number' ? `:${err.loc.line}` : ''
      const message = String(err.message ?? error).replace(/^Error transforming [^:]*:\s*/, '').replace(/\s*\(\d+:\d+\)\s*$/, '')
      return throwingModule(`${fileName}${line}: ${message}`, exportedNames(source))
    }
  }
  return rewriteImports(code, resolve)
}

// ---------------------------------------------------------------------------
// The built kit (dist/extension-kit)
// ---------------------------------------------------------------------------

export interface ExtensionKit {
  /** Import name → built file, relative to the kit folder. */
  modules: Readonly<Record<string, string>>
  /** The head markup for a page whose kit is served at `kitUrl` (ends with `/`). */
  head(kitUrl: string): string
  /** A built kit file by its path under the kit route; null when there is none
   *  or the path leaves the kit folder. */
  file(relPath: string): { data: Buffer; contentType: string } | null
}

const KIT_CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

/** Read the built kit in `dir`; null when it hasn't been built. Files are kept
 *  in memory and read again only when the file on disk changes (a dev rebuild). */
export function loadExtensionKit(dir: string): ExtensionKit | null {
  const files = new Map<string, { stamp: string; data: Buffer }>()
  const read = (abs: string): Buffer | null => {
    let stamp: string
    try { const stat = statSync(abs); if (!stat.isFile()) return null; stamp = `${stat.mtimeMs}:${stat.size}` } catch { return null }
    const cached = files.get(abs)
    if (cached?.stamp === stamp) return cached.data
    try { const data = readFileSync(abs); files.set(abs, { stamp, data }); return data } catch { return null }
  }
  const manifest = (): { modules: Record<string, string>; theme: string } | null => {
    const raw = read(path.join(dir, 'kit.json'))
    if (!raw) return null
    try { return JSON.parse(raw.toString('utf8')) } catch { return null }
  }
  const first = manifest()
  if (!first) return null
  return {
    get modules() { return manifest()?.modules ?? first.modules },
    head(kitUrl) {
      const current = manifest() ?? first
      return kitHead(kitUrl, read(path.join(dir, current.theme))?.toString('utf8') ?? '')
    },
    file(relPath) {
      let decoded: string
      try { decoded = decodeURIComponent(relPath) } catch { return null }
      const segments = decoded.split('/')
      if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0'))) return null
      const abs = path.join(dir, ...segments)
      if (!abs.startsWith(path.normalize(dir) + path.sep)) return null
      const contentType = KIT_CONTENT_TYPES[path.extname(abs).toLowerCase()]
      const data = contentType ? read(abs) : null
      return data ? { data, contentType: contentType! } : null
    },
  }
}
