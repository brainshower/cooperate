// A CPU profile's summary (REQ-072 AC4-AC6): the functions with the most self time (the samples
// whose top frame is that function), each with its file, line and share of all samples. Files are
// named relative to the build (`dist/…`, `src/…`, `node_modules/…`), never a full path or a page's
// address; scripts that aren't CoOperate's (a browser panel's page, another site) are left out.
//
// Bundle positions are resolved to source through the build's source map where it ships one
// (the windows' renderer bundle does; the main process's doesn't), off the main thread
// (sourceResolver.ts). Where it can't be, the bundle file, line and column stay, and the run's
// `run.start` names the build's commit, whose maps resolve them later.
import { SourceMap } from 'node:module'

/** The most functions a profile's summary names. */
export const PROFILE_TOP = 15
const MOST_FN = 80
const MOST_FILE = 160
/** Not work: the process waiting. Every other pseudo-frame ((program), (garbage collector)) is. */
const IDLE = new Set(['(idle)', '(root)'])

export interface CpuProfile {
  nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number } }>
  samples?: number[]
  startTime: number
  endTime: number
}
export interface ProfileTop { fn: string; file: string; line: number; col?: number; pct: number }
/** A summary line with the script's address it came from, for resolving; never written. */
export interface ProfileFunction extends ProfileTop { url: string }
export interface OriginalPosition { source: string; line: number; col: number; name?: string }

/** A path reduced to where CoOperate's build or its libraries start. */
function buildRelative(path: string): string {
  const normal = path.replace(/\\/g, '/')
  const library = normal.indexOf('/node_modules/')
  if (library >= 0) return normal.slice(library + 1)
  const marker = Math.max(normal.lastIndexOf('/dist/'), normal.lastIndexOf('/src/'))
  if (marker >= 0) return normal.slice(marker + 1)
  if (/^(dist|src|node_modules)\//.test(normal)) return normal
  return normal.slice(normal.lastIndexOf('/') + 1)
}

/** The journal's name for a script's file, or undefined for a script that isn't CoOperate's.
 *  `appOrigin`: the window's own origin (the dev build serves its sources from there). */
export function journalSourceFile(url: string, appOrigin?: string): string | undefined {
  if (!url) return ''
  if (url.startsWith('node:')) return url.slice(0, MOST_FILE)
  let path: string
  if (/^[A-Za-z]:[\\/]/.test(url) || url.startsWith('/')) path = url
  else {
    let parsed: URL
    try { parsed = new URL(url) } catch { return undefined }
    if (parsed.protocol === 'file:') path = decodeURIComponent(parsed.pathname)
    else if (appOrigin && parsed.origin === appOrigin) path = decodeURIComponent(parsed.pathname).replace(/^\/@fs\//, '/')
    else return undefined
  }
  const file = buildRelative(path)
  return (file || path.replace(/^\/+/, '')).slice(-MOST_FILE)
}

/** The origin a window's own scripts load from: `file://` for the packaged app, the dev server's. */
export function scriptOrigin(pageUrl: string): string | undefined {
  try { return pageUrl.startsWith('file:') ? 'file://' : new URL(pageUrl).origin } catch { return undefined }
}

/** The functions with the most self time, one line each however many call-tree nodes they had. */
export function summarizeCpuProfile(profile: CpuProfile, appOrigin?: string): { ms: number; samples: number; top: ProfileFunction[] } {
  const samples = Array.isArray(profile.samples) ? profile.samples : []
  const ms = Math.max(0, Math.round((profile.endTime - profile.startTime) / 1000))
  if (!samples.length) return { ms, samples: 0, top: [] }
  const frames = new Map<number, CpuProfile['nodes'][number]['callFrame']>()
  for (const node of profile.nodes ?? []) frames.set(node.id, node.callFrame)
  const self = new Map<number, number>()
  for (const id of samples) self.set(id, (self.get(id) ?? 0) + 1)
  const byFunction = new Map<string, { entry: Omit<ProfileFunction, 'pct'>; count: number }>()
  for (const [id, count] of self) {
    const frame = frames.get(id)
    if (!frame || IDLE.has(frame.functionName)) continue
    const file = journalSourceFile(frame.url ?? '', appOrigin)
    if (file === undefined) continue
    const line = frame.lineNumber >= 0 ? frame.lineNumber + 1 : 0
    const col = frame.columnNumber >= 0 ? frame.columnNumber + 1 : undefined
    const fn = (frame.functionName || '(anonymous)').slice(0, MOST_FN)
    const key = `${fn}\0${frame.url}\0${line}\0${col}`
    const found = byFunction.get(key)
    if (found) found.count += count
    else byFunction.set(key, { entry: { fn, file, line, ...(col !== undefined && file ? { col } : {}), url: frame.url ?? '' }, count })
  }
  const top = [...byFunction.values()].sort((a, b) => b.count - a.count).slice(0, PROFILE_TOP)
    .map(({ entry, count }) => {
      const { url, ...rest } = entry
      return { ...rest, pct: Math.round((1000 * count) / samples.length) / 10, url }
    })
  return { ms, samples: samples.length, top }
}

/** A 1-based line and column for a 0-based character position in `text` (a long-animation-frame
 *  script reports its character position, not its line). */
export function lineAndColumn(text: string, char: number): { line: number; col: number } {
  const at = Math.max(0, Math.min(char, text.length))
  let line = 1, start = 0
  for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) { line++; start = i + 1 }
  return { line, col: at - start + 1 }
}

/** Where 1-based bundle positions came from, by the bundle's source map; undefined where the map
 *  has nothing on that line, or isn't a map. */
export function resolveSourcePositions(map: unknown, positions: Array<{ line: number; col: number }>): Array<OriginalPosition | undefined> {
  let sourceMap: SourceMap
  try {
    const payload = typeof map === 'string' ? JSON.parse(map) : map
    if (!payload || typeof payload !== 'object' || typeof (payload as { mappings?: unknown }).mappings !== 'string') throw new Error('not-a-map')
    sourceMap = new SourceMap(payload as ConstructorParameters<typeof SourceMap>[0])
  } catch { return positions.map(() => undefined) }
  return positions.map(({ line, col }) => {
    const entry = sourceMap.findEntry(line - 1, Math.max(0, col - 1)) as Partial<{ generatedLine: number; originalSource: string; originalLine: number; originalColumn: number; name: string }>
    if (entry.generatedLine !== line - 1 || typeof entry.originalSource !== 'string' || typeof entry.originalLine !== 'number') return undefined
    const source = buildRelative(entry.originalSource.replace(/^[a-z-]+:\/\/\/?/i, '/').replace(/^(\.\.?\/)+/, ''))
    return { source: source.slice(-MOST_FILE), line: entry.originalLine + 1, col: (entry.originalColumn ?? 0) + 1, ...(entry.name ? { name: entry.name } : {}) }
  })
}

/** The summary as written: a resolved line names its source file and line, an unresolved one its
 *  bundle file, line and column. */
export function applySourcePositions(top: ProfileFunction[], resolved: Array<OriginalPosition | undefined>): ProfileTop[] {
  return top.map(({ url: _url, ...entry }, i) => {
    const original = resolved[i]
    if (!original) return entry
    const { col: _col, ...rest } = entry
    return { ...rest, file: original.source, line: original.line }
  })
}
