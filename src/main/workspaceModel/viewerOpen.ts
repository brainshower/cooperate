// =============================================================================
// Where a viewer the agent opened goes (`cooperate artifact|board|map|extension
// open`, from a chat or any terminal, a joined screen's included; Remote Works
// Like Local REQ-001 to REQ-003, Always-On Server REQ-019).
//
// A window of this app showing the workspace draws it (agentDrawing.ts marks
// that drawing as the agent's), and the shared layout carries it to every
// screen. With none (the app serving with no window, after Quit and Keep Server
// Running or a start by Connect, or its windows on other workspaces), the
// viewer is placed in the layout the server app holds, as the agent's panels
// are with no window (windowless.ts): every screen showing the workspace shows
// it, and a window opened later does too.
// =============================================================================

import type { BrowserWindow } from 'electron'
import { getWindow } from '../windowRegistry'
import { getWindowPanels } from '../windowPanels'
import type { Viewer } from './layout'

/** A main window of this app showing `workspaceId` (it has panels of it), if any. A window
 *  that only lists the workspace in its sidebar, or shows other workspaces, isn't one. */
export function windowShowingWorkspace(workspaceId: string): BrowserWindow | undefined {
  for (const panel of getWindowPanels()) {
    if (panel.workspaceId !== workspaceId || panel.ownerWindowType !== 'main') continue
    const window = getWindow(panel.ownerWindowId)
    if (window) return window
  }
  return undefined
}

/** No window shows the workspace: the viewer goes into its layout, for every screen showing it.
 *  Null when the workspace isn't on this computer. */
export async function openViewerInLayout(workspaceId: string, viewer: Viewer, options: { title?: string; creatorActorId?: string } = {}): Promise<{ panelId: string; alreadyOpen: boolean } | null> {
  // Loaded when used: the windowless commands bring the app's terminals, files and pages with them.
  const { openViewerWithoutWindow } = await import('./windowless')
  return openViewerWithoutWindow(workspaceId, viewer, options)
}
