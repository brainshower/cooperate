// Slow frames (REQ-072 AC1-AC3): a window's frames of 200 ms or more (its long-animation-frame
// reports), and the main process's stalls of 250 ms to 1 s, grouped while they come within 2 s of
// each other into one `app.slowframe`. A window's group is always recorded; the main process's
// only when its stalls add up to a second (a stall of a second or more is REQ-069's app.stall).
//
// Every slow frame and stall is also kept for a minute, for a flag's `perf.evidence` (REQ-075),
// and reported to the CPU profile trigger (`onSlow`). Nothing is kept, and no timer runs, while
// capture is off. Names of files and functions, and times, only.
import type { JournalInput } from './envelope'
import { PERF_EVIDENCE_LIMITS } from './kinds'

/** A window's frame this long is slow (the renderer reports only these). */
export const SLOW_FRAME_MS = 200
/** Slow frames closer together than this are one event. */
export const FRAME_GROUP_GAP_MS = 2000
/** A group that keeps going is closed after this long, so a window that never stops stuttering
 *  still writes. */
export const FRAME_GROUP_SPAN_MS = 10_000
/** The main process's stalls from this long … */
export const MAIN_STALL_FROM_MS = 250
/** … up to this long are grouped here; longer ones are app.stall (REQ-069). */
export const MAIN_STALL_RECORDED_MS = 1000
/** A burst of the main process's short stalls is recorded when they add up to this. */
export const MAIN_BURST_MS = 1000
/** The most `app.slowframe` events in any hour; the rest are still kept for a flag and still
 *  count towards a profile. */
export const SLOW_FRAME_EVENTS_PER_HOUR = 30
/** How far back a flag's evidence reaches. */
export const RECENT_FRAMES_MS = 60_000
/** The most frames and stalls a flag's evidence holds. */
export const PERF_FRAMES_KEPT = PERF_EVIDENCE_LIMITS.frames
const MOST_SCRIPTS = 5
const HOUR_MS = 3_600_000
/** How long a recorded event is remembered as the cause of a profile started in its span. */
const CAUSE_KEPT_MS = 120_000

export interface FrameScript { file: string; fn: string; ms: number }
export interface FrameReport { at: number; ms: number; layoutMs?: number; scripts: FrameScript[] }
export interface RecentFrame { ago: number; process: 'window' | 'main'; ms: number; layoutMs?: number; file?: string; fn?: string }

export interface SlowFramesOptions {
  active: () => boolean
  /** Writes the event; its id, or undefined when it wasn't written. */
  record: (event: JournalInput) => string | undefined
  /** A slow frame or stall of `process` (`main` or `window:<id>`), for the profile trigger. */
  onSlow?: (process: string, at: number) => void
  now?: () => number
}

interface Group {
  process: string
  first: number
  last: number
  frames: number
  totalMs: number
  longest: FrameReport
  panels?: Record<string, number>
}

const kindOf = (process: string): 'main' | 'window' => (process === 'main' ? 'main' : 'window')

