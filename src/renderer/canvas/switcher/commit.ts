// =============================================================================
// commit — land the switcher on an item (Phase 13 REQ-019). In this order, all
// before the camera starts so the right content is on screen on arrival:
//   1. the overlay is gone (the store closed before calling here)
//   2. the item's window becomes active (focusNode)
//   3. the item's tab is made active in the window's live dock store
//   4. setActivePanel(panelId)
//   5. the MRU front becomes the item
// then Zoom to Focused Panel runs with the camera move.
// =============================================================================

import type { StoreApi } from 'zustand'
import type { CanvasStore } from '../../stores/canvasStore'
import type { DockStore } from '../../stores/dockStore'
import type { SwitcherItem } from '../../lib/canvas/switcherItems'
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { getNodeDockLayout } from '../../lib/workspace/canvasAccess'
import { getOrCreateNodeDockStore } from '../../panels/nodeDockRegistry'
import { setActivePanel } from '../../lib/activePanel'
import { releaseTextFocus } from '../../lib/editor/editorFocus'

export interface CommitEnv {
  canvas: Pick<CanvasStore, 'focusNode' | 'touchItem' | 'zoomToSelection' | 'setNodeDockLayout'>
  dockStoreFor: (nodeId: string) => Pick<StoreApi<DockStore>, 'getState'> | undefined
  setActivePanel: (panelId: string) => void
}

export function commitEnvFor(canvasPanelId: string): CommitEnv | null {
  const canvas = peekCanvasStoreForPanel(canvasPanelId) as unknown as StoreApi<CanvasStore> | undefined
  if (!canvas) return null
  const state = canvas.getState()
  return {
    canvas: state,
    dockStoreFor: (nodeId) => getOrCreateNodeDockStore(canvasPanelId, nodeId, getNodeDockLayout(canvasPanelId, nodeId)),
    setActivePanel: (panelId) => setActivePanel(panelId),
  }
}

/** Commit to `item`: activate its window and tab, front it, then zoom. */
export function commitToItem(item: SwitcherItem, env: CommitEnv): void {
  releaseTextFocus()
  env.canvas.focusNode(item.nodeId)
  const dock = env.dockStoreFor(item.nodeId)
  if (dock) {
    dock.getState().setActiveTab(item.stackId, item.indexInStack)
    env.canvas.setNodeDockLayout(item.nodeId, dock.getState().zones.center.layout)
  }
  env.setActivePanel(item.panelId)
  env.canvas.touchItem(item.key)
  env.canvas.zoomToSelection()
}
