// =============================================================================
// The agent overview of a joined workspace, the joining app's side (Always-On
// Server REQ-006; GAP-055): its chats run in the server app, so their status,
// sub-agents, files, tools and skills are the server's, read through the join
// channel's `overview` service and its change events. A local workspace, a back
// end of its own, or a server app without the service: this app's own overview.
// =============================================================================

import { broadcastToAll } from '../windowRegistry'
import { SERVE_OVERVIEW_FEATURE, SERVE_OVERVIEW_SKILLS_FEATURE } from '../runtime/runtimeContract'
import { setJoinedOverviewSource } from '../agents/agentOverviewRuntime'
import { asJoinedSnapshot, SERVE_OVERVIEW_EVENT, type OverviewSnapshot } from './overviewServed'
import { callServer, onServedEvent, workspaceOfRuntime } from './joinedServer'
import { servedFeatureFor } from './joinedLayouts'
import { withinTime } from './joinedSettings'
import log from '../logger'

/** The server's overview of joined `workspaceId`, under this app's id; empty while it can't be reached. */
export async function joinedOverviewSnapshot(workspaceId: string): Promise<OverviewSnapshot> {
  const joined = servedFeatureFor(workspaceId, SERVE_OVERVIEW_FEATURE)
  if (!joined || joined === 'unreachable') return { workspaceId, overviews: [] }
  try {
    return asJoinedSnapshot(await withinTime(callServer(joined, 'overview', 'snapshot', [])), workspaceId)
  } catch (error) {
    log.warn('[joined overview] could not read the server\'s agent overview: %O', error)
    return { workspaceId, overviews: [] }
  }
}

/** Asks the server to read an agent's skills (Remote Works Like Local REQ-039); its next overview
 *  carries them. A server whose CoOperate is older, or that can't be reached: nothing is read, here
 *  or there (this computer's conversations are never the joined workspace's). */
export async function joinedOverviewSkills(workspaceId: string, actorId: string): Promise<void> {
  const joined = servedFeatureFor(workspaceId, SERVE_OVERVIEW_SKILLS_FEATURE)
  if (!joined || joined === 'unreachable') return
  try {
    await withinTime(callServer(joined, 'overview', 'skills', [actorId, workspaceId]))
  } catch (error) {
    log.warn('[joined overview] the server could not read an agent\'s skills: %O', error)
  }
}

export function installJoinedOverview(): void {
  setJoinedOverviewSource({
    joined: workspaceId => servedFeatureFor(workspaceId, SERVE_OVERVIEW_FEATURE) !== null,
    snapshot: joinedOverviewSnapshot,
    skills: joinedOverviewSkills,
  })
  onServedEvent(SERVE_OVERVIEW_EVENT, (runtimeId, event) => {
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace) broadcastToAll('agentOverview:changed', asJoinedSnapshot(event.args[0], workspace.id))
  })
}
