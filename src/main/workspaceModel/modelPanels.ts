// =============================================================================
// The workspace's files as the server app sees them (Always-On Server REQ-007,
// REQ-019): which of a folder's files are its layout and session, and the
// saved layout's panels as the permission gates see them with no window.
// =============================================================================

import path from 'node:path'
import { PROJECT_DIR } from '../../shared/brandFolders'
import type { ProjectWorkspaceFile, WindowPanelInfo } from '../../shared/types'
import { folderKey } from './terminals'
import { listPanels } from './layout'

/** True when `file` is `folder`'s saved layout. */
export function isLayoutFile(folder: string, file: string): boolean {
  return folderKey(path.dirname(path.dirname(file))) === folderKey(folder)
    && path.basename(path.dirname(file)) === PROJECT_DIR && path.basename(file) === 'workspace.json'
}

/** The folder's chats.json: its chat list (projectChatsStore). */
export function isChatListFile(folder: string, file: string): boolean {
  return folderKey(path.dirname(path.dirname(file))) === folderKey(folder)
    && path.basename(path.dirname(file)) === PROJECT_DIR && path.basename(file) === 'chats.json'
}

/** The folder's session.json: this computer's own facts about the workspace. */
export function isSessionFile(folder: string, file: string): boolean {
  return folderKey(path.dirname(path.dirname(file))) === folderKey(folder)
    && path.basename(path.dirname(file)) === PROJECT_DIR && path.basename(file) === 'session.json'
}

// --- The workspace's panels as the permission gates see them -----------------
// With no window there is no window's report of its panels: the gates (who
// may see, write, close a panel) read the saved layout's panels instead,
// as last read or written here. ownerWindowId -1: no window holds them.

const layoutPanelsByWorkspace = new Map<string, WindowPanelInfo[]>()

/** Remember `workspaceId`'s saved panels (null: none saved). */
export function rememberLayoutPanels(workspaceId: string, ws: ProjectWorkspaceFile | null): void {
  layoutPanelsByWorkspace.set(workspaceId, listPanels(ws).map(panel => ({
    panelId: panel.panelId, type: panel.type as WindowPanelInfo['type'], title: panel.title, workspaceId,
    ownerWindowId: -1, ownerWindowType: 'main', focused: false,
    ...(panel.name ? { name: panel.name } : {}),
    ...(panel.creatorActorId ? { creatorActorId: panel.creatorActorId } : {}),
    ...(panel.filePath ? { filePath: panel.filePath } : {}),
    ...(panel.type === 'browser' ? { url: panel.url ?? '', browserJar: ws?.panels?.[panel.panelId]?.browserJar ?? 'research' } : {}),
  })))
}

/** Every saved panel remembered, of every workspace. */
export function layoutPanels(): WindowPanelInfo[] {
  return [...layoutPanelsByWorkspace.values()].flat()
}

export function forgetLayoutPanels(): void {
  layoutPanelsByWorkspace.clear()
}

/** Tests: forget what is remembered. */
export function clearModelPanels(): void {
  layoutPanelsByWorkspace.clear()
}
