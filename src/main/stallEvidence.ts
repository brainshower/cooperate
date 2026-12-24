// What was going on when the main process stalled (REQ-069): the calls from the windows that were
// running, and the garbage collector's pauses. Channel names and times only: never a call's
// arguments or results. Both lists are fixed rings, so a call or a pause costs a few writes.
import { performance } from 'node:perf_hooks'

/** How many calls the rolling list holds; older ones are overwritten. */
export const RECENT_CALLS_KEPT = 256
/** Calls that started this long before a stall are not part of it. */
const KEEP_MS = 10_000
/** The most calls a stall names. */
const MOST_CALLS = 10
const GC_PAUSES_KEPT = 64

export interface StallCall { channel: string; ms: number; running: boolean }

export function createRecentCalls(now: () => number = () => performance.now(), size = RECENT_CALLS_KEPT) {
  const channels: string[] = new Array(size)
  const starts = new Float64Array(size)
  const ends = new Float64Array(size)
  const ids = new Float64Array(size).fill(-1)
  let next = 0
  return {
    /** A call started; its id ends it. */
    begin(channel: string): number {
      const id = next++, slot = id % size
      ids[slot] = id; channels[slot] = channel; starts[slot] = now(); ends[slot] = NaN
      return id
    },
    end(id: number): void {
      const slot = id % size
      if (ids[slot] === id) ends[slot] = now()
    },
    /** The calls running at some point from `from` to `to`, the longest first: how long each had run by `to`. */
    during(from: number, to: number): StallCall[] {
      const found: StallCall[] = []
      for (let slot = 0; slot < size; slot++) {
        if (ids[slot] < 0) continue
        const start = starts[slot], end = ends[slot], running = Number.isNaN(end) || end > to
        if (start > to || start < from - KEEP_MS || (!running && end < from)) continue
        found.push({ channel: channels[slot], ms: Math.round((running ? to : end) - start), running })
      }
      return found.sort((a, b) => b.ms - a.ms).slice(0, MOST_CALLS)
    },
    /** How many calls it holds. */
    held: () => Math.min(next, size),
  }
}

/** The garbage collector's recent pauses. */
export function createGcPauses(size = GC_PAUSES_KEPT) {
  const starts = new Float64Array(size)
  const lengths = new Float64Array(size)
  let next = 0
  return {
    add(start: number, ms: number): void {
      const slot = next++ % size
      starts[slot] = start; lengths[slot] = ms
    },
    /** Milliseconds of pause from `from` to `to`. */
    within(from: number, to: number): number {
      let total = 0
      for (let slot = 0; slot < Math.min(next, size); slot++) {
        const start = Math.max(starts[slot], from), end = Math.min(starts[slot] + lengths[slot], to)
        if (end > start) total += end - start
      }
      return total
    },
  }
}

/** The main process's calls from its windows, kept while capture is on (`journalIpcHandler`). */
export const recentIpcCalls = createRecentCalls()
