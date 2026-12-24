// How long things take, for the log: what kept the main process busy, slow calls, and how an
// extension's page and the app came up. Times, sizes and the names of steps only: never a file's
// name or content, or anything of the user's.
import { performance } from 'node:perf_hooks'
import type { StallCall } from './stallEvidence'

type Write = (line: string) => void
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

// --- Busy and stalled -------------------------------------------------------

const TICK_MS = 100
const STALL_MS = 250
const BUSY_SHARE = 0.9
const BUSY_MS = 3000
/** A stall this long goes to the journal too, as `app.stall` (REQ-069); shorter ones stay in the log. */
const JOURNAL_STALL_MS = 1000
/** Stalls closer together than this are one `app.stall`. */
const STALL_GROUP_MS = 1000

export interface StallEvent { ms: number; stalls?: number; ipc: StallCall[]; gcMs: number; heapMb: number; rssMb: number }
/** Where a long stall's evidence comes from, on the ticks' clock, and where its event goes. */
export interface StallCapture {
  active(): boolean
  calls(from: number, to: number): StallCall[]
  gcMs(from: number, to: number): number
  memory(): { heapMb: number; rssMb: number }
  /** `startedAt`: when the stall began, on the ticks' clock. */
  record(event: StallEvent, startedAt: number): void
  /** Every stall of 250 ms or more as it ends (`at`, on the ticks' clock), for the slow-frame
   *  grouping and the profile trigger (REQ-072 AC3-AC4). */
  stall?(at: number, ms: number): void
}

/** Says when the main process stopped answering (a stall), and when it ran flat out for a while: many
 *  short pieces of work can keep everything waiting with no long stall between them. Feed it ticks. */
export function createBusyWatch(write: Write, capture?: StallCapture) {
  let last: { at: number; cpu: number } | undefined
  let window: { at: number; cpu: number } | undefined
  let busySince: number | undefined
  let stalls = 0, longest = 0, quietUntil = 0
  const summary = { longestStall: 0, busy: 0 }
  // The long stalls not yet recorded: how many, and the longest one's evidence, taken as it ends.
  let longStalls: { to: number; count: number; startedAt: number; event: StallEvent } | undefined
  function noteLongStall(from: number, to: number, ms: number) {
    if (!capture?.active()) return
    if (longStalls && from - longStalls.to >= STALL_GROUP_MS) recordLongStalls()
    const longest = !longStalls || ms > longStalls.event.ms
    const event = longest ? { ms: Math.round(ms), ipc: capture.calls(from, to), gcMs: Math.round(Math.min(ms, capture.gcMs(from, to))), ...capture.memory() } : longStalls!.event
    longStalls = { to, count: (longStalls?.count ?? 0) + 1, startedAt: longest ? to - ms : longStalls!.startedAt, event }
  }
  function recordLongStalls() {
    if (!longStalls || !capture) return
    const { count, startedAt, event } = longStalls
    longStalls = undefined
    capture.record({ ms: event.ms, ...(count > 1 ? { stalls: count } : {}), ipc: event.ipc, gcMs: event.gcMs, heapMb: event.heapMb, rssMb: event.rssMb }, startedAt)
  }
  function endBusy(at: number) {
    if (busySince !== undefined && at - busySince >= BUSY_MS) write(`[busy] the main process ran flat out for ${seconds(at - busySince)}`)
    if (busySince !== undefined) summary.busy += at - busySince
    busySince = undefined
  }
  function reportStalls() {
    if (stalls) write(`[stall] the main process did not answer for ${Math.round(longest)} ms${stalls > 1 ? ` (the longest of ${stalls})` : ''}`)
    stalls = longest = 0
  }
  return {
    summary,
    /** `at`: milliseconds; `cpu`: milliseconds of processor time the process has used. */
    tick(at: number, cpu: number) {
      if (last) {
        const late = at - last.at - TICK_MS
        if (late >= STALL_MS) {
          stalls++; longest = Math.max(longest, late); summary.longestStall = Math.max(summary.longestStall, late)
          if (capture?.stall && capture.active()) capture.stall(at, late)
        }
        if (late >= JOURNAL_STALL_MS) noteLongStall(last.at, at, late)
      }
      if (longStalls && at - longStalls.to >= STALL_GROUP_MS) recordLongStalls()
      last = { at, cpu }
      // At most one line a second, however many stalls.
      if (stalls && at >= quietUntil) { reportStalls(); quietUntil = at + 1000 }
      window ??= { at, cpu }
      if (at - window.at < 1000) return
      const share = (cpu - window.cpu) / (at - window.at)
      if (share >= BUSY_SHARE) busySince ??= window.at
      else endBusy(window.at)
      window = { at, cpu }
    },
  }
}
export type BusyWatch = ReturnType<typeof createBusyWatch>

