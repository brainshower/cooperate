// Lag evidence (REQ-072, REQ-075): a window's long-animation-frame reports and the main process's
// stalls go to the slow-frame grouping (slowFrames.ts), which counts them towards a CPU profile of
// that process (cpuProfiles.ts). A flag, on any panel or none, writes `perf.evidence` right after
// itself with the last minute, and starts profiles of its window and of the main process.
//
// A frame's scripts are named by their file relative to the build, resolved to the source file
// through the build's map where there is one, and their function; a script that isn't CoOperate's
// (a browser panel's page or another site) is left out. Nothing is kept or sampled with capture off.
//
// The flag's `counters` (REQ-073) and `perf` samples (REQ-074) come from providers a later step
// sets through `provide`; until then they are empty.
import type { ContextEnvelope } from '../../shared/contextCapture'
import type { JournalInput } from './envelope'
import { createCpuProfiles, type ProfileTarget } from './cpuProfiles'
import { PERF_EVIDENCE_LIMITS } from './kinds'
import { journalSourceFile } from './profileSummary'
import { createSlowFrames, SLOW_FRAME_MS, type FrameScript } from './slowFrames'
import type { SourceResolver } from './sourceResolver'

export interface RawFrameScript { url: string; fn: string; char?: number; ms: number }
/** A window's long frame as its renderer reports it (slowFrameReporter.ts). */
export interface RawFrame { at: number; ms: number; layoutMs?: number; scripts: RawFrameScript[]; panels?: Record<string, number> }
/** An entry of a flag's evidence list: its age at the flag, in milliseconds, and its own fields. */
export type AgedEntry = { ago: number } & Record<string, unknown>
type Provider = (now: number) => AgedEntry[]

export interface LagCaptureOptions {
  active: () => boolean
  /** Writes the event; its id, or undefined. */
  record: (event: JournalInput) => string | undefined
  /** Saves a profile in the evidence folder; its name there. */
  save: (name: string, contents: string) => Promise<string | undefined>
  savedToday?: () => Promise<number>
  /** The profiler of a window (by its BrowserWindow id), or undefined when it can't be sampled. */
  windowTarget: (windowId: number) => ProfileTarget | undefined
  mainTarget: () => ProfileTarget | undefined
  /** A runtime's profiler (`runtime:<workspace>`), for a later step; none yet. */
  runtimeTarget?: (workspace: string) => ProfileTarget | undefined
  resolver?: Pick<SourceResolver, 'positions' | 'chars'>
  now?: () => number
  /** How long a profile samples (tests). */
  profileMs?: number
}

const MOST_FN = 80

export function createLagCapture(options: LagCaptureOptions) {
  const now = options.now ?? (() => Date.now())
  let providers: { counters?: Provider; perf?: Provider } = {}
  const profiles = createCpuProfiles({
    active: options.active,
    target: process => {
      if (process === 'main') return options.mainTarget()
      if (process.startsWith('window:')) return options.windowTarget(Number(process.slice(7)))
      if (process.startsWith('runtime:')) return options.runtimeTarget?.(process.slice(8))
      return undefined
    },
    record: options.record,
    save: options.save,
    savedToday: options.savedToday,
    causeAt: (process, at) => frames.causeAt(process, at),
    resolver: options.resolver,
    now,
    durationMs: options.profileMs,
  })
  const frames = createSlowFrames({ active: options.active, record: options.record, onSlow: (process, at) => profiles.slow(process, at), now })

  /** A frame's scripts as the journal names them, longest first: files resolved to source where
   *  the build's map allows, scripts that aren't CoOperate's left out. */
  async function scriptsOf(scripts: RawFrameScript[], appOrigin: string | undefined): Promise<FrameScript[]> {
    const named = [...scripts].sort((a, b) => b.ms - a.ms).slice(0, 10).flatMap(script => {
      const file = journalSourceFile(script.url, appOrigin)
      if (!file) return []
      const fn = (script.fn && script.fn.slice(0, MOST_FN)) || '(anonymous)'
      return [{ ...script, file, fn }]
    })
    const byUrl = new Map<string, number[]>()
    named.forEach((script, i) => { if (script.url.startsWith('file:') && typeof script.char === 'number') byUrl.set(script.url, [...(byUrl.get(script.url) ?? []), i]) })
    for (const [url, indexes] of byUrl) {
      const found = await options.resolver?.chars(url, indexes.map(i => named[i].char!)).catch(() => undefined)
      indexes.forEach((index, i) => { const source = found?.[i]?.original?.source; if (source) named[index].file = source })
    }
    return named.slice(0, 5).map(({ file, fn, ms }) => ({ file, fn, ms: Math.round(ms) }))
  }

  return {
    /** A window's long frames (from its renderer), by its BrowserWindow id and the origin its own
     *  scripts load from. */
    async windowFrames(windowId: number, appOrigin: string | undefined, reported: RawFrame[]): Promise<void> {
      if (!options.active()) return
      for (const frame of reported) {
        if (!(frame.ms >= SLOW_FRAME_MS)) continue
        const scripts = await scriptsOf(frame.scripts, appOrigin)
        frames.window(`window:${windowId}`, [{ at: frame.at, ms: frame.ms, ...(frame.layoutMs ? { layoutMs: frame.layoutMs } : {}), scripts }], frame.panels)
      }
    },
    /** A stall of the main process of 250 ms or more, when it ended (wall clock). */
    mainStall: (at: number, ms: number) => frames.mainStall(at, ms),
    /** REQ-069's app.stall was recorded for a stall over this span: a profile it started names it. */
    stallRecorded: (from: number, to: number, id: string) => frames.noteRecorded('main', from, to, id),
    /** A flag's `perf.evidence`, written right after the flag, and the profiles it starts. */
    flagEvidence(envelope: ContextEnvelope | undefined): ((flag: string) => JournalInput[]) | undefined {
      if (!options.active()) return undefined
      const at = now()
      const recent = frames.recent(at)
      const aged = (provider: Provider | undefined, most: number) => {
        try { return (provider?.(at) ?? []).filter(entry => Number.isFinite(entry?.ago)).slice(0, most) } catch { return [] }
      }
      const counters = aged(providers.counters, PERF_EVIDENCE_LIMITS.counters)
      const perf = aged(providers.perf, PERF_EVIDENCE_LIMITS.perf)
      const windowId = envelope?.rendering?.windowId
      return flag => {
        // The lag being felt now: its window's and the main process's profiles, within their limits.
        if (typeof windowId === 'number' && windowId > 0) void profiles.request(`window:${windowId}`, 'flag', flag)
        void profiles.request('main', 'flag', flag)
        return [{ kind: 'perf.evidence', data: { flag, frames: recent.frames, counters, perf, ...(recent.dropped ? { dropped: recent.dropped } : {}) } }]
      }
    },
    /** Where a flag's counters and process samples come from (REQ-073, REQ-074). */
    provide(next: { counters?: Provider; perf?: Provider }): void { providers = { ...providers, ...next } },
    /** Profiles a process now, within the limits (memory growth and busy processes, REQ-074). */
    profile: profiles.request,
    /** Capture turned off: everything kept goes, timers stop and profiles are cancelled. */
    clear(): void { frames.clear(); profiles.cancelAll() },
  }
}
export type LagCapture = ReturnType<typeof createLagCapture>
