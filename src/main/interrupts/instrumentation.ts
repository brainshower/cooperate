import fs from 'fs'
import path from 'path'
import type { Interrupt, InterruptResolution } from '../../shared/types'
import { writeTextAtomicSync } from '../writeJsonAtomic'
import { AGENT_DIR } from '../../shared/brandFolders'

export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export interface InterruptLogEntry {
  t: number
  id: string
  source: Interrupt['source']
  reason: Interrupt['reason']
  tier: Interrupt['tier']
  workspaceId: string
  actorId: string
  event: 'created' | 'notified' | 'resolved' | 'updated' | 'promoted' | 'suppressed'
  resolution?: InterruptResolution
  waitedMs?: number
}
export function transitionEntry(record: Interrupt, event: InterruptLogEntry['event'], t: number): InterruptLogEntry {
  return { t, id: record.id, source: record.source, reason: record.reason, tier: record.tier, workspaceId: record.workspaceId, actorId: record.actor.id, event,
    ...(event === 'resolved' ? { resolution: record.resolution, waitedMs: t - record.createdAt } : {}) }
}
export function createInstrumentation(userData: string) {
  const filename = path.join(userData, AGENT_DIR, 'interrupts.log.jsonl')
  return {
    append(entry: InterruptLogEntry): void {
      fs.mkdirSync(path.dirname(filename), { recursive: true })
      fs.appendFileSync(filename, JSON.stringify(entry) + '\n', 'utf8')
    },
    prune(records: Interrupt[], now: number): void {
      if (!fs.existsSync(filename)) return
      const retained = new Set(records.filter(r => r.state === 'pending' || (r.resolvedAt ?? now) >= now - RETENTION_MS).map(r => r.id))
      const lines = fs.readFileSync(filename, 'utf8').split('\n').filter(Boolean)
      writeTextAtomicSync(filename, lines.filter(line => retained.has((JSON.parse(line) as InterruptLogEntry).id)).map(line => line + '\n').join(''))
    },
  }
}
export function computeFigures(entries: InterruptLogEntry[]) {
  const counts: { reason: Record<string, number>; tier: Record<string, number>; source: Record<string, number> } = { reason: {}, tier: {}, source: {} }
  for (const entry of entries.filter(e => e.event === 'created')) {
    for (const key of ['reason', 'tier', 'source'] as const) counts[key][entry[key]] = (counts[key][entry[key]] ?? 0) + 1
  }
  const resolved = entries.filter(e => e.event === 'resolved')
  const times = resolved.flatMap(e => e.waitedMs === undefined ? [] : [e.waitedMs]).sort((a, b) => a - b)
  const middle = Math.floor(times.length / 2)
  return { counts, medianTimeToDecisionMs: times.length ? (times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2) : null,
    approvalRate: resolved.length ? resolved.filter(e => e.resolution === 'accept').length / resolved.length : 0,
    cancelFraction: resolved.length ? resolved.filter(e => e.resolution === 'cancel').length / resolved.length : 0 }
}
