// What each joined extension's page has received while it loads, for the status its window shows
// (Remote Window Loading). The proxy counts the files (proxyServer.ts), the join the page's calls
// (joinedExtensions.ts). The total comes from the files themselves: each names the ones it needs.
import path from 'node:path'
import type { ExtensionLoadProgress } from '../../shared/extensionLoadProgress'

const SPEED_WINDOW_MS = 3_000

export interface FileLoad {
  bytes(count: number): void
  /** The files this one asks for. */
  found(tails: string[]): void
  done(): void
  failed(): void
  /** The page no longer wants it. */
  cancelled(): void
}

interface Entry { bytes: number; loading: number; done: boolean; failed: boolean }

export function createLoadTally(now: () => number = () => performance.now()) {
  let files = new Map<string, Entry>()
  let arrivals: Array<{ at: number; count: number }> = []
  let bytes = 0
  let lastArrival = now()
  let reading = false
  let callsOpen = 0
  let callsFailed = 0

  const entry = (tail: string): Entry => {
    let found = files.get(tail)
    if (!found) { found = { bytes: 0, loading: 0, done: false, failed: false }; files.set(tail, found) }
    return found
  }

  return {
    /** A page was asked for. One opened while another loads shares its count. */
    begin(): void {
      reading = false
      callsFailed = 0
      lastArrival = now()
      if ([...files.values()].some(file => file.loading > 0)) {
        for (const file of files.values()) file.failed = false
        return
      }
      files = new Map()
      arrivals = []
      bytes = 0
    },
    requested(tail: string): FileLoad {
      const file = entry(tail)
      if (file.loading === 0) lastArrival = Math.max(lastArrival, now())
      file.loading++
      file.failed = false
      let open = true
      const end = (settle: () => void) => () => {
        if (!open) return
        open = false
        file.loading--
        settle()
      }
      return {
        bytes(count) {
          file.bytes += count
          bytes += count
          lastArrival = now()
          arrivals.push({ at: lastArrival, count })
        },
        found(tails) { for (const found of tails) entry(found) },
        done: end(() => { file.done = true }),
        failed: end(() => { file.failed = true }),
        cancelled: end(() => { if (!file.done && file.loading === 0) files.delete(tail) }),
      }
    },
    /** The page called the server; the returned function takes whether it was answered. */
    called(method: string): (answered: boolean) => void {
      if (!method.startsWith('cate.panel.')) reading = true
      if (callsOpen++ === 0) lastArrival = now()
      return answered => {
        callsOpen--
        if (answered) lastArrival = now()
        else callsFailed++
      }
    },
    snapshot(): ExtensionLoadProgress {
      const at = now()
      arrivals = arrivals.filter(arrival => at - arrival.at < SPEED_WINDOW_MS)
      const recent = arrivals.reduce((sum, arrival) => sum + arrival.count, 0)
      const span = arrivals.length ? Math.max(1_000, Math.min(SPEED_WINDOW_MS, at - arrivals[0].at + 1_000)) : 1
      const list = [...files].map(([tail, file]) => ({
        name: fileName(tail), bytes: file.bytes,
        state: file.loading > 0 ? 'loading' as const : file.failed ? 'failed' as const : file.done ? 'done' as const : 'waiting' as const,
      }))
      return {
        files: list, total: list.length, bytes,
        done: list.filter(file => file.state === 'done').length,
        failed: list.filter(file => file.state === 'failed').length,
        bytesPerSecond: Math.round(recent / span * 1_000),
        quietMs: Math.round(at - lastArrival),
        reading, callsOpen, callsFailed,
      }
    },
  }
}
export type LoadTally = ReturnType<typeof createLoadTally>

/** A file as the list names it: a library by its name, without the kit's folders and build marks. */
function fileName(tail: string): string {
  if (!tail) return 'index.html'
  if (!tail.startsWith('__kit/')) return tail
  const name = path.posix.basename(tail, '.js')
  // A shared part is only called "chunk": its mark tells it from the others.
  return name.startsWith('chunk-') ? name : name.replace(/(-[A-Z0-9]{8})+$/, '')
}

// ---------------------------------------------------------------------------
// The files a file asks for
// ---------------------------------------------------------------------------

const IMPORT = /\b(?:from|import)\s*(["'])((?:\.{1,2}\/|\/ext\/)[^"'\n]+)\1/g
const PAGE_FILE = /<(?:script\b[^>]*?\ssrc|link\b[^>]*?\shref)\s*=\s*(["'])([^"'\n]+)\1/gi

/** `specifier`, written in the file at `tail`, as a path under the extension's route. */
function tailOf(specifier: string, tail: string): string | null {
  const clean = specifier.replace(/[?#].*$/, '')
  if (clean.startsWith('/ext/')) return clean.split('/').slice(3).join('/')
  if (/^([a-z][\w+.-]*:|\/)/i.test(clean)) return null
  return path.posix.join(path.posix.dirname(tail), clean)
}

function tailsIn(text: string, pattern: RegExp, tail: string): string[] {
  const tails = [...text.matchAll(pattern)].map(match => tailOf(match[2], tail)).filter(found => found !== null)
  return [...new Set(tails)]
}

export const importedTails = (code: string, tail: string): string[] => tailsIn(code, IMPORT, tail)
export const pageTails = (html: string, tail: string): string[] => tailsIn(html, PAGE_FILE, tail)

// ---------------------------------------------------------------------------
// One tally per joined route
// ---------------------------------------------------------------------------

const tallies = new Map<string, LoadTally>()
const keyOf = (extensionId: string, workspaceId: string) => `${workspaceId} ${extensionId}`

export function loadTally(extensionId: string, workspaceId: string): LoadTally {
  const key = keyOf(extensionId, workspaceId)
  let tally = tallies.get(key)
  if (!tally) { tally = createLoadTally(); tallies.set(key, tally) }
  return tally
}

export function forgetLoad(extensionId: string, workspaceId: string): void {
  tallies.delete(keyOf(extensionId, workspaceId))
}

/** Null when no page of it was asked for here. */
export function loadProgress(extensionId: string, workspaceId: string): ExtensionLoadProgress | null {
  return tallies.get(keyOf(extensionId, workspaceId))?.snapshot() ?? null
}
