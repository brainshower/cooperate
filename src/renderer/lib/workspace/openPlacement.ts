// Where something opened from the sidebar goes (chats, files): the canvas in
// view, else a tab next to the one in view; with no canvas, always a tab.
// `tab` (⌥-click, Open as tab) always opens a tab; `canvas` (Open on canvas)
// uses the canvas in view, else the workspace's main canvas.
import type { PanelPlacement } from '../../stores/appStore/types'
import { getPreferredWorkspaceCanvasPanelId, placementForActivePanel } from './canvasAccess'

export type OpenWhere = 'auto' | 'tab' | 'canvas'

const AS_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

export function placementForOpen(workspaceId: string, where: OpenWhere): PanelPlacement {
  const active = placementForActivePanel()
  if (where === 'tab') return active?.target === 'dock' ? active : AS_TAB
  if (active && (where === 'auto' || active.target === 'canvas')) return active
  const canvasPanelId = getPreferredWorkspaceCanvasPanelId(workspaceId)
  return canvasPanelId ? { target: 'canvas', canvasPanelId } : AS_TAB
}
