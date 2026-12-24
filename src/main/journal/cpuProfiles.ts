// Short CPU profiles (REQ-072 AC4, REQ-075 AC2): when slowness repeats in a process (three slow
// frames or stalls within a minute), or on a flag, that process is sampled for 10 s at about 10 ms.
// Its summary goes to the journal as `app.profile` (the 15 functions with the most self time,
// resolved to source where the build's maps allow) and the profile itself to the evidence folder.
//
// Limits: one profile at a time per process, at most one per process every 10 minutes, and at
// most 20 a day, counting the ones already saved today. A process whose profiler is busy (its
// DevTools are open, or another client holds its debugger) is skipped and keeps its turn. Turning
// capture off cancels what is running; nothing is sampled while it's off.
//
// The trigger takes `repeat`, `flag`, `memory` and `cpu` (memory growth and a busy process,
// REQ-074, call `request`). Processes are `main`, `window:<webContents id>` and, for a later
// step, `runtime:<workspace>`: the runtime has no profiler here yet, so `target` gives none.
import { Session } from 'node:inspector'
import type { JournalInput } from './envelope'
import { applySourcePositions, journalSourceFile, scriptOrigin, summarizeCpuProfile, type CpuProfile, type ProfileFunction, type OriginalPosition } from './profileSummary'
import type { SourceResolver } from './sourceResolver'

/** Slow frames or stalls of one process within … */
export const PROFILE_REPEAT_COUNT = 3
/** … this long start a profile. */
export const PROFILE_REPEAT_WINDOW_MS = 60_000
/** How long a profile samples. */
export const PROFILE_MS = 10_000
/** How often it samples, in microseconds (the protocol's unit): 10 ms. */
export const PROFILE_INTERVAL_US = 10_000
/** The least time between two profiles of one process. */
export const PROFILE_PROCESS_GAP_MS = 600_000
/** The most profiles in a day. */
export const PROFILES_PER_DAY = 20

export type ProfileTrigger = 'repeat' | 'flag' | 'memory' | 'cpu'

/** A process that can be sampled. */
export interface ProfileTarget {
  start(intervalUs: number): Promise<void>
  /** The profile; throws when it was lost (DevTools took the window, the window closed). */
  stop(): Promise<CpuProfile>
  cancel(): void
  /** The origin the process's own scripts load from (a dev window's server). */
  appOrigin?: string
}

export interface CpuProfilesOptions {
  active: () => boolean
  /** The process's profiler, or undefined when it can't be sampled now. */
  target: (process: string) => ProfileTarget | undefined
  /** Writes the event; its id, or undefined. */
  record: (event: JournalInput) => string | undefined
  /** Saves the profile in the evidence folder; its name there. */
  save: (name: string, contents: string) => Promise<string | undefined>
  /** Profiles already saved today (a restart keeps the day's limit). */
  savedToday?: () => Promise<number>
  /** The slow-frame or stall event recorded for the process at that time. */
  causeAt?: (process: string, at: number) => string | undefined
  resolver?: Pick<SourceResolver, 'positions'>
  now?: () => number
  /** How long a profile samples; PROFILE_MS unless a test sets it. */
  durationMs?: number
}

interface Running { target: ProfileTarget; timer?: ReturnType<typeof setTimeout>; cancelled: boolean }

const typeOf = (process: string): 'main' | 'window' | 'runtime' =>
  process === 'main' ? 'main' : process.startsWith('runtime:') ? 'runtime' : 'window'
