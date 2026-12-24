// =============================================================================
// removePanelFromWindow — drop a panel (and a canvas's children) from THIS
// window. The single owner of the removal matrix:
//
//   reason 'transfer' → the panel now lives in another renderer: xterms are
//     released (PTYs keep running, mid-transfer to the other window), pi
//     sessions disposed (they're renderer-local; the receiver resumes from
//     disk), records dropped so the overview lists a panel iff it lives here.
//     The receive side re-adds everything via addPanel / applyCanvasChildPanels
//     when the panel is dropped back in.
//
//   reason 'close' → the panel is gone for good: PTYs killed, xterms and pi
//     sessions disposed, records dropped.
//
// Does NOT touch dock/canvas layout stores — callers undock the panel or
// remove its node from their own store first (detached shells own their own
// dock store, so a registry-targeted undock here would hit the wrong tree).
// =============================================================================

import type { PanelType } from '../../../shared/types'
import { useAppStore } from '../../stores/appStore'
import type { PanelRemovalReason } from './panelTeardown'
import { teardownPanelFamily } from './panelLifecycle'
import { releasePanelChatsToSidebar } from '../../stores/chatsStore'
import { closeAttachedChatsForPanels, releaseAttachedChatViews } from '../../../agent/renderer/attachedChatLifetime'
import { resolvePanelLocation, getCanvasOpsById } from '../workspace/canvasAccess'
import { getWorkspaceDockStore } from '../workspace/dockRegistry'
import { getNodeDockStore } from '../../panels/nodeDockRegistry'
import { noteMovedOut } from '../workspace/movedOutPanels'

export function removePanelFromWindow(
  workspaceId: string,
  panelId: string,
  panelType: PanelType,
  reason: PanelRemovalReason,
): void {
  const app = useAppStore.getState()

  const ws = app.workspaces?.find((w) => w.id === workspaceId)
  const childIds = teardownPanelFamily(panelId, panelType, reason, ws?.panels ?? {})
  for (const childId of childIds) {
    if (ws?.panels[childId]?.type !== 'outline') continue
    const location = resolvePanelLocation(workspaceId, childId)
    if (location?.kind === 'dock') {
      getWorkspaceDockStore(workspaceId)?.getState().undockPanel(childId)
    } else if (location?.kind === 'canvas') {
      const nodeId = getCanvasOpsById(location.canvasPanelId)?.storeApi.getState().nodeForPanel(childId)
      if (nodeId) getNodeDockStore(location.canvasPanelId, nodeId)?.getState().undockPanel(childId)
    }
  }
  if (reason === 'close') {
    closeAttachedChatsForPanels(ws, [panelId, ...childIds])
    releasePanelChatsToSidebar(
      ws?.rootPath ?? '',
      [
        ...(panelType === 'cateAgent' ? [panelId] : []),
        ...[...childIds].filter((id) => ws?.panels[id]?.type === 'cateAgent'),
      ],
    )
  } else {
    releaseAttachedChatViews(ws, [panelId, ...childIds])
    // Moved to another window of this app: it stays in a live layout (Always-On Server REQ-022 AC3).
    if (reason === 'transfer') noteMovedOut(workspaceId, [panelId, ...childIds])
  }
  for (const id of childIds) app.removePanelRecord(workspaceId, id)
  app.removePanelRecord(workspaceId, panelId)
}
