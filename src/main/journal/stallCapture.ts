// A long stall's evidence while capture is on, and its `app.stall` (REQ-069): the calls from the
// windows running in it, the garbage collector's pause within it, and memory.
import { performance, PerformanceObserver } from 'node:perf_hooks'
import type { StallCapture } from '../loadTimes'
import { createGcPauses, recentIpcCalls } from '../stallEvidence'
import { lagEvidence, optimizationCaptureActive, recordJournalEventId } from './captureRuntime'

const MB = 1024 * 1024

/** A time on the ticks' clock (performance.now) as wall-clock milliseconds. */
const wall = (at: number) => Date.now() - (performance.now() - at)

export function journalStallCapture(): StallCapture {
  const pauses = createGcPauses()
  let observer: PerformanceObserver | undefined
  const keep = (entries: PerformanceEntry[]) => { for (const entry of entries) pauses.add(entry.startTime, entry.duration) }
  if (PerformanceObserver.supportedEntryTypes?.includes('gc')) {
    observer = new PerformanceObserver(list => { if (optimizationCaptureActive()) keep(list.getEntries()) })
    observer.observe({ entryTypes: ['gc'] })
  }
  return {
    active: optimizationCaptureActive,
    calls: (from, to) => recentIpcCalls.during(from, to),
    // Pauses the observer has not been told of yet are taken now.
    gcMs: (from, to) => { if (observer) keep(observer.takeRecords()); return pauses.within(from, to) },
    memory: () => { const { heapUsed, rss } = process.memoryUsage(); return { heapMb: Math.round(heapUsed / MB), rssMb: Math.round(rss / MB) } },
    record: (data, startedAt) => {
      // Dated when the stall began, so it sits before what it held up.
      const from = wall(startedAt)
      try {
        const id = recordJournalEventId({ kind: 'app.stall', srcTs: new Date(from).toISOString(), data: { ...data } })
        // A profile the stall started names it as its cause (REQ-072 AC4).
        if (id) lagEvidence.stallRecorded(from, from + data.ms, id)
      } catch { /* The busy watch must keep running whatever the journal does. */ }
    },
    // Every stall of 250 ms or more: grouped into app.slowframe, and counted towards a profile.
    stall: (at, ms) => { try { lagEvidence.mainStall(wall(at), ms) } catch { /* as above */ } },
  }
}