const dayOf = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` }

/** The profile as saved: files named as the journal names them, never a full path, and a script
 *  that isn't CoOperate's left nameless. Chrome's developer tools open it as it is. */
function savedProfile(profile: CpuProfile, appOrigin?: string): string {
  return JSON.stringify({
    ...profile,
    nodes: profile.nodes.map(node => {
      const file = journalSourceFile(node.callFrame.url ?? '', appOrigin)
      return { ...node, callFrame: { ...node.callFrame, url: file ?? '', ...(file === undefined ? { functionName: '(other)' } : {}) } }
    }),
  })
}

export function createCpuProfiles(options: CpuProfilesOptions) {
  const now = options.now ?? (() => Date.now())
  const running = new Map<string, Running>()
  const lastStart = new Map<string, number>()
  const slowAt = new Map<string, number[]>()
  let day = { key: '', count: 0, seeded: false }

  async function finish(process: string, entry: Running, trigger: ProfileTrigger, startedAt: number, cause: () => string | undefined, number: number) {
    let profile: CpuProfile
    try { profile = await entry.target.stop() } catch { running.delete(process); return }
    running.delete(process)
    if (entry.cancelled || !options.active()) return
    const appOrigin = entry.target.appOrigin
    const summary = summarizeCpuProfile(profile, appOrigin)
    const top = applySourcePositions(summary.top, await resolve(summary.top))
    const stamp = new Date(startedAt).toISOString().slice(11, 19).replace(/:/g, '')
    const file = await options.save(`${typeOf(process)}-${stamp}-${number}.cpuprofile`, savedProfile(profile, appOrigin)).catch(() => undefined)
    if (!options.active()) return
    const id = cause()
    options.record({ kind: 'app.profile', data: {
      process: typeOf(process), trigger, ms: summary.ms, samples: summary.samples, top, ...(file ? { file } : {}), ...(id ? { cause: id } : {}),
    } })
  }

  /** Original positions for the summary's lines that came from a bundle with a map. */
  async function resolve(top: ProfileFunction[]): Promise<Array<OriginalPosition | undefined>> {
    const resolved: Array<OriginalPosition | undefined> = top.map(() => undefined)
    if (!options.resolver) return resolved
    const byUrl = new Map<string, number[]>()
    top.forEach((entry, i) => { if (entry.url.startsWith('file:') && entry.line > 0) byUrl.set(entry.url, [...(byUrl.get(entry.url) ?? []), i]) })
    for (const [url, indexes] of byUrl) {
      const found = await options.resolver.positions(url, indexes.map(i => ({ line: top[i].line, col: top[i].col ?? 1 }))).catch(() => undefined)
      indexes.forEach((index, i) => { resolved[index] = found?.[i] })
    }
    return resolved
  }

  async function request(process: string, trigger: ProfileTrigger, cause?: string, triggeredAt = now()): Promise<boolean> {
    const allowed = () => options.active() && !running.has(process) &&
      !(lastStart.has(process) && now() - lastStart.get(process)! < PROFILE_PROCESS_GAP_MS)
    if (!allowed()) return false
    const today = dayOf(now())
    if (day.key !== today) day = { key: today, count: 0, seeded: false }
    if (!day.seeded) {
      const saved = await options.savedToday?.().catch(() => 0) ?? 0
      if (day.key === today && !day.seeded) day = { key: today, count: Math.max(day.count, saved), seeded: true }
      if (!allowed()) return false
    }
    if (day.count >= PROFILES_PER_DAY) return false
    const target = options.target(process)
    if (!target) return false
    const entry: Running = { target, cancelled: false }
    running.set(process, entry)
    const startedAt = now()
    lastStart.set(process, startedAt)
    const number = ++day.count
    try { await target.start(PROFILE_INTERVAL_US) } catch {
      running.delete(process); lastStart.delete(process); day.count--
      target.cancel()
      return false
    }
    if (entry.cancelled) return false
    const named = () => cause ?? options.causeAt?.(process, triggeredAt)
    entry.timer = setTimeout(() => { void finish(process, entry, trigger, startedAt, named, number) }, options.durationMs ?? PROFILE_MS)
    ;(entry.timer as { unref?: () => void }).unref?.()
    return true
  }

  return {
    /** A slow frame or stall of the process: three within a minute start a profile. */
    slow(process: string, at: number): void {
      if (!options.active()) return
      const times = (slowAt.get(process) ?? []).filter(time => time > at - PROFILE_REPEAT_WINDOW_MS)
      times.push(at)
      slowAt.set(process, times)
      if (slowAt.size > 64) slowAt.delete(slowAt.keys().next().value!)
      if (times.length >= PROFILE_REPEAT_COUNT) void request(process, 'repeat', undefined, at)
    },
    /** Profiles the process now, within the limits; whether it started. */
    request: (process: string, trigger: ProfileTrigger, cause?: string) => request(process, trigger, cause),
    /** Capture turned off: running profiles are dropped and their debuggers let go. */
    cancelAll(): void {
      for (const entry of running.values()) {
        entry.cancelled = true
        if (entry.timer) clearTimeout(entry.timer)
        entry.target.cancel()
      }
      running.clear()
      slowAt.clear()
    },
    get running(): number { return running.size },
  }
}
export type CpuProfiles = ReturnType<typeof createCpuProfiles>

/** A window's contents as the profiler uses them (Electron's WebContents). */
export interface ProfiledContents {
  getType(): string
  isDestroyed(): boolean
  isDevToolsOpened(): boolean
  getURL(): string
  debugger: {
    attach(protocolVersion?: string): void
    isAttached(): boolean
    detach(): void
    sendCommand(method: string, params?: object): Promise<unknown>
    on(event: string, listener: (...args: any[]) => void): unknown
    removeListener(event: string, listener: (...args: any[]) => void): unknown
  }
}

/** One of CoOperate's windows, sampled through its own DevTools protocol client. Never a browser
 *  panel's page or an extension's (`webview` guests, REQ-070 covers pages), and never a window
 *  whose debugger someone else holds or whose DevTools are open. */
export function windowProfileTarget(contents: ProfiledContents): ProfileTarget | undefined {
  try {
    if (contents.isDestroyed() || contents.getType() !== 'window' || contents.isDevToolsOpened() || contents.debugger.isAttached()) return undefined
  } catch { return undefined }
  const dbg = contents.debugger
  let lost = false, attached = false
  const onDetach = () => { lost = true }
  const release = () => {
    dbg.removeListener('detach', onDetach)
    if (attached && !lost && !contents.isDestroyed()) { try { if (dbg.isAttached()) dbg.detach() } catch { /* already gone */ } }
    attached = false
  }
  let appOrigin: string | undefined
  try { appOrigin = scriptOrigin(contents.getURL()) } catch { appOrigin = undefined }
  return {
    appOrigin,
    async start(intervalUs) {
      try {
        dbg.attach('1.3')
        attached = true
        dbg.on('detach', onDetach)
        await dbg.sendCommand('Profiler.enable')
        await dbg.sendCommand('Profiler.setSamplingInterval', { interval: intervalUs })
        await dbg.sendCommand('Profiler.start')
      } catch (error) { release(); throw error }
    },
    async stop() {
      try {
        if (lost || contents.isDestroyed()) throw new Error('profile-lost')
        const { profile } = await dbg.sendCommand('Profiler.stop') as { profile: CpuProfile }
        return profile
      } finally { release() }
    },
    cancel: release,
  }
}

/** The main process, sampled through node's inspector (a session of its own, beside any
 *  debugger attached with --inspect). */
export function mainProfileTarget(): ProfileTarget | undefined {
  const session = new Session()
  let connected = false
  const post = <T>(method: string, params: object = {}) => new Promise<T>((resolve, reject) => {
    session.post(method, params, (error, result) => (error ? reject(error) : resolve(result as T)))
  })
  const release = () => { if (connected) { connected = false; try { session.disconnect() } catch { /* already gone */ } } }
  return {
    async start(intervalUs) {
      try {
        session.connect()
        connected = true
        await post('Profiler.enable')
        await post('Profiler.setSamplingInterval', { interval: intervalUs })
        await post('Profiler.start')
      } catch (error) { release(); throw error }
    },
    async stop() {
      try { return (await post<{ profile: CpuProfile }>('Profiler.stop')).profile } finally { release() }
    },
    cancel: release,
  }
}
