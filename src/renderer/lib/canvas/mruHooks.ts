// =============================================================================
// mruHooks — what moves a switcher item to the front of its canvas's MRU, and
// what drops it (Phase 13 REQ-016, Requirements §7.2).
//
// Activation fronts that panel in its canvas's MRU. Closing or transferring a
// panel drops its key from every canvas of the source workspace.

import type { PanelState } from '../../../shared/types'
import type { CanvasStore } from '../../stores/canvasStore'
import type { StoreApi } from 'zustand'
import { useAppStore } from '../../stores/appStore'

type Workspace = ReturnType<typeof useAppStore.getState>['workspaces'][number]
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { useActivePanelStore } from '../activePanel'
import { getWorkspaceCanvasPanelIds, resolvePanelLocation } from '../workspace/canvasAccess'
import { panelItemKey } from './switcherItems'

function workspaceOf(panelId: string): Workspace | undefined {
  return useAppStore.getState().workspaces.find((ws) => ws.panels[panelId] !== undefined)
}

function canvasStoreForPanel(workspaceId: string, panelId: string): StoreApi<CanvasStore> | null {
  const location = resolvePanelLocation(workspaceId, panelId)
  if (location?.kind !== 'canvas') return null
  return (peekCanvasStoreForPanel(location.canvasPanelId) as unknown as StoreApi<CanvasStore> | undefined) ?? null
}

/** The panel whose item an activation fronts: an outline → its source editor;
 *  a canvas panel or a readout → none. */
function activationTarget(ws: Workspace, panel: PanelState): PanelState | null {
  if (panel.type === 'canvas' || panel.type === 'contextReadout') return null
  if (panel.type === 'outline') {
    const source = panel.sourceEditorPanelId ? ws.panels[panel.sourceEditorPanelId] : undefined
    return source ?? null
  }
  return panel
}

/** Front the item of the panel that just became active. Exported for the
 *  switcher commit, which activates and fronts in one step. */
export function touchMruForPanel(panelId: string): void {
  const ws = workspaceOf(panelId)
  if (!ws) return
  const target = activationTarget(ws, ws.panels[panelId])
  if (!target) return
  canvasStoreForPanel(ws.id, target.id)?.getState().touchItem(panelItemKey(target.id))
}

function removeKeysEverywhere(workspaceId: string, keys: string[]): void {
  if (keys.length === 0) return
  for (const canvasPanelId of getWorkspaceCanvasPanelIds(workspaceId)) {
    ;(peekCanvasStoreForPanel(canvasPanelId) as unknown as StoreApi<CanvasStore> | undefined)?.getState().removeItems(keys)
  }
}

function diffWorkspacePanels(previous: Workspace, next: Workspace): void {
  if (previous.panels === next.panels) return
  const removed = Object.keys(previous.panels).filter(panelId => !next.panels[panelId])
  removeKeysEverywhere(next.id, removed.map(panelItemKey))
}

let installed: (() => void) | null = null

/** Install the MRU hooks once per renderer. Returns the uninstaller (tests). */
export function installMruHooks(): () => void {
  if (installed) return installed
  const unsubscribeActive = useActivePanelStore.subscribe((state, previous) => {
    if (!state.activePanelId || state.activePanelId === previous.activePanelId) return
    touchMruForPanel(state.activePanelId)
  })
  const unsubscribeApp = useAppStore.subscribe((state, previous) => {
    if (state.workspaces === previous.workspaces) return
    for (const next of state.workspaces) {
      const before = previous.workspaces.find((ws) => ws.id === next.id)
      if (before && before !== next) diffWorkspacePanels(before, next)
    }
  })
  installed = () => {
    unsubscribeActive()
    unsubscribeApp()
    installed = null
  }
  return installed
}

export { panelItemKey as mruPanelKey }
