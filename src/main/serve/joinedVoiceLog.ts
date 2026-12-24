// =============================================================================
// The voice log of a joined workspace, the joining app's side (Remote Works Like
// Local REQ-005): its turns are kept on the server, in the workspace's folder
// there. turnLog.ts sends each line here; this sends it to the server's
// `voiceLog` service. A server whose CoOperate is older, or that can't be
// reached, drops the turn (never queued on this computer, no error shown).
// =============================================================================

import { SERVE_VOICE_LOG_FEATURE } from '../runtime/runtimeContract'
import { listWorkspaces } from '../workspaceManager'
import { setJoinedVoiceLogSender } from '../voice/turnLog'
import { callServer } from './joinedServer'
import { withinTime } from './joinedSettings'
import { workspaceDataRoute } from './workspaceDataRoute'

/** Where the turns of the workspace at `root` go: its server, or null when this computer keeps them. */
export function joinedVoiceLog(root: string): ((line: string) => Promise<void>) | null {
  const workspace = listWorkspaces().find(info => info.rootPath === root)
  if (!workspace) return null
  const route = workspaceDataRoute(workspace.id, SERVE_VOICE_LOG_FEATURE)
  if (route.kind === 'local' || route.kind === 'elsewhere') return null
  return async line => {
    if (route.kind !== 'joined') return
    await withinTime(callServer(route.joined, 'voiceLog', 'append', [line]))
  }
}

/** Once, at startup. */
export function installJoinedVoiceLog(): void {
  setJoinedVoiceLogSender(joinedVoiceLog)
}
