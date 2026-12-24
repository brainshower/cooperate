// Counters of repeated work (REQ-073): much lag has no single slow function, only the same work
// done far too often. While capture is on, main counts calls, bytes and time per IPC channel (both
// ways), requests per runtime method, and file reads and writes per kind of file; each window sends
// its renders per component and updates per state store as 10-second totals. Every 10 seconds a
// counter past its limit records `app.storm`, once per source a minute (`repeats` counts the
// windows folded in), with the other counters high in the same window alongside.
//
// The hot path is one boolean, a map lookup and integer adds: no allocation and no serialization.
// The memory is fixed: at most NAMES_PER_KIND names per kind (the rest are counted as `other`), a
// window's totals capped, and a minute of the highest counters kept for a flag (REQ-075). With
// capture off nothing is counted and no timer runs.
import type { JournalInput } from './envelope'

/** The counters' window. */
export const COUNTER_WINDOW_MS = 10_000
/** A storm: this many in one window (REQ-073 AC2). */
export const STORM_LIMITS = { render: 200, ipcCalls: 500, ipcBytes: 5_000_000, store: 300, fileWrites: 60, runtime: 200 }
/** A storm is recorded once per source in this long; the windows between are its `repeats`. */
export const STORM_GAP_MS = 60_000
/** The most storms recorded in an hour, across sources. */
export const STORMS_PER_HOUR = 12
/** A counter at this share of its limit is high enough to go alongside a storm. */
export const ALONGSIDE_SHARE = 0.25
/** The most names counted per kind of work; more are counted together as `other`. */
export const NAMES_PER_KIND = 128
/** How many windows a flag's evidence reaches back (a minute) … */
export const RECENT_WINDOWS = 6
/** … and the highest counters it keeps of each. */
export const COUNTERS_PER_WINDOW = 10
/** The most totals main takes from the windows in one window. */
export const WINDOW_ENTRIES_PER_WINDOW = 256
const MOST_ALONGSIDE = 5
const HOUR_MS = 3_600_000
const OTHER = 'other'

type What = 'render' | 'ipc' | 'store' | 'file' | 'runtime'
export interface WindowTotal { what: 'render' | 'store'; name: string; count: number }
export interface WorkCountersOptions {
  /** Writes the event; its id, or undefined. */
  record: (event: JournalInput) => string | undefined
  now?: () => number
}

type Entry = { what: What; name: string; count: number; bytes?: number; ms?: number; process: 'main' | 'window'; op?: 'read' | 'write' }
interface Ranked extends Entry { share: number }
type Alongside = Array<{ what: What; name: string; count: number }>
interface Storm { lastAt: number; repeats: number; latest?: { entry: Ranked; alongside: Alongside } }

/** A fixed table of counters, one slot per name. */
class Table {
  readonly slots = new Map<string, number>()
  readonly names: string[] = []
  readonly count = new Uint32Array(NAMES_PER_KIND + 1)
  readonly bytes = new Float64Array(NAMES_PER_KIND + 1)
  readonly ms = new Float64Array(NAMES_PER_KIND + 1)

  add(name: string, bytes: number, ms: number): void {
    let slot = this.slots.get(name)
    if (slot === undefined) {
      if (this.names.length < NAMES_PER_KIND) { slot = this.names.length; this.names.push(name) }
      else { slot = NAMES_PER_KIND; this.names[NAMES_PER_KIND] = OTHER }
      this.slots.set(name, slot)
      if (this.slots.size > NAMES_PER_KIND + 1) this.slots.delete(name)
    }
    this.count[slot]++
    if (bytes > 0) this.bytes[slot] += bytes
    if (ms > 0) this.ms[slot] += ms
  }

  /** The window's counters, and the table emptied for the next. */
  take(what: What, op?: 'read' | 'write'): Entry[] {
    const entries: Entry[] = []
    for (let slot = 0; slot < this.names.length; slot++) {
      if (!this.count[slot]) continue
      entries.push({ what, name: this.names[slot], count: this.count[slot], bytes: Math.round(this.bytes[slot]), ms: Math.round(this.ms[slot]), process: 'main', ...(op ? { op } : {}) })
    }
    this.count.fill(0); this.bytes.fill(0); this.ms.fill(0)
    return entries
  }

  clear(): void { this.take('ipc') }
}

/** An entry's share of its limit: 1 or more is a storm. Reads of a file kind have no limit of
 *  their own (the runtime method's covers them). */
function shareOf(entry: Entry): number {
  switch (entry.what) {
    case 'render': return entry.count / STORM_LIMITS.render
    case 'store': return entry.count / STORM_LIMITS.store
    case 'runtime': return entry.count / STORM_LIMITS.runtime
    case 'ipc': return Math.max(entry.count / STORM_LIMITS.ipcCalls, (entry.bytes ?? 0) / STORM_LIMITS.ipcBytes)
    case 'file': return entry.op === 'write' ? entry.count / STORM_LIMITS.fileWrites : 0
  }
}
/** A counter that reaches its limit in a window is a storm. */
const isStorm = (entry: Ranked) => entry.share >= 1

