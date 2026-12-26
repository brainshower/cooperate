import { ALL_ZONES, type DockStateSnapshot, type WorkspaceState } from '../../../shared/types'
import { keepFrontTabs } from '../../../shared/layoutIntents'
import { useAppStore } from '../../stores/appStore'
import { createDockStore } from '../../stores/dockStore'
import { findStackContainingPanelAcrossZones, removePanelFromTree } from '../../stores/dockTreeUtils'
import { getActivePanelId, setActivePanel } from '../activePanel'
import { centerFrontTab, getWorkspaceDockSnapshot, resolvePanelLocation } from './canvasAccess'
import { getOrCreateWorkspaceDockStore } from './dockRegistry'

function visibleDock(full: DockStateSnapshot, closed: string[]): DockStateSnapshot {
  if (!closed.length) return full
  const zones = { ...full.zones }
  for (const key of ALL_ZONES) {
    const zone = zones[key]
    let layout = zone.layout
    for (const id of closed) if (layout) layout = removePanelFromTree(layout, id)
    zones[key] = { ...zone, layout: keepFrontTabs(layout, zone.layout), visible: key === 'center' || (!!layout && zone.visible) }
  }
  return { zones }
}

// The live dock drives tab navigation. Saves and shared layout diffs need the
// complete dock, including tabs hidden only on this computer.
export function completeDock(ws: WorkspaceState): DockStateSnapshot | undefined {
  const live = getWorkspaceDockSnapshot(ws.id)
  const full = ws.closedCanvasDock
  const closed = ws.closedCanvasIds?.filter(id => ws.panels[id]?.type === 'canvas')
  if (!live || !full || !closed?.length) return live
  const previous = visibleDock(full, closed)
  const zones = { ...live.zones }
  for (const key of ALL_ZONES) {
    const current = live.zones[key]
    const prior = previous.zones[key]
    const original = full.zones[key]
    // Preserve split branches which disappeared with their last visible tab.
    if (JSON.stringify(keepFrontTabs(prior.layout, current.layout)) === JSON.stringify(current.layout)) {
      zones[key] = { ...current, visible: prior.layout ? current.visible : original.visible,
        layout: keepFrontTabs(original.layout, current.layout) }
    }
  }
  // A stack may have been replaced while the tab was hidden.
  const missing = closed.filter(id => !findStackContainingPanelAcrossZones(zones, id))
  if (!missing.length) return { zones }
  const dock = createDockStore({ zones })
  for (const id of missing) dock.getState().dockPanel(id, 'center', undefined, false)
  return dock.getState().getSnapshot()
}

export function applyCanvasTabs(workspaceId: string, full: DockStateSnapshot, ids: string[]) {
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  if (!ws) return
  const closed = ids.filter(id => ws.panels[id]?.type === 'canvas' && findStackContainingPanelAcrossZones(full.zones, id))
  const dock = getOrCreateWorkspaceDockStore(workspaceId)
  if (closed.length || ws.closedCanvasIds?.length) useAppStore.setState(state => ({
    workspaces: state.workspaces.map(w => w.id === workspaceId
      ? { ...w, closedCanvasIds: closed, closedCanvasDock: closed.length ? full : undefined } : w),
  }))
  dock.getState().restoreSnapshot(visibleDock(full, closed))
}

export function hideCanvasTab(ws: WorkspaceState, id: string): boolean {
  if (ws.closedCanvasIds?.includes(id)) return true
  const full = completeDock(ws)
  if (!full || resolvePanelLocation(ws.id, id)?.kind !== 'dock') return false
  const active = getActivePanelId()
  const location = active && resolvePanelLocation(ws.id, active)
  applyCanvasTabs(ws.id, full, [...(ws.closedCanvasIds ?? []), id])
  if (active === id || (location && location.kind === 'canvas' && location.canvasPanelId === id)) {
    setActivePanel(centerFrontTab(ws.id))
  }
  return true
}

export function reopenCanvasTab(workspaceId: string, id: string) {
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  if (!ws?.closedCanvasIds?.includes(id)) return
  const full = completeDock(ws)
  if (full) applyCanvasTabs(workspaceId, full, ws.closedCanvasIds.filter(other => other !== id))
}
