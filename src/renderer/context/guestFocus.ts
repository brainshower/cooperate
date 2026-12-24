// =============================================================================
// guestFocus — the [ASSUMPTION-01] fallback (Requirements §3.4, REQ-015 AC4,
// REQ-019 AC2). A browser WebContentsView or an extension <webview> guest
// consumes the pointer, so the canvas-node and dock pointer-down paths never
// run. When the guest gains focus, its panel becomes the window's active
// panel, and its canvas node is focused the way a click on the node would.
// =============================================================================

import { getActivePanelId, setActivePanel } from '../lib/activePanel'
import { getCanvasOpsById, resolvePanelLocation } from '../lib/workspace/canvasAccess'
import { focusedNodeId } from '../stores/canvas/selectionModel'

export function adoptGuestFocus(workspaceId: string, panelId: string, nodeId?: string): void {
  if (getActivePanelId() !== panelId) setActivePanel(panelId)
  if (!nodeId) return
  const location = resolvePanelLocation(workspaceId, panelId)
  if (location?.kind !== 'canvas') return
  const store = getCanvasOpsById(location.canvasPanelId)?.storeApi
  const state = store?.getState()
  if (!state || !state.nodes[nodeId] || focusedNodeId(state) === nodeId) return
  state.focusNode(nodeId)
}
