import type { ChangeVerb, HandoffBatch, HandoffState } from '../../shared/handoff'
import { appendHistory } from './history'
import { afterCursor, cursorPosition, EMPTY_CURSOR, pageSize, readJournal } from './cursor'
import { badArgs } from './errors'
export interface HandoffEvent { ts: string; actor: string; action: string; [key: string]: unknown }
type Row = { cursor: string; event: HandoffEvent }
export function changeVerb(event: HandoffEvent): ChangeVerb | undefined {
  if (['comment-added', 'comment-removed'].includes(event.action)) return 'commented'
  if (event.action === 'blocked-set' || event.action === 'blocked-cleared') return 'edited'
  if (!/^(node|card)-/.test(event.action)) return undefined
  if (event.action.endsWith('-created')) return 'added'
  if (/-(moved|reordered)$/.test(event.action)) return 'moved'
  if (/-(archived|deleted)$/.test(event.action)) return 'archived'
  if (/-(linked|unlinked)$/.test(event.action)) return 'linked'
  return 'edited'
}
export function touchedIds(event: HandoffEvent): string[] {
  return [...new Set([event.node, event.card, event.a, event.b, event.blocks, event.waits_for, event.target, event.other].filter((id): id is string => typeof id === 'string'))]
}
/** A later release must not replace an earlier unacknowledged actor marker. */
export function actorMarker(rows: Row[], actor: string): string | undefined {
  let marker: string | undefined
  for (const { event } of rows) {
    if (event.action === 'seen' && event.actor === actor && typeof event.marker === 'string') {
      if (marker === undefined || afterCursor(event.marker, marker)) marker = event.marker
    }
    if (event.action === 'handoff-released' && event.to === actor && typeof event.marker === 'string' && marker === undefined) marker = event.marker
  }
  return marker
}
export async function actorChanges(folder: string, actor: string, options: { since?: string; limit?: number; skipDismissed?: boolean } = {}) {
  const limit = pageSize(options.limit)
  const rows = await readJournal<HandoffEvent>(folder)
  const since = options.since ?? actorMarker(rows, actor)
  if (since !== undefined) cursorPosition(since)
  const end = rows.at(-1)?.cursor ?? EMPTY_CURSOR
  const dismissed = options.skipDismissed ? rows.flatMap(({ event }) =>
    event.action === 'handoff-dismissed' && typeof event.after === 'string' && typeof event.through === 'string'
      ? [{ actor: event.actor, after: event.after, through: event.through }] : []
  ) : []
  const later = since === undefined ? [] : rows.filter(row => afterCursor(row.cursor, since) && changeVerb(row.event)
    && !dismissed.some(range => row.event.actor === range.actor && afterCursor(row.cursor, range.after) && !afterCursor(row.cursor, range.through)))
  const page = later.slice(0, limit)
  return { events: page.map(row => row.event), cursor: later.length > page.length ? page.at(-1)!.cursor : end, pending: later.length - page.length }
}
export function batchFromRows(rows: Row[], actor: string, records: Array<{ id: string; title: string; parent?: string | null }>): HandoffBatch | undefined {
  const changes = rows.filter(row => changeVerb(row.event))
  if (!changes.length) return undefined
  const titles = new Map(records.map(record => [record.id, record.title]))
  const sectionMarks: Record<string, string[]> = {}
  for (const { event } of changes) {
    if (!/^node-(created|moved|reordered|archived|restored|deleted)$/.test(event.action)) continue
    const parents = event.action === 'node-moved' ? [event.from, event.to] : [event.parent ?? records.find(record => record.id === event.node)?.parent]
    for (const parent of parents) if (typeof parent === 'string') sectionMarks[parent] = ['children']
  }
  const items = changes.flatMap(row => touchedIds(row.event).map(id => {
    const verb = changeVerb(row.event)!
    const fields = Array.isArray(row.event.fields) ? row.event.fields : []
    const sections = /^(blocked-|card-assigned|card-restored)/.test(row.event.action) ? ['state'] : verb === 'commented' ? ['comments'] : verb === 'linked' ? ['related'] : verb === 'edited' ? [
      ...(fields.includes('body') || fields.includes('description') ? ['body'] : []), ...(fields.includes('title') ? ['identity'] : []),
    ] : verb === 'added' ? ['body', 'identity'] : ['state']
    return { id, title: titles.get(id) ?? id, verb, sections }
  }))
  const cursor = changes.at(-1)!.cursor
  return { id: cursor, cursor, actor, count: changes.length, items, ...(Object.keys(sectionMarks).length ? { sectionMarks } : {}) }
}
export function outgoingThrough(rows: Row[], actor: string, includeDismissals: boolean): string {
  const settled = [...rows].reverse().find(({ event }) => event.actor === actor
    && ((event.action === 'handoff-released' && event.delivery !== 'pending')
      || (includeDismissals && event.action === 'handoff-dismissed')))
  return typeof settled?.event.through === 'string' ? settled.event.through : settled?.cursor ?? EMPTY_CURSOR
}
export async function handoffState(folder: string, owner: string, human: string, records: Array<{ id: string; title: string }>): Promise<HandoffState> {
  const rows = await readJournal<HandoffEvent>(folder)
  const through = outgoingThrough(rows, human, true)
  const seen = actorMarker(rows, human) ?? EMPTY_CURSOR
  const outgoing = batchFromRows(rows.filter(row => row.event.actor === human && afterCursor(row.cursor, through)), owner, records)
  const arrivals = rows.filter(row => row.event.actor !== human && row.event.actor !== 'system:cate' && afterCursor(row.cursor, seen))
  const incoming = batchFromRows(arrivals, arrivals.filter(row => changeVerb(row.event)).at(-1)?.event.actor ?? owner, records)
  return { ...(outgoing ? { outgoing } : {}), ...(incoming ? { incoming } : {}) }
}
export async function recordSeen(folder: string, actor: string, cursor: string, append?: (event: Omit<HandoffEvent, 'ts'> & { actor: string; action: 'seen' }) => Promise<unknown>): Promise<void> {
  cursorPosition(cursor)
  const rows = await readJournal<HandoffEvent>(folder)
  if (cursor !== EMPTY_CURSOR && !rows.some(row => row.cursor === cursor)) badArgs('Unknown history cursor')
  const marker = actorMarker(rows, actor)
  if (marker !== undefined && !afterCursor(cursor, marker)) return
  const event = { actor, action: 'seen' as const, marker: cursor, by: actor }
  if (append) await append(event)
  else await appendHistory(folder, event)
}
