// Actions on the workspace named in the sidebar context menu.
import type { RuntimeServerActionResult, RuntimeServerActivity, WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useStatusStore } from '../stores/statusStore'
import { usePauseStore } from '../stores/pauseStore'
import { getActivePanelId } from '../lib/activePanel'
import { terminalRegistry } from '../lib/terminal/terminalRegistry'
import { closeAllPanelsWithConfirm, removeWorkspacesWithConfirm } from '../lib/closePanelWithConfirm'
import { messageText, t } from '../../shared/i18n'
import { isRemoteRuntimeConnection, runtimeConnectionLabel } from '../../shared/runtimeConnection'
import { compareSemver } from '../../shared/semver'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'
import log from '../lib/logger'

/** A folder, or any terminal with a directory, gives a working directory to copy. */
export function workspaceHasCwd(workspace: Pick<WorkspaceState, 'id' | 'rootPath'>): boolean {
  return !!workspace.rootPath || Object.keys(useStatusStore.getState().workspaces[workspace.id]?.terminals ?? {}).length > 0
}

/** Prefer the active panel's terminal directory, then any terminal's, then the folder. */
export function workspaceCwd(workspace: Pick<WorkspaceState, 'id' | 'rootPath'>): string | undefined {
  const terminals = useStatusStore.getState().workspaces[workspace.id]?.terminals ?? {}
  const activeId = getActivePanelId()
  const activePty = activeId ? terminalRegistry.ptyIdForPanel(activeId) : null
  return (activePty && terminals[activePty]?.cwd) || Object.values(terminals).map(terminal => terminal.cwd).find(Boolean) || workspace.rootPath || undefined
}

export type WorkspaceAction =
  | 'select' | 'rename' | 'select-folder' | 'copy-cwd' | 'manage-boards'
  | 'pause' | 'resume' | 'close-windows' | 'close' | `color:${string}`

/** Run one workspace action. `rename` is the caller's, since it edits in place. */
export async function runWorkspaceAction(action: string | null, workspace: WorkspaceState, onRename: () => void): Promise<void> {
  if (!action) return
  const app = useAppStore.getState()
  if (action.startsWith('color:')) { app.setWorkspaceColor(workspace.id, action.slice(6)); return }
  switch (action) {
    case 'configuration': useUIStore.getState().openSettings({ screen: 'workspace', workspaceId: workspace.id }); return
    case 'select': app.selectWorkspace(workspace.id); return
    case 'rename': onRename(); return
    case 'select-folder': {
      const path = await window.electronAPI.openFolderDialog()
      if (path) app.setWorkspaceRootPath(workspace.id, path)
      return
    }
    case 'copy-cwd': {
      const dir = workspaceCwd(workspace)
      if (dir) await navigator.clipboard.writeText(dir)
      return
    }
    case 'manage-boards': useUIStore.getState().setBoardManagement({ workspaceId: workspace.id }); return
    case 'pause':
    case 'resume': {
      const next = await window.electronAPI.pauseSet({ workspaceId: workspace.id, scope: 'workspace', paused: action === 'pause' })
      usePauseStore.getState().put(workspace.id, next)
      return
    }
    case 'close-windows': await closeAllPanelsWithConfirm(workspace.id); return
    case 'close': await removeWorkspacesWithConfirm([workspace.id]); return
  }
}

/** Context menu actions for the named workspace in order. Null is a divider. */
export function currentWorkspaceActions(workspace: WorkspaceState, state: { paused: boolean; hasWindows: boolean; otherWindows: boolean }): Array<{ id: string; label: string; enabled: boolean } | null> {
  return [
    { id: 'configuration', label: t('workspace:workspaceMenu.configuration'), enabled: true },
    { id: 'rename', label: t('workspace:sidebar.nav.switcher.rowRename'), enabled: true },
    { id: 'color', label: t('workspace:sidebar.nav.switcher.changeColor'), enabled: true },
    null,
    { id: 'select-folder', label: t('workspace:sidebar.nav.switcher.selectFolder'), enabled: true },
    { id: 'copy-cwd', label: t('workspace:sidebar.nav.switcher.copyCwd'), enabled: workspaceHasCwd(workspace) },
    { id: 'manage-boards', label: t('workspace:sidebar.nav.switcher.manageBoards'), enabled: !!workspace.rootPath },
    state.paused
      ? { id: 'resume', label: t('workspace:team.pause.resumeWorkspace'), enabled: true }
      : { id: 'pause', label: t('workspace:team.pause.pauseWorkspace'), enabled: true },
    null,
    { id: 'close-windows', label: state.otherWindows ? t('workspace:sidebar.nav.switcher.closeWindowsHere') : t('workspace:sidebar.nav.switcher.closeWindows'), enabled: state.hasWindows },
    { id: 'close', label: t('workspace:sidebar.nav.switcher.close'), enabled: true },
  ]
}

