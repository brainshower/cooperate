// =============================================================================
// Extensions and External tools for a joined workspace, the joining app's side
// (Always-On Server REQ-026; run log Parked 30, option B): with a workspace
// joined to a server app in front, Settings shows the server's lists, read
// through the join channel's `lists` service, read-only ("Change this at
// {{server}}."). This computer's own lists are never shown for it. A local
// workspace, a back end of its own (sub-phase 1), WSL or an older server app:
// null, this computer's own lists as today.
// =============================================================================

import { ipcMain } from 'electron'
import { SERVED_LISTS_GET } from '../../shared/ipc-channels'
import type { ServedExtension, ServedExternalTool, ServedListsAnswer } from '../../shared/types'
import { SERVE_LISTS_FEATURE } from '../runtime/runtimeContract'
import { callServer } from './joinedServer'
import { servedFeatureFor } from './joinedLayouts'
import { withinTime } from './joinedSettings'
import log from '../logger'

/** The server's lists for `workspaceId`, or null when this computer's own apply. */
export async function servedLists(workspaceId: string): Promise<ServedListsAnswer | null> {
  const joined = servedFeatureFor(workspaceId, SERVE_LISTS_FEATURE)
  if (!joined) return null
  if (joined === 'unreachable') return { reachable: false }
  try {
    const [extensions, externalTools] = await Promise.all([
      withinTime(callServer(joined, 'lists', 'extensions', [])),
      withinTime(callServer(joined, 'lists', 'externalTools', [])),
    ])
    return {
      reachable: true,
      extensions: Array.isArray(extensions) ? extensions as ServedExtension[] : [],
      externalTools: Array.isArray(externalTools) ? externalTools as ServedExternalTool[] : [],
    }
  } catch (error) {
    log.warn('[joined lists] could not read the server\'s extensions and tools: %O', error)
    return { reachable: false }
  }
}

export function installJoinedLists(): void {
  ipcMain.handle(SERVED_LISTS_GET, (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? servedLists(workspaceId) : null)
}
