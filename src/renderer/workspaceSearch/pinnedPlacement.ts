import type { PanelPlacement } from '../stores/appStore'
import { getActiveCanvasPanelId, getCanvasOpsById, getWorkspaceCanvasPanelId, useAppStore } from '../stores/appStore'
import { PANEL_DEFINITIONS } from '../../shared/panels'
import { PLACEMENT_GAP, recommendPlacementFromSource } from '../canvas/placement'
import { getWorkspaceCanvasPanelIds } from '../lib/workspace/canvasAccess'

/** C-7 placement: explicit, automatic, and therefore never enters the generic
 *  ghost picker. Shared with the Context Service's pinned readout (REQ-028
 *  AC2), which passes its own panel type. */
export function searchPinPlacement(
  workspaceId: string,
  forceWorkspaceCanvas = false,
  type: 'search' | 'contextReadout' = 'search',
): PanelPlacement | undefined {
  const app = useAppStore.getState()
  const canvasPanelId = forceWorkspaceCanvas
    ? getWorkspaceCanvasPanelId(workspaceId)
    : app.selectedWorkspaceId === workspaceId
      ? getActiveCanvasPanelId() ?? getWorkspaceCanvasPanelId(workspaceId)
      : getWorkspaceCanvasPanelId(workspaceId)
  if (!canvasPanelId) return undefined

  return centeredPlacement(canvasPanelId, type)
}

export function searchHitPlacement(workspaceId: string, type: 'document' | 'editor' | 'kanban' | 'map' | 'cateAgent' | 'extension' | 'browser'): PanelPlacement | undefined {
  const app = useAppStore.getState()
  const canvasPanelId = app.selectedWorkspaceId === workspaceId
    ? getActiveCanvasPanelId() ?? getWorkspaceCanvasPanelId(workspaceId)
    : getWorkspaceCanvasPanelId(workspaceId)
  if (!canvasPanelId) return undefined
  return centeredPlacement(canvasPanelId, type)
}

function centeredPlacement(canvasPanelId: string, type: keyof typeof PANEL_DEFINITIONS): PanelPlacement {
  const canvas = getCanvasOpsById(canvasPanelId)?.storeApi.getState()
  if (!canvas) return { target: 'canvas', canvasPanelId }

  const size = PANEL_DEFINITIONS[type].defaultSize
  const hasViewport = canvas.containerSize.width > 0 && canvas.containerSize.height > 0
  const topLeft = hasViewport ? canvas.viewToCanvas({ x: 0, y: 0 }) : { x: 0, y: 0 }
  const bottomRight = hasViewport
    ? canvas.viewToCanvas({ x: canvas.containerSize.width, y: canvas.containerSize.height })
    : { x: size.width + 200, y: size.height + 200 }
  const position = {
    x: (topLeft.x + bottomRight.x - size.width) / 2 + PLACEMENT_GAP,
    y: (topLeft.y + bottomRight.y - size.height) / 2 + PLACEMENT_GAP,
  }
  // The store checks this preference against the latest obstacles and
  // reveals the result when it has to leave the viewport.
  return { target: 'canvas', canvasPanelId, position, size, exact: true }
}

type LinkTargetType = 'document' | 'editor' | 'browser'

/**
 * Where a panel opened from a link clicked in another panel goes (Panel Links
 * REQ-003.2, REQ-004.4): beside the panel the link is in, never over it, at the
 * placement picker's first recommendation around that panel, chosen without
 * moving the camera. When the link's panel is not on a canvas (a tab, or a
 * workspace without a canvas), it goes where a search hit would.
 */
export function linkTargetPlacement(workspaceId: string, fromPanelId: string | undefined, type: LinkTargetType): PanelPlacement | undefined {
  if (fromPanelId) {
    for (const canvasPanelId of getWorkspaceCanvasPanelIds(workspaceId)) {
      const canvas = getCanvasOpsById(canvasPanelId)?.storeApi.getState()
      const sourceNodeId = canvas?.nodeForPanel(fromPanelId)
      if (!canvas || !sourceNodeId) continue
      const size = PANEL_DEFINITIONS[type].defaultSize
      const beside = recommendPlacementFromSource(canvas.nodes, sourceNodeId, type, {
        offset: canvas.viewportOffset, zoom: canvas.zoomLevel, containerSize: canvas.containerSize,
      }, size)
      if (beside) return { target: 'canvas', canvasPanelId, position: beside.point, size: beside.size, exact: true }
    }
  }
  return searchHitPlacement(workspaceId, type)
}

/** Show-me opens at the same preferred spot, but must not cover another panel. */
export function showTargetPlacement(workspaceId: string, type: 'kanban' | 'map'): PanelPlacement | undefined {
  const placement = searchHitPlacement(workspaceId, type)
  return placement?.target === 'canvas' ? { ...placement, exact: false } : placement
}
