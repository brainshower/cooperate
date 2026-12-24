import type { Actor, PanelWriteHistoryRecord } from './types'
import type { BoardHistoryEvent } from './boards'
import type { MapHistoryEvent } from './maps'
import { t } from './i18n'
export type OwnerEvent = BoardHistoryEvent | MapHistoryEvent
export interface OwnerHistoryRow { actor: string; timestamp: string; label: string }

export function ownerHistory(events: readonly (OwnerEvent | PanelWriteHistoryRecord)[], actors: readonly Actor[]): OwnerHistoryRow[] {
  const name = (id: unknown) => actors.find(actor => actor.id === id)?.displayName ?? String(id ?? '')
  return events.filter(event => {
    if ('targetKind' in event && ['claimed', 'released'].includes(event.action)) return false
    if (!('delivery' in event) || event.delivery !== 'pending') return true
    // Ownership commits before delivery. Keep that fact if waking the recipient fails.
    return event.previousOwner !== undefined && !events.some(other => 'delivery' in other && other.delivery === 'sent' && other.actor === event.actor && other.to === event.to && other.through === event.through && other.marker === event.marker)
  }).map(event => {
    const panel = 'targetKind' in event
    const actor = panel ? String(event.actorId) : String(event.actor)
    const timestamp = panel ? String(event.timestamp) : String(event.ts)
    // Other actions show their stored name, as before.
    let label = t('context:owner.history.action', { name: name(actor), action: event.action.replaceAll('-', ' ') })
    const from = panel ? event.previousOwner : event.from
    const to = panel ? event.nextOwner : event.to
    if (event.action === 'take-over') label = t('context:owner.history.tookOver', { name: name(actor), from: name(from) })
    else if (event.action === 'returned') label = t('context:owner.history.returned', { to: name(to) })
    else if (event.action === 'transferred' || (!panel && event.via === 'worker-finished')) label = t('context:owner.history.moved', { to: name(to), from: name(from) })
    else if (event.action === 'handoff-released' && to && 'previousOwner' in event && event.previousOwner !== undefined) label = t('context:owner.history.newOwner', { to: name(to) })
    else if (event.action === 'released' || event.action === 'force-released') label = t('context:owner.history.newOwner', { to: actors.find(a => a.kind === 'human')?.displayName ?? t('context:owner.history.userFallback') })
    return { actor, timestamp, label }
  }).sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 20)
}