export function startBusyWatch(write: Write, capture?: StallCapture): BusyWatch & { stop(): void } {
  const watch = createBusyWatch(write, capture)
  const timer = setInterval(() => { const { user, system } = process.cpuUsage(); watch.tick(performance.now(), (user + system) / 1000) }, TICK_MS)
  timer.unref?.()
  return { ...watch, stop: () => clearInterval(timer) }
}

// --- Slow calls -------------------------------------------------------------

const SLOW_FILE_MS = 500
const LARGE_BYTES = 5_000_000
const SLOW_PAGE_CALL_MS = 1000
/** Folders another service keeps in step: where macOS keeps Google Drive, OneDrive and the like, and iCloud Drive. */
const CLOUD = /\/Library\/(CloudStorage|Mobile Documents)\//

/** The line for a call to the file service, or null for one that isn't worth one. Only reads and writes:
 *  a search or a watch takes as long as it takes. */
export function fileCallLine(method: string, params: unknown[], ms: number, bytes: number): string | null {
  if (!/^file\.(read|write|stat|copy|rename|remove|mkdir)/.test(method) || (ms < SLOW_FILE_MS && bytes < LARGE_BYTES)) return null
  const where = typeof params[0] === 'string' && CLOUD.test(params[0]) ? ', in cloud storage' : ''
  return `[file] ${method} took ${seconds(ms)}${bytes >= 100_000 ? `, ${(bytes / 1e6).toFixed(1)} MB` : ''}${where}`
}

/** The line for a call an extension's page made, or null for a quick one. */
export function pageCallLine(extensionId: string, method: string, ms: number): string | null {
  return ms < SLOW_PAGE_CALL_MS ? null : `[extension call] ${extensionId} ${method} took ${seconds(ms)}`
}

// --- Extension pages --------------------------------------------------------

type PageStep = 'address' | 'page' | 'attached' | 'first answer'

/** The steps of each extension page on its way up, by panel: one line when it says it is ready. */
export function createPageLoads(write: Write, now: () => number = () => performance.now()) {
  const loads = new Map<string, { extensionId: string; at: number; steps: Map<PageStep, number> }>()
  const summary = { asked: 0, ready: 0, firstAsked: 0, lastReady: 0 }
  return {
    summary,
    /** Its page was asked for (again, on a reload). */
    begin(panelId: string, extensionId: string) {
      const at = now()
      loads.set(panelId, { extensionId, at, steps: new Map() })
      summary.asked++
      summary.firstAsked ||= at
    },
    step(panelId: string | null | undefined, step: PageStep) {
      const load = panelId ? loads.get(panelId) : undefined
      if (load && !load.steps.has(step)) load.steps.set(step, now() - load.at)
    },
    ready(panelId: string | null | undefined) {
      const load = panelId ? loads.get(panelId) : undefined
      if (!load) return
      loads.delete(panelId!)
      summary.ready++
      summary.lastReady = now()
      const steps = [...load.steps].map(([step, ms]) => `${step} ${seconds(ms)}`).join(', ')
      write(`[extension load] ${load.extensionId} ready in ${seconds(now() - load.at)}${steps ? ` (${steps})` : ''}`)
    },
    closed(panelId: string) { loads.delete(panelId) },
    /** How many asked-for pages have not said they are ready. */
    waiting: () => loads.size,
  }
}

// --- Start-up ---------------------------------------------------------------

/** One line about how the app came up. Times count from when its code started. */
export function startupLine({ windowReady, fileService, pages, busy }: {
  windowReady?: number; fileService?: number; pages: { asked: number; ready: number; firstAsked: number; lastReady: number }; busy: { longestStall: number; busy: number }
}): string {
  const at = (name: string, ms: number | undefined) => `${name} ${ms ? seconds(ms) : 'not yet'}`
  return `[startup] ${[
    at('window', windowReady), at('file service', fileService),
    ...(pages.asked ? [`extension pages ${pages.ready} of ${pages.asked}, asked for at ${seconds(pages.firstAsked)}, ${at('last ready', pages.lastReady)}`] : ['no extension pages']),
    `longest stall ${Math.round(busy.longestStall)} ms`, `flat out for ${seconds(busy.busy)}`,
  ].join('; ')}`
}
