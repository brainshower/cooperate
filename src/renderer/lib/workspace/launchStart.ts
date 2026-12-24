// =============================================================================
// A test copy's start without the chooser (Remote Works Like Local REQ-020 AC1):
// with nothing to reopen, it opens a folder as its workspace — the one its start
// option names, or a fresh temporary folder main makes and trusts.
// =============================================================================

import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import { useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import { workspaceDisplayName } from '../fs/displayPath'
import { markStartWorkspace } from './startWorkspace'

/** Open the copy's start folder as its workspace and select it. False when there is none. */
export async function openStartFolder(): Promise<boolean> {
  const folder = await window.electronAPI.workspaceStartFolder?.().catch(() => null)
  if (!folder) return false
  // Main trusted it; the mirror learns it now, so opening asks nothing.
  await useWorkspaceTrustStore.getState().setTrusted(folder, true)
  const app = useAppStore.getState()
  // Named as the folder is, and still free to take another folder's name (the
  // specs and the driver point it at their own folder, as at an untitled workspace).
  const id = app.addWorkspace(workspaceDisplayName(folder) || folder, folder, undefined, undefined, true)
  markStartWorkspace(id)
  await useAppStore.getState().selectWorkspace(id)
  log.info('[launch] opened the start folder %s', folder)
  return true
}