export function createWorkCounters(options: WorkCountersOptions) {
  const now = options.now ?? (() => Date.now())
  const ipc = new Table(), runtime = new Table(), reads = new Table(), writes = new Table()
  let pending: Entry[] = []
  let recent: Array<{ at: number; entries: Entry[] }> = []
  const storms = new Map<string, Storm>()
  const recordedAt: number[] = []
  let timer: ReturnType<typeof setInterval> | undefined
  let on = false

  function record(entry: Ranked, alongside: Alongside, repeats: number, at: number): boolean {
    while (recordedAt.length && recordedAt[0] <= at - HOUR_MS) recordedAt.shift()
    if (recordedAt.length >= STORMS_PER_HOUR) return false
    recordedAt.push(at)
    options.record({ kind: 'app.storm', data: {
      what: entry.what, name: entry.name, count: entry.count, windowMs: COUNTER_WINDOW_MS,
      ...(entry.bytes ? { bytes: entry.bytes } : {}), ...(entry.ms ? { ms: entry.ms } : {}), process: entry.process,
      ...(repeats ? { repeats } : {}), ...(alongside.length ? { alongside } : {}),
    } })
    return true
  }

  function close(): void {
    const at = now()
    const entries: Ranked[] = [
      ...ipc.take('ipc'), ...runtime.take('runtime'), ...writes.take('file', 'write'), ...reads.take('file', 'read'), ...pending,
    ].map(entry => ({ ...entry, share: shareOf(entry) }))
    pending = []
    entries.sort((a, b) => b.share - a.share || b.count - a.count)
    const storming = new Set<string>()
    for (const entry of entries) {
      if (!isStorm(entry)) continue
      const source = `${entry.what}:${entry.name}`
      if (storming.has(source)) continue
      storming.add(source)
      const alongside = entries.filter(other => other !== entry && other.share >= ALONGSIDE_SHARE && `${other.what}:${other.name}` !== source)
        .slice(0, MOST_ALONGSIDE).map(({ what, name, count }) => ({ what, name, count }))
      const state = storms.get(source)
      if (!state || at - state.lastAt >= STORM_GAP_MS) {
        const repeats = state?.repeats ?? 0
        if (record(entry, alongside, repeats, at)) storms.set(source, { lastAt: at, repeats: 0 })
        else storms.set(source, { lastAt: state?.lastAt ?? 0, repeats: repeats + 1, latest: { entry, alongside } })
      } else {
        state.repeats++
        state.latest = { entry, alongside }
      }
    }
    // A storm that has stopped: the windows folded in since its last line are written once.
    for (const [source, state] of storms) {
      if (storming.has(source) || at - state.lastAt < STORM_GAP_MS) continue
      if (state.repeats && state.latest && record(state.latest.entry, state.latest.alongside, state.repeats, at)) storms.set(source, { lastAt: at, repeats: 0 })
      else if (!state.repeats) storms.delete(source)
    }
    // A minute of the highest counters, for a flag.
    recent.push({ at, entries: entries.slice(0, COUNTERS_PER_WINDOW).map(({ share: _share, ...entry }) => entry) })
    if (recent.length > RECENT_WINDOWS) recent = recent.slice(-RECENT_WINDOWS)
  }

  return {
    /** Capture is on: counting starts, and a window closes every 10 seconds. */
    start(): void {
      if (on) return
      on = true
      timer = setInterval(close, COUNTER_WINDOW_MS)
      ;(timer as { unref?: () => void }).unref?.()
    },
    /** Capture is off: counting stops, the timer stops and everything kept goes. */
    stop(): void {
      on = false
      if (timer) clearInterval(timer)
      timer = undefined
      ipc.clear(); runtime.clear(); reads.clear(); writes.clear()
      pending = []; recent = []; storms.clear(); recordedAt.length = 0
    },
    get on(): boolean { return on },
    /** A call on an IPC channel, either way: its estimated bytes and the time it took. */
    ipc(channel: string, bytes: number, ms: number): void { if (on) ipc.add(channel, bytes, ms) },
    /** A request to a workspace's runtime: the bytes of its answer and how long it took. */
    runtime(method: string, bytes: number, ms: number): void { if (on) runtime.add(method, bytes, ms) },
    /** A file read or write, by the kind of file (fileKinds.ts), never its path. */
    file(op: 'read' | 'write', kind: string, bytes: number, ms: number): void { if (on) (op === 'write' ? writes : reads).add(kind, bytes, ms) },
    /** A window's renders per component and updates per store over its last 10 seconds. */
    windowTotals(_windowId: number, totals: WindowTotal[]): void {
      if (!on) return
      for (const total of totals) {
        if (pending.length >= WINDOW_ENTRIES_PER_WINDOW) break
        pending.push({ what: total.what, name: total.name, count: total.count, process: 'window' })
      }
    },
    /** The last minute's highest counters, newest first, each with its age (a flag's evidence). */
    recent(at = now()): Array<{ ago: number } & Entry> {
      return recent.filter(window => window.at > at - RECENT_WINDOWS * COUNTER_WINDOW_MS - COUNTER_WINDOW_MS).reverse()
        .flatMap(window => window.entries.map(entry => ({ ago: Math.max(0, at - window.at), ...entry })))
    },
    /** How many names a kind of work counts (tests). */
    names(what: 'ipc' | 'runtime' | 'file'): number { return (what === 'ipc' ? ipc : what === 'runtime' ? runtime : writes).slots.size },
  }
}
export type WorkCounters = ReturnType<typeof createWorkCounters>

let recordStorm: ((event: JournalInput) => string | undefined) | undefined
/** The app's counters: the IPC, runtime and window paths count into these while capture is on;
 *  captureRuntime starts and stops them with capture and says where their storms go. */
export const workCounts = createWorkCounters({ record: event => recordStorm?.(event) })
export function recordWorkStormsWith(record: (event: JournalInput) => string | undefined): void { recordStorm = record }
