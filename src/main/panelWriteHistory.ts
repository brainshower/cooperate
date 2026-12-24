import { actorStore } from './actorStore'
import { HUMAN_PROCESS_SESSION_KEY } from '../shared/actorIds'
import type { PanelWriteHistoryRecord } from '../shared/types'
import log from './logger'
export type { PanelWriteHistoryRecord } from '../shared/types'

const histories = new Map<string, PanelWriteHistoryRecord[]>()
const listeners = new Set<(workspaceId: string, record: PanelWriteHistoryRecord) => void>()
export function subscribePanelHistory(listener: (workspaceId: string, record: PanelWriteHistoryRecord) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function key(workspaceId: string, panelId: string): string {
  return `${workspaceId}\0${panelId}`
}

export function recordPanelWrite(
  workspaceId: string,
  panelId: string,
  actorId: string,
  action: string,
  ownership?: Pick<PanelWriteHistoryRecord, 'previousOwner' | 'nextOwner'>,
): PanelWriteHistoryRecord {
  const historyKey = key(workspaceId, panelId)
  const record: PanelWriteHistoryRecord = {
    ...(ownership ? { kind: 'ownership-change' as const, ...ownership } : {}),
    actorId,
    delegatedFrom: null,
    action,
    targetId: panelId,
    targetKind: 'panel',
    timestamp: new Date().toISOString(),
  }
  histories.set(historyKey, [...(histories.get(historyKey) ?? []), record])
  // An observer failure cannot change the result of a successful ownership/write operation.
  for (const listener of listeners) {
    try { listener(workspaceId, record) } catch (error) { log.warn('[panel history] observer failed', error) }
  }
  return record
}

export function recordHumanPanelWrite(
  workspaceId: string,
  panelId: string,
  action: string,
): PanelWriteHistoryRecord | null {
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  if (!human || human.kind !== 'human') return null
  return recordPanelWrite(workspaceId, panelId, human.id, action)
}

export function panelWriteHistory(workspaceId: string, panelId: string): PanelWriteHistoryRecord[] {
  return [...(histories.get(key(workspaceId, panelId)) ?? [])]
}

export function actorPanelWriteHistory(
  workspaceId: string,
  actorId: string,
): PanelWriteHistoryRecord[] {
  const prefix = `${workspaceId}\0`
  return [...histories.entries()]
    .filter(([historyKey]) => historyKey.startsWith(prefix))
    .flatMap(([, records]) => records)
    .filter((record) => record.actorId === actorId)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
}

export function clearPanelWriteHistory(workspaceId: string, panelId: string): void {
  histories.delete(key(workspaceId, panelId))
}

export function clearWorkspacePanelWriteHistory(workspaceId: string): void {
  const prefix = `${workspaceId}\0`
  for (const historyKey of histories.keys()) {
    if (historyKey.startsWith(prefix)) histories.delete(historyKey)
  }
}
