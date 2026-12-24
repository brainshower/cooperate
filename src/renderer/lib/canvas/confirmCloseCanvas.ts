import { t } from '../../../shared/i18n'
// =============================================================================
// confirmCloseCanvas — prompts the user before closing a canvas panel.
//
// If the workspace has another canvas and the closing canvas holds panels, the
// user is offered to move those panels to another canvas or delete them. If
// this is the only (or an empty) canvas, a simple close/cancel prompt runs.
//
// Returns true when the caller should proceed to closePanel() the canvas.
// When 'move' or 'delete' is chosen, this helper performs the panel fan-out
// itself before returning true.
// =============================================================================

import { useAppStore } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel } from '../../stores/canvasStore'
import { getNodeDockLayout } from '../workspace/canvasAccess'
import { collectPanelIds } from '../../../shared/collectPanelIds'
import { confirmCloseUnsentArtifacts } from '../../artifacts/unsentChanges'
import { confirmCloseUnsavedElsewhere } from '../confirmCloseDirty'
import { allowAttachedChatClose } from '../../../agent/renderer/attachedChatLifetime'

export async function confirmCloseCanvas(
  workspaceId: string,
  canvasPanelId: string,
  validateClose?: (panelIds: string[]) => Promise<boolean>,
): Promise<boolean> {
  const appState = useAppStore.getState()
  const ws = appState.workspaces.find((w) => w.id === workspaceId)
  if (!ws) return true

  const canvasPanelIds = Object.values(ws.panels)
    .filter((p) => p.type === 'canvas')
    .map((p) => p.id)
  const isLast = canvasPanelIds.length <= 1

  // Enumerate every panel that currently lives on the closing canvas by walking
  // each canvas node's dockLayout.
  const sourceStore = getOrCreateCanvasStoreForPanel(canvasPanelId)
  const sourceNodes = Object.values(sourceStore.getState().nodes)
  const contained: Array<{
    panelId: string
    nodeId: string
    origin: { x: number; y: number }
  }> = []
  for (const node of sourceNodes) {
    // Read the live mini-dock layout when the node is mounted (the resolver
    // falls back to the persisted node.dockLayout projection otherwise).
    for (const pid of collectPanelIds(getNodeDockLayout(canvasPanelId, node.id))) {
      if (ws.panels[pid]) contained.push({ panelId: pid, nodeId: node.id, origin: node.origin })
    }
  }

  const affected = [canvasPanelId, ...contained.map(panel => panel.panelId)]
  const closeTargets = [{ workspaceId, panelIds: affected }]
  if (!window.electronAPI?.confirmCloseCanvas) {
    if (validateClose && !(await validateClose(affected))) return false
    return allowAttachedChatClose(closeTargets)
  }

  const choice = await window.electronAPI.confirmCloseCanvas({
    panelCount: contained.length,
    isLast,
  })

  if (choice === 'cancel') return false
  if (validateClose && !(await validateClose(affected))) return false
  // Closing the canvas closes the artifact viewers on it: unsent changes are asked
  // about first, as for any other close (REQ-030.1). Moving them keeps the changes.
  if ((choice === 'close' || choice === 'delete') && !(await confirmCloseUnsentArtifacts(contained.map(({ panelId }) => ws.panels[panelId])))) return false
  // Another screen's unsaved edits in an editor on it (REQ-017, GAP-039).
  if ((choice === 'close' || choice === 'delete') && !(await confirmCloseUnsavedElsewhere(workspaceId, contained.map(({ panelId }) => ws.panels[panelId])))) return false

  if ((choice === 'close' || choice === 'delete') && !(await allowAttachedChatClose(closeTargets))) return false

  if (choice === 'close') {
    // Last or empty canvas. Close any panels it contains too — they live ON
    // this canvas, so letting them outlive it leaves orphans that render as
    // ghost rows in the sidebar and aren't shown on any canvas. (Empty canvas
    // → `contained` is empty → no-op.)
    for (const { panelId } of contained) {
      try { appState.closePanel(workspaceId, panelId) } catch { /* continue */ }
    }
    return true
  }

  if (choice === 'delete') {
    // Close every panel living on this canvas. The canvas panel itself will be
    // closed by the caller via closePanel().
    for (const { panelId } of contained) {
      try { appState.closePanel(workspaceId, panelId) } catch { /* continue */ }
    }
    return true
  }

  if (choice === 'move') {
    // Find another canvas to move panels into.
    const targetCanvasId = canvasPanelIds.find((id) => id !== canvasPanelId)
    if (!targetCanvasId) return true // defensive — shouldn't happen when !isLast
    const targetStore = getOrCreateCanvasStoreForPanel(targetCanvasId)
    const addedTargetNodeIds: string[] = []

    try {
      for (const { panelId, origin } of contained) {
        const panel = ws.panels[panelId]
        if (!panel) continue
        // Re-home each panel as its own fresh node on the target canvas. This
        // preserves spatial position but flattens any nested dock layouts into
        // individual nodes — a deliberate simplification over deep layout copy.
        const nodeId = targetStore.getState().addNode(panelId, panel.type, origin)
        if (!nodeId) throw new Error(t('canvas:confirmCloseCanvas.panelMoveFailed', { panel: String(panelId) }))
        addedTargetNodeIds.push(nodeId)
      }
    } catch {
      for (const nodeId of addedTargetNodeIds) {
        targetStore.getState().finalizeRemoveNode(nodeId)
      }
      return false
    }

    // Closing a canvas tears down every panel it still owns. Drop the source
    // nodes immediately so the caller's closePanel(canvasPanelId) cannot also
    // tear down the children that now belong to the target canvas.
    for (const nodeId of new Set(contained.map(({ nodeId }) => nodeId))) {
      sourceStore.getState().finalizeRemoveNode(nodeId)
    }
    return true
  }

  return false
}
