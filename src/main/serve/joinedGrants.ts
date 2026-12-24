// =============================================================================
// The file access given to the agent, for a joined workspace, the joining app's
// side (Remote Works Like Local REQ-040; configuration-ownership Q-15): the agent
// runs on the server, so the files it may read are the server's grants. They are
// read from, given and taken away on the server (the `grants` service); this
// computer's grants are never used for a joined workspace (AC3). A server that
// can't be reached, or whose CoOperate is older, is said plainly.
// =============================================================================

import { SERVE_GRANTS_FEATURE } from '../runtime/runtimeContract'
import { servedAsk } from './workspaceDataRoute'

export interface AgentFileAccess {
  /** Each agent of the workspace with the files (paths on the server) it may read. */
  attachments: Array<{ actorId: string; files: string[] }>
}

function ask(workspaceId: string) {
  return servedAsk(workspaceId, SERVE_GRANTS_FEATURE, 'grants', 'main:serve.workspaceData.grantsNeedUpdate')
}

/** The server's grants for joined `workspaceId`; null when the workspace's grants are this computer's. */
export async function joinedGrants(workspaceId: string): Promise<AgentFileAccess | null> {
  const served = ask(workspaceId)
  if (!served) return null
  const answer = await served('list', [workspaceId]) as Partial<AgentFileAccess> | null
  const attachments = Array.isArray(answer?.attachments) ? answer.attachments.filter(entry =>
    entry && typeof entry.actorId === 'string' && Array.isArray(entry.files)) : []
  return { attachments: attachments.map(entry => ({ actorId: entry.actorId, files: entry.files.filter((file): file is string => typeof file === 'string') })) }
}

/** Lets the agent `actorId` of joined `workspaceId` read `files` (paths on the server), kept there.
 *  False when the workspace's grants are this computer's. */
export async function grantOnServer(workspaceId: string, actorId: string, files: string[]): Promise<boolean> {
  const served = ask(workspaceId)
  if (!served) return false
  await served('grant', [actorId, files, workspaceId])
  return true
}

/** Takes the agent's access to `file` away on the server. False when the grants are this computer's. */
export async function removeOnServer(workspaceId: string, actorId: string, file: string): Promise<boolean> {
  const served = ask(workspaceId)
  if (!served) return false
  await served('remove', [actorId, file, workspaceId])
  return true
}
