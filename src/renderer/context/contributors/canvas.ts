import { t } from '../../../shared/i18n'
// =============================================================================
// canvas contributor (REQ-017). A canvas is a rendering container and adds no
// path level — unless the canvas itself is the focus with nothing on it
// selected, when it becomes the leaf. With a focused node, the capture
// describes that node's active leaf panel instead: the contribution redirects
// and the pipeline re-resolves through the registry (no panel-type switch).
// =============================================================================

import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { getCanvasOpsById } from '../../lib/workspace/canvasAccess'
import { getNodeActivePanelId } from '../../panels/nodeDockRegistry'
import { focusedNodeId } from '../../stores/canvas/selectionModel'
import { defineContributor } from './contributor'

export function contributeCanvas(panelId: string, title: string, focusedLeafPanelId: string | null): ContextContribution {
  if (focusedLeafPanelId) return { levels: [], redirectTo: focusedLeafPanelId }
  const leaf: ContextLevel = { kind: 'canvas', id: panelId, label: title || t('context:canvasCapture.canvasLabel'), detail: { truncated: false } }
  return { levels: [leaf] }
}

/** The active leaf panel of the canvas's focused node, or null. */
export function focusedLeafPanel(canvasPanelId: string): string | null {
  const state = getCanvasOpsById(canvasPanelId)?.storeApi.getState()
  if (!state) return null
  const nodeId = focusedNodeId(state)
  if (!nodeId || !state.nodes[nodeId]) return null
  return getNodeActivePanelId(canvasPanelId, nodeId)
}

export const canvasContributor = defineContributor({
  kind: 'canvas',
  fallbackId: (panel) => panel.id,
  identity: (panel) => ({ kind: 'canvas', id: panel.id, label: panel.title || t('context:canvasCapture.canvasLabel') }),
  deepen: (panel) => contributeCanvas(panel.id, panel.title, focusedLeafPanel(panel.id)),
})
