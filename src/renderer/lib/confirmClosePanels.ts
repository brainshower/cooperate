// =============================================================================
// confirmClosePanels — convenience wrapper that runs both close-confirmation
// gates (dirty editors here, then another screen's, running terminals, then artifacts with unsent changes) for a set of panel ids in a
// workspace. Returns true when the caller should proceed to close them.
// =============================================================================

import { useAppStore } from '../stores/appStore'
import { confirmCloseDirtyPanels, confirmCloseUnsavedElsewhere } from './confirmCloseDirty'
import { confirmCloseRunningTerminals } from './confirmCloseTerminal'
import { confirmCloseUnsentArtifacts } from '../artifacts/unsentChanges'

export async function confirmClosePanels(
  workspaceId: string,
  panelIds: string[],
): Promise<boolean> {
  const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  if (!ws) return true
  const panels = panelIds.map((id) => ws.panels[id])
  if (!(await confirmCloseDirtyPanels(panels))) return false
  if (!(await confirmCloseUnsavedElsewhere(workspaceId, panels))) return false
  if (!(await confirmCloseRunningTerminals(panels))) return false
  if (!(await confirmCloseUnsentArtifacts(panels))) return false
  return true
}
