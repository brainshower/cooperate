// =============================================================================
// closePanelWithConfirm — the single entry point for closing one panel with the
// right confirmation flow for its type. Canvas panels route through
// confirmCloseCanvas (move/delete/cancel for the children they host); every
// other panel goes through the dirty-editor / running-terminal gates.
//
// Centralising this keeps every close affordance (dock tab, sidebar row,
// context menu) consistent — in particular, closing a canvas always offers to
// move or close its children instead of silently orphaning them.
// =============================================================================

import { useAppStore } from '../stores/appStore'
import { isJoinedRecord } from './workspace/joinedRecord'
import { confirmClosePanels } from './confirmClosePanels'
import { confirmCloseDirtyPanels } from './confirmCloseDirty'
import { confirmCloseRunningTerminals } from './confirmCloseTerminal'
import { confirmCloseUnsentArtifacts } from '../artifacts/unsentChanges'
import { confirmCloseCanvas } from './canvas/confirmCloseCanvas'
import { recordHumanPanelWrite } from './panelWriteHistory'
import { allowAttachedChatClose } from '../../agent/renderer/attachedChatLifetime'

/** Returns true when the panel was closed, false when the user cancelled. */
export async function closePanelWithConfirm(
  workspaceId: string,
  panelId: string,
  options: { actor?: 'human' | 'agent'; validateClose?: (panelIds: string[]) => Promise<boolean> } = {},
): Promise<boolean> {
  const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  const panel = ws?.panels[panelId]
  const confirmActorClose = window.electronAPI?.actorConfirmPanelClose
  const closeTargets = [{ workspaceId, panelIds: [panelId] }]

  if (!(await allowAttachedChatClose(closeTargets, true))) return false
  if (options.actor !== 'agent'
    && typeof confirmActorClose === 'function'
    && !(await confirmActorClose(workspaceId, panelId))) return false

  if (panel?.type === 'canvas') {
    // confirmCloseCanvas fans out the children (move/delete) itself, then we
    // close the canvas panel. It returns false on cancel.
    if (!(await confirmCloseCanvas(workspaceId, panelId, options.validateClose))) return false
    if (options.actor !== 'agent') recordHumanPanelWrite(workspaceId, panelId, 'close')
    useAppStore.getState().closePanel(workspaceId, panelId)
    return true
  }

  if (!(await confirmClosePanels(workspaceId, [panelId]))) return false
  if (options.validateClose) {
    const currentPanels = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.panels ?? {}
    const affected = [panelId, ...Object.values(currentPanels).filter(child => child.type === 'outline' && child.sourceEditorPanelId === panelId).map(child => child.id)]
    if (!(await options.validateClose(affected))) return false
  }
  if (!(await allowAttachedChatClose(closeTargets))) return false
  if (options.actor !== 'agent') recordHumanPanelWrite(workspaceId, panelId, 'close')
  useAppStore.getState().closePanel(workspaceId, panelId)
  return true
}

/** Close every panel in a workspace behind the same dirty-editor /
 *  running-terminal gates as a single close (one aggregate dialog per gate).
 *  Returns true when the panels were closed, false when the user cancelled. */
export async function closeAllPanelsWithConfirm(workspaceId: string): Promise<boolean> {
  const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  if (!ws) return true
  const panelIds = Object.keys(ws.panels)
  const closeTargets = [{ workspaceId }]
  if (!(await allowAttachedChatClose(closeTargets, true))) return false
  if (!(await confirmClosePanels(workspaceId, panelIds))) return false
  if (!(await allowAttachedChatClose(closeTargets))) return false
  for (const panelId of Object.keys(ws.panels)) {
    recordHumanPanelWrite(workspaceId, panelId, 'close')
  }
  useAppStore.getState().closeAllPanels(workspaceId)
  return true
}

/** Close whole workspaces (single close and bulk delete share this) behind ONE
 *  aggregate confirmation covering every panel they host — removeWorkspace
 *  itself tears panels down unconditionally, so the gates must run here first.
 *  Forgets the workspaces' projects from recents (user-initiated close).
 *  Returns true when the workspaces were removed, false when the user cancelled. */
export async function removeWorkspacesWithConfirm(workspaceIds: string[]): Promise<boolean> {
  if (workspaceIds.length === 1 && window.electronAPI?.workspaceView) {
    const [closed] = await window.electronAPI.workspaceView({ kind: 'close' })
    return closed === workspaceIds[0]
  }
  return checkWorkspaceClose(workspaceIds)
}

export async function checkWorkspaceClose(workspaceIds: string[], mode: 'remove' | 'check' | 'view' = 'remove'): Promise<boolean> {
  const app = useAppStore.getState()
  const closeTargets = workspaceIds.map(workspaceId => ({ workspaceId }))
  if (!(await allowAttachedChatClose(closeTargets, true))) return false
  const joined = new Set((await Promise.all(workspaceIds.map(async id => (await isJoinedWorkspace(id)) ? id : null)))
    .filter((id): id is string => id !== null))
  const panelsOf = (ids: string[]) => ids.flatMap((id) =>
    Object.values(app.workspaces.find((w) => w.id === id)?.panels ?? {}),
  )
  const panels = panelsOf(workspaceIds)
  if (!(await confirmCloseDirtyPanels(panels))) return false
  // A joined workspace's terminals run on its server and keep running when it is
  // closed here (only disconnected, as on quit): nothing of them to confirm.
  if (mode !== 'view' && !(await confirmCloseRunningTerminals(panelsOf(workspaceIds.filter(id => !joined.has(id)))))) return false
  if (!(await confirmCloseUnsentArtifacts(panels))) return false
  if (!(await allowAttachedChatClose(closeTargets))) return false
  if (mode !== 'remove') return true
  for (const id of workspaceIds) {
    useAppStore.getState().removeWorkspace(id, true, joined.has(id))
  }
  return true
}

/** The workspace is joined to a server app: closing it here only disconnects
 *  (Always-On Server REQ-006 AC8; Matt, 2026-12-08). */
export async function isJoinedWorkspace(workspaceId: string): Promise<boolean> {
  if (isJoinedRecord(useAppStore.getState().workspaces.find((w) => w.id === workspaceId))) return true
  try {
    return !!(await window.electronAPI?.serveJoinedServer?.(workspaceId))
  } catch {
    return false
  }
}
