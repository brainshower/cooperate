import { isBrowserPanelSize } from '../../../shared/panels'
import type { PanelPlacement } from '../../stores/appStore/types'
import { getWorkspaceCanvasPanelId, resolvePanelLocation } from '../workspace/canvasAccess'
import { getWorkspaceDockStore } from '../workspace/dockRegistry'
import { revealDockTab } from '../workspace/panelReveal'
import { findTabStack } from '../../stores/dockTreeUtils'
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { frameCanvasNodeIfOutsideView } from '../workspace/frameCanvasNode'
import { useAppStore } from '../../stores/appStore'

async function showBrowserOnCanvas(workspaceId: string, canvasPanelId: string, nodeId: string, originPanelId?: string): Promise<void> {
  if (useAppStore.getState().selectedWorkspaceId !== workspaceId) return
  const location = resolvePanelLocation(workspaceId, canvasPanelId)
  if (location?.kind === 'dock') {
    const zone = getWorkspaceDockStore(workspaceId)?.getState().zones[location.zone]
    const stack = findTabStack(zone?.layout ?? null, location.stackId)
    if (zone && (!zone.visible || stack?.panelIds[stack.activeIndex] !== canvasPanelId)) {
      revealDockTab(workspaceId, canvasPanelId, location.zone, location.stackId)
    }
  }
  // A newly selected canvas needs a layout pass before its viewport can be framed.
  for (let attempt = 0; attempt < 20; attempt++) {
    if (useAppStore.getState().selectedWorkspaceId !== workspaceId) return
    const canvas = peekCanvasStoreForPanel(canvasPanelId)?.getState()
    if (!canvas?.nodes[nodeId]) return
    if (canvas.containerSize.width > 0 && canvas.containerSize.height > 0) {
      frameCanvasNodeIfOutsideView(canvas, nodeId, originPanelId)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

export function browserCreationPlacement(workspaceId: string, placement: PanelPlacement | undefined, size: unknown):
  { placement: PanelPlacement | undefined } | { error: string } {
  if (size !== undefined && !isBrowserPanelSize(size)) return { error: 'invalid-browser-panel-size' }
  if (placement?.target !== 'canvas' && size === undefined) return { placement }
  const destination: Extract<PanelPlacement, { target: 'canvas' }> = placement?.target === 'canvas' ? placement : { target: 'canvas', focus: false }
  const canvasPanelId = destination.canvasPanelId ?? getWorkspaceCanvasPanelId(workspaceId)
  if (!canvasPanelId) return size === undefined ? { placement } : { error: 'browser-size-requires-canvas' }

  return {
    placement: {
      ...destination, canvasPanelId,
      ...(isBrowserPanelSize(size) ? { size } : {}),
      onPlaced: (panelId, nodeId) => {
        destination.onPlaced?.(panelId, nodeId)
        if (destination.focus !== false) void showBrowserOnCanvas(workspaceId, canvasPanelId, nodeId, destination.placementGroupId)
      },
    },
  }
}
