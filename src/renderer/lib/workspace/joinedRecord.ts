// A workspace joined to a server app: its connection recorded the server's
// identity at the join (Always-On Server REQ-004 AC5). Known without asking main,
// so it holds while the server can't be reached too (REQ-006 AC8: closing such a
// workspace only disconnects).
import type { WorkspaceState } from '../../../shared/types'

export function isJoinedRecord(workspace: Pick<WorkspaceState, 'connection'> | undefined): boolean {
  const connection = workspace?.connection
  return connection?.kind === 'server' && !!connection.serverId
}
