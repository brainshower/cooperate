import type { HandoffBatch } from '../../shared/handoff'
import { useEffect } from 'react'
import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { useBoardStore, subscribeToBoardState } from '../kanban/boardStore'
import { useMapStore, subscribeToMapState } from '../map/mapStore'
import { panelNeedsInput, useInterruptStore } from '../interrupts/interruptStore'
import { revealPanel } from '../lib/workspace/panelReveal'
import { useT } from '../i18n'

const subscriptions = new Map<string, { count: number; stop: () => void }>()
function observe(workspaceId: string, kind: 'board' | 'map'): () => void {
  const key = `${workspaceId}:${kind}`
  let entry = subscriptions.get(key)
  if (!entry) {
    entry = { count: 0, stop: kind === 'board' ? subscribeToBoardState(workspaceId) : subscribeToMapState(workspaceId) }
    subscriptions.set(key, entry)
  }
  entry.count++
  return () => { if (--entry.count === 0) { entry.stop(); subscriptions.delete(key) } }
}

/** Resource state, rather than interrupt arrivals, includes edits received while focused. */
export function UpdatedIndicator({ workspaceId, panelId, resourceId, kind, incoming: headerIncoming, hidden = false }: {
  workspaceId?: string; panelId: string; resourceId?: string; kind?: 'board' | 'map'; incoming?: HandoffBatch; hidden?: boolean
}) {
  const t = useT()
  const workspaces = useAppStore(state => state.workspaces)
  const reports = useWindowPanelStore(state => state.panels)
  const workspace = workspaces.find(ws => (!workspaceId || ws.id === workspaceId) && ws.panels[panelId])
  const panel = workspace?.panels[panelId] ?? reports.find(panel => (!workspaceId || panel.workspaceId === workspaceId) && panel.panelId === panelId)
  const wsId = workspaceId ?? workspace?.id ?? reports.find(panel => (!workspaceId || panel.workspaceId === workspaceId) && panel.panelId === panelId)?.workspaceId
  const type = kind ?? (panel?.boardId ? 'board' : panel?.mapId ? 'map' : undefined)
  const id = resourceId ?? panel?.boardId ?? panel?.mapId
  const board = useBoardStore(state => wsId ? state.workspaces[wsId]?.boards.find(snapshot => snapshot.board.id === id) : undefined)
  const map = useMapStore(state => wsId && id ? state.workspaces[wsId]?.maps[id] : undefined)
  const pending = useInterruptStore(state => state.pending)
  useEffect(() => { if (wsId && type && id && resourceId === undefined) return observe(wsId, type) }, [wsId, type, id, resourceId])
  const incoming = headerIncoming ?? (type === 'board' ? board : map)?.handoff?.incoming
  if (hidden || !wsId || !type || !incoming?.count || panelNeedsInput(pending, wsId, panelId)) return null
  const item = incoming.items[0]?.id ?? Object.keys(incoming.sectionMarks ?? {})[0]
  return <button type="button" data-panel-updated data-title-mark aria-label={t('panels:updated.label')}
    className="inline-flex shrink-0 items-center rounded px-1.5 text-[10px]"
    style={{ color: type === 'board' ? 'var(--panel-kanban)' : 'var(--panel-map)' }}
    onMouseDown={event => event.stopPropagation()}
    onClick={event => { event.stopPropagation(); void revealPanel(wsId, panelId, { target: type === 'board' ? { cardId: item } : { nodeId: item } }) }}>
    {t('panels:updated.label')}
  </button>
}
