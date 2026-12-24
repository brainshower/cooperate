// =============================================================================
// Beside the caller — where a panel an agent (or a CLI caller) opens lands:
// in a split beside the chat when the chat is a tab, right of / below the
// chat's node on a canvas, otherwise in the normal background placement (a
// tab in the active stack when there is no canvas). Artifacts REQ-008/009;
// boards and maps use it too (the shared placement fix).
// =============================================================================

import type { PanelType, Size } from '../../../shared/types'
import { PANEL_DEFINITIONS } from '../../../shared/panels'
import type { PanelPlacement } from '../../stores/appStore/types'
import { useAppStore } from '../../stores/appStore'
import { placementBesideTab, placementForBackgroundPanel } from './canvasAccess'
import { resolvePanelLocation } from './panelReveal'

/** The panel the caller works in: its own panel id when it is in this
 *  workspace, else the actor's current target panel. */
export async function resolveOriginPanel(workspaceId: string, panelId?: string, actorId?: string): Promise<string | undefined> {
  const panels = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.panels ?? {}
  if (panelId && panels[panelId] && resolvePanelLocation(workspaceId, panelId)) return panelId
  if (!actorId) return undefined
  try {
    const target = (await window.electronAPI.actorList(workspaceId)).find(actor => actor.id === actorId)?.currentTarget?.id
    return target && panels[target] && resolvePanelLocation(workspaceId, target) ? target : undefined
  } catch { return undefined }
}

/** Placement beside `originId` that never takes focus from it. */
export function placementBesideOrigin(workspaceId: string, originId: string | undefined, type: PanelType, size?: Size | null): PanelPlacement {
  const panelSize = size ?? PANEL_DEFINITIONS[type].defaultSize
  if (originId) {
    const location = resolvePanelLocation(workspaceId, originId)
    if (location?.kind === 'dock') {
      const beside = placementBesideTab(workspaceId, originId, false)
      if (beside) return beside
    }
    if (location?.kind === 'canvas') {
      return { target: 'canvas', canvasPanelId: location.canvasPanelId, placementGroupId: originId, size: panelSize, focus: false,
        placementBatch: { id: `beside:${originId}:${Date.now()}`, index: 0 } }
    }
  }
  const fallback = placementForBackgroundPanel(workspaceId)
  return fallback.target === 'canvas' ? { ...fallback, size: panelSize } : fallback
}
