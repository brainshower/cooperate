// =============================================================================
// The server app's one set of browser pages (Always-On Server REQ-023; Spec §7.5):
// Each page runs once. The controlling local window presents the native
// view. Otherwise it lives in the hidden host. Joined clients and local
// watchers receive pictures of that same page.
//
// A panel is hosted when its folder is held live (a screen joined it this run,
// liveFolders.ts) or its page already runs here (the agent made it with nobody
// there). A panel removed from the layout closes its page: through the model for
// a live folder, or when the server window saves a layout without it.
// =============================================================================

import { createServedBrowsers } from './serverBrowser'
import { electronServedPages } from './servedPages'
import { folderKey } from '../workspaceModel/terminals'
import { isLayoutLive } from '../workspaceModel/liveFolders'
import { onAgentCursor } from './agentCursorBus'
import log from '../logger'

export const hostedBrowsers = createServedBrowsers(electronServedPages, { folderKey, log })

// The agent's cursor on a hosted page reaches the joined screens showing it (C-17).
onAgentCursor((contentsId, cursor) => hostedBrowsers.agentCursor(contentsId, cursor))

/** Whether the panel's page runs here rather than in a window of this app. */
export function isHostedPanel(folder: string, panelId: string): boolean {
  return isLayoutLive(folder) || hostedBrowsers.pageOf(folder, panelId) !== null
}

/** The server window saved `folder`'s layout (a folder not held live): pages of
 *  panels no longer in it close (no orphan pages in the host). */
export function closeHostedPagesNotIn(folder: string, panelIds: Iterable<string>): void {
  if (!hostedBrowsers.hasPages(folder)) return
  const kept = new Set(panelIds)
  for (const panelId of hostedBrowsers.panelsOf(folder)) {
    if (!kept.has(panelId)) hostedBrowsers.closePanel(folder, panelId)
  }
}