export type ServerSectionAction = 'server-add-address' | 'server-update' | 'server-remove'

/** The Server section of the current-workspace menu (phase 23 REQ-007, REQ-021;
 *  Build Spec C-3): the server's label, the release note and the items. Null
 *  for a local workspace, and when there is neither a note nor an item. */
export interface ServerSection {
  /** `runtimeConnectionLabel()`, in its own case. */
  label: string
  note?: string
  items: Array<{ id: ServerSectionAction; label: string }>
}

export function serverSection(workspace: WorkspaceState): ServerSection | null {
  const connection = workspace.connection
  if (!isRemoteRuntimeConnection(connection)) return null
  const runtime = workspaceRuntime(workspace)
  const server = runtime.server
  const items: ServerSection['items'] = []
  let note: string | undefined
  // The note compares the release in use, so it needs a live connection: in other
  // phases `serverRelease` is the server's newest copy, and the card explains it.
  if (runtime.status === 'connected' && server?.serverRelease) {
    const order = compareSemver(server.serverRelease, server.localRelease)
    if (order < 0) {
      note = t('workspace:serverSection.noteOlder', { server: server.serverRelease, local: server.localRelease })
      if (server.processorsMatch) items.push({ id: 'server-update', label: t('workspace:serverSection.update') })
    } else if (order > 0) {
      note = t('workspace:serverSection.noteNewer', { server: server.serverRelease })
    }
  }
  if (server?.setUpCopy) items.push({ id: 'server-remove', label: t('workspace:serverSection.remove') })
  // A server reached over SSH can be reached by more than one address
  // (Always-On Server REQ-004 AC3; Build Spec C-4): always first, never for WSL.
  if (connection.kind === 'server') items.unshift({ id: 'server-add-address', label: t('workspace:serverSection.addAddress') })
  if (!note && items.length === 0) return null
  return { label: runtimeConnectionLabel(connection), ...(note ? { note } : {}), items }
}

/** The Update confirmation's second paragraph (REQ-021 AC3): both kinds named,
 *  pluralized, or only the one that isn't zero. Null when nothing is running
 *  (then Update runs without asking). */
export function updateRunningText(activity: RuntimeServerActivity | null): string | null {
  // Not known (the question failed): ask anyway, without counts (REQ-021 AC3).
  if (!activity) return t('workspace:serverSection.runningUnknown')
  const { terminals, agentChats } = activity
  if (terminals > 0 && agentChats > 0) {
    return t('workspace:serverSection.runningBoth', {
      terminals: t('workspace:serverSection.terminals', { count: terminals }),
      chats: t('workspace:serverSection.agentChats', { count: agentChats }),
    })
  }
  if (terminals > 0) return t('workspace:serverSection.runningOne', { count: terminals, what: t('workspace:serverSection.terminals', { count: terminals }) })
  if (agentChats > 0) return t('workspace:serverSection.runningOne', { count: agentChats, what: t('workspace:serverSection.agentChats', { count: agentChats }) })
  return null
}

/** After Remove or Update: a server that couldn't be reached changed nothing,
 *  and a short notice says so (Build Spec C-10). */
export function reportServerAction(result: RuntimeServerActionResult, label: string, action: 'remove' | 'update'): void {
  if (result.ok) return
  if (result.reason === 'unreachable') {
    const lead = t('workspace:serverSection.unreachable', { label })
    const what = t(action === 'remove' ? 'workspace:serverSection.nothingRemoved' : 'workspace:serverSection.nothingUpdated')
    showTransientNotice({ state: 'error', lead, what, text: noticeText(lead, what) })
    return
  }
  if (action === 'remove' && result.errorRef) {
    // Reached, but the removal stopped part-way: say so, with the server's reason,
    // and never "Nothing was removed" (REQ-007 AC7 is for an unreachable server).
    const lead = t('workspace:serverSection.removeFailed', { label })
    const what = messageText(result.errorRef)
    showTransientNotice({ state: 'error', lead, what, text: noticeText(lead, what) })
    return
  }
  log.warn('[runtime] %s on the server failed: %s', action, result.error)
}
