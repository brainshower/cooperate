import path from 'node:path'
import type { CaptureStatisticsData } from '../../shared/optimizationCapture'
import { readOptional } from './journalFiles'
import type { JournalRunIndex } from './journalIndex'
import { localJournalDay, systemJournalClock } from './timeline'

const DAY_MS = 86_400_000
const MAX_CHART_DAYS = 3660

async function loadRows<T>(root: string, name: string): Promise<T[]> {
  const input = await readOptional(path.join(root, 'index', name + '.jsonl'))
  return input?.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as T) ?? []
}

export async function readCaptureStatistics(root: string, now: number, offset = systemJournalClock.offset(now)): Promise<CaptureStatisticsData> {
  const [runs, sessions, size] = await Promise.all([
    loadRows<JournalRunIndex>(root, 'runs'),
    loadRows<{ ws?: string }>(root, 'sessions'),
    loadRows<{ day: string; bytes: number }>(root, 'days')
  ])
  const byDay = new Map(size.map(({ day, bytes }) => [day, { day, bytes, events: 0 }]))
  const result: CaptureStatisticsData = {
    at: new Date(now).toISOString(), days: [], bytes: 0, events: 0, sessions: sessions.length,
    workspaces: new Set(sessions.flatMap(session => session.ws ? [session.ws] : [])).size,
    flags: 0, lastFlagTs: null, toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0, appCrashes: 0, panelCrashes: 0
  }
  for (const run of runs) {
    // A start/end pair with no other events is the empty state in Settings.
    if (run.events === run.byLevel.info && run.events <= (run.end && run.end !== 'crashed' ? 2 : 1)) continue
    const day = byDay.get(run.day) ?? { day: run.day, bytes: run.bytes, events: 0 }
    day.events += run.events
    byDay.set(run.day, day)
    for (const field of ['events', 'flags', 'toolCalls', 'toolErrors', 'bashCalls', 'bashFailed'] as const) result[field] += run[field]
    result.appCrashes += run.crashesWithoutPanel + run.runCrashed
    result.panelCrashes += run.crashesWithPanel
    if (run.lastFlagTs && (!result.lastFlagTs || run.lastFlagTs > result.lastFlagTs)) result.lastFlagTs = run.lastFlagTs
  }
  if (result.events) {
    const recorded = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
    const first = Date.parse(recorded[0].day)
    const last = Math.max(Date.parse(localJournalDay(now, offset)), Date.parse(recorded.at(-1)!.day))
    const count = Math.min(MAX_CHART_DAYS, (last - first) / DAY_MS + 1)
    result.days = Array.from({ length: count }, (_, index) => {
      const day = new Date(last - (count - index - 1) * DAY_MS).toISOString().slice(0, 10)
      return byDay.get(day) ?? { day, bytes: 0, events: 0 }
    })
    result.bytes = recorded.reduce((sum, day) => sum + day.bytes, 0)
  }
  return result
}