export function createSlowFrames(options: SlowFramesOptions) {
  const now = options.now ?? (() => Date.now())
  const groups = new Map<string, Group>()
  const recent: Array<{ at: number; frame: Omit<RecentFrame, 'ago'> }> = []
  const droppedAt: number[] = []
  const recordedAt: number[] = []
  const causes: Array<{ process: string; from: number; to: number; id: string }> = []
  let timer: ReturnType<typeof setTimeout> | undefined

  function keep(at: number, frame: Omit<RecentFrame, 'ago'>): void {
    recent.push({ at, frame })
    if (recent.length > PERF_FRAMES_KEPT) { recent.shift(); droppedAt.push(at) }
  }

  function close(group: Group): void {
    groups.delete(group.process)
    const main = group.process === 'main'
    if (main && group.totalMs < MAIN_BURST_MS) return
    const at = now()
    while (recordedAt.length && recordedAt[0] <= at - HOUR_MS) recordedAt.shift()
    if (recordedAt.length >= SLOW_FRAME_EVENTS_PER_HOUR) return
    recordedAt.push(at)
    const { longest } = group
    const scripts = [...longest.scripts].sort((a, b) => b.ms - a.ms).slice(0, MOST_SCRIPTS)
    const id = options.record({ kind: 'app.slowframe', srcTs: new Date(group.first).toISOString(), data: {
      process: kindOf(group.process), frames: group.frames, totalMs: Math.round(group.totalMs), longestMs: Math.round(longest.ms),
      ...(longest.layoutMs ? { layoutMs: Math.round(longest.layoutMs) } : {}), scripts,
      ...(group.panels && Object.keys(group.panels).length ? { panels: group.panels } : {}),
    } })
    if (id) noteRecorded(group.process, group.first, group.last, id)
  }

  /** Closes the groups that are due, and waits for the next one. */
  function schedule(): void {
    if (timer) clearTimeout(timer)
    timer = undefined
    const at = now()
    for (const group of [...groups.values()]) if (dueAt(group) <= at) close(group)
    if (!groups.size) return
    const next = Math.min(...[...groups.values()].map(dueAt))
    timer = setTimeout(schedule, Math.max(0, next - at))
    ;(timer as { unref?: () => void }).unref?.()
  }
  const dueAt = (group: Group) => Math.min(group.last + FRAME_GROUP_GAP_MS, group.first + FRAME_GROUP_SPAN_MS)

  function add(process: string, frame: FrameReport, panels?: Record<string, number>): void {
    const at = frame.at
    let group = groups.get(process)
    if (group && (at - group.last >= FRAME_GROUP_GAP_MS || at - group.first >= FRAME_GROUP_SPAN_MS)) { close(group); group = undefined }
    if (!group) {
      group = { process, first: at, last: at, frames: 0, totalMs: 0, longest: frame }
      groups.set(process, group)
    }
    group.last = at
    group.frames++
    group.totalMs += frame.ms
    if (frame.ms >= group.longest.ms) { group.longest = frame; if (panels) group.panels = panels }
    else if (!group.panels && panels) group.panels = panels
  }

  function noteRecorded(process: string, from: number, to: number, id: string): void {
    const at = now()
    while (causes.length && causes[0].to < at - CAUSE_KEPT_MS) causes.shift()
    causes.push({ process, from, to, id })
  }

  return {
    /** A window's slow frames, as its renderer reported them; `panels`: the panel types on screen. */
    window(process: string, frames: FrameReport[], panels?: Record<string, number>): void {
      if (!options.active()) return
      for (const frame of frames) {
        if (!Number.isFinite(frame.ms) || frame.ms < SLOW_FRAME_MS) continue
        const longest = [...frame.scripts].sort((a, b) => b.ms - a.ms)[0]
        keep(frame.at, { process: 'window', ms: Math.round(frame.ms), ...(frame.layoutMs ? { layoutMs: Math.round(frame.layoutMs) } : {}),
          ...(longest ? { file: longest.file, fn: longest.fn } : {}) })
        add(process, frame, panels)
        options.onSlow?.(process, frame.at)
      }
      schedule()
    },
    /** A stall of the main process of 250 ms or more, when it ended; one of a second or more is
     *  kept and counted but recorded as app.stall. */
    mainStall(at: number, ms: number): void {
      if (!options.active() || !Number.isFinite(ms) || ms < MAIN_STALL_FROM_MS) return
      keep(at, { process: 'main', ms: Math.round(ms) })
      if (ms < MAIN_STALL_RECORDED_MS) { add('main', { at, ms, scripts: [] }); schedule() }
      options.onSlow?.('main', at)
    },
    /** An event recorded elsewhere for a process's slowness (app.stall), as a profile's cause. */
    noteRecorded,
    /** The recorded event whose span holds `at`: what started a profile then. */
    causeAt(process: string, at: number): string | undefined {
      return causes.findLast(cause => cause.process === process && cause.from <= at && at <= cause.to + FRAME_GROUP_GAP_MS)?.id
    },
    /** The last minute of slow frames and stalls, oldest first, for a flag. */
    recent(at = now()): { frames: RecentFrame[]; dropped: number } {
      while (recent.length && recent[0].at < at - RECENT_FRAMES_MS) recent.shift()
      while (droppedAt.length && droppedAt[0] < at - RECENT_FRAMES_MS) droppedAt.shift()
      return { frames: recent.map(entry => ({ ago: Math.max(0, at - entry.at), ...entry.frame })), dropped: droppedAt.length }
    },
    /** Capture turned off: everything kept goes, and the timer stops. */
    clear(): void {
      if (timer) clearTimeout(timer)
      timer = undefined
      groups.clear(); recent.length = 0; droppedAt.length = 0; causes.length = 0
    },
  }
}
export type SlowFrames = ReturnType<typeof createSlowFrames>
