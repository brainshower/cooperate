import { BRAND } from '../../shared/brand'
import type { Actor, Interrupt, PanelWriteHistoryRecord, WindowPanelInfo } from '../../shared/types'
import type { JournalInput } from './envelope'

export function interruptJournalEvent(record: Interrupt): JournalInput | undefined {
  const { actor, workspaceId, askerPanelId, resolvedAt, createdAt, payload, resolution, answeredBy, cancelledBy } = record
  if (!resolvedAt || actor.kind !== 'agent') return
  const context = { ws: workspaceId, panel: askerPanelId, actor: actor.id, srcTs: new Date(resolvedAt).toISOString() }
  if ('toolApproval' in payload && answeredBy && (resolution === 'accept' || resolution === 'decline'
    || (payload.toolApproval.variant === 'journal' && resolution === 'cancel'))) {
    return {
      ...context, kind: 'user.approval',
      data: { tool: payload.toolApproval.variant === 'journal' ? BRAND.pinned.cliCommand + ' dev journal' : payload.toolApproval.toolId, decision: resolution === 'accept' ? 'allowed' : 'refused' }
    }
  }
  if (!('questions' in payload || 'toolQuestion' in payload)) return
  const data = { waitedMs: Math.max(0, resolvedAt - createdAt) }
  if (resolution === 'cancel' && cancelledBy === 'human') return { ...context, kind: 'user.ask.dismiss', data }
  if (!answeredBy) return
  if (resolution === 'accept') return { ...context, kind: 'user.ask.answer', data }
  if (resolution === 'decline') return { ...context, kind: 'user.ask.decline', data }
}

export function panelOwnershipEvent(
  panel: Pick<WindowPanelInfo, 'type' | 'workspaceId' | 'panelId'>,
  record: PanelWriteHistoryRecord,
  parent?: string,
  server?: string,
): JournalInput | undefined {
  if (record.kind !== 'ownership-change' || !record.previousOwner) return
  const context = {
    ws: panel.workspaceId, panel: panel.panelId, srcTs: record.timestamp, ...(parent && { parent }),
  }
  const data = { type: panel.type, ...(server && { server }) }
  if (record.action === 'take-over' && record.nextOwner) {
    return {
      ...context, actor: record.actorId, kind: 'panel.takeover',
      data: { ...data, from: record.previousOwner, by: record.nextOwner }
    }
  }
  if (record.action === 'returned' || record.action === 'transferred' || record.action === 'force-released') {
    return {
      ...context, actor: record.previousOwner, kind: 'panel.release',
      data: { ...data, to: record.nextOwner ?? 'unclaimed' }
    }
  }
}


export function personEditEvent(ws: string, item: 'card' | 'file', editor: Pick<Actor, 'kind'>, holder: Pick<Actor, 'id' | 'kind'> | undefined): JournalInput | undefined {
  if (editor.kind !== 'human' || holder?.kind !== 'agent') return
  return { kind: 'user.edit', ws, actor: holder.id, data: { item } }
}
