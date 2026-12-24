import { normalizeActivityPath } from '../../../shared/activityPath'
import { panelFilePath } from '../../../shared/runtimeLocator'
import { useAppStore } from '../../stores/appStore'
import { useWindowPanelStore } from '../../stores/windowPanelStore'
import { resolvePanelLocation } from '../workspace/canvasAccess'

/** Reuse editor/document ownership across the workspace's windows. */
export function findFilePanel(workspaceId: string, filePath: string): string | undefined {
  const workspace = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)
  // Named for the workspace on both sides: other windows report a panel's file as a bare
  // path, and a joined workspace's panels hold the server's locator (REQ-009).
  const named = (file: string) => normalizeActivityPath(panelFilePath(workspace?.rootPath, file))
  const path = named(filePath)
  const matches = (panel: { type: string; filePath?: string }) => (panel.type === 'editor' || panel.type === 'document') && !!panel.filePath && named(panel.filePath) === path
  const local = Object.values(workspace?.panels ?? {}).filter(matches)
  // The local store sees a close before the debounced cross-window report does.
  const windowId = globalThis.window?.electronAPI?.contextWindowId?.()
  const reported = useWindowPanelStore.getState().panels.find(panel =>
    panel.workspaceId === workspaceId && matches(panel) &&
    (windowId == null || panel.ownerWindowId !== windowId || workspace?.panels[panel.panelId]),
  )
  // Unplaced records can coexist with a visible panel while the placement
  // picker is open. Prefer a reported or locally placed panel to that record.
  if (reported) return reported.panelId
  if (local.length > 1) return local.find(panel => resolvePanelLocation(workspaceId, panel.id))?.id ?? local[0].id
  return local[0]?.id
}
