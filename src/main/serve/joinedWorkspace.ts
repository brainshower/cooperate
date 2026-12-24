// =============================================================================
// Whether a workspace is joined to a server app (Always-On Server REQ-026 AC5,
// GAP-032): its work runs on the server under the server's safety rules, so
// this computer's agents, capabilities, CLI and granted paths are never used
// for it. Known by the workspace's connection record (so it holds while the
// server can't be reached) or by its runtime being reached through a join.
// A back end of its own (Remote Connection, sub-phase 1) is not joined: this
// app is the app there.
// =============================================================================

import { getWorkspaceInfo } from '../workspaceManager'
import { parseLocator } from '../../shared/runtimeLocator'
import { joinedServerApp } from './joinedRuntimes'

export function workspaceJoinedToServerApp(workspaceId: string | undefined): boolean {
  if (!workspaceId) return false
  const info = getWorkspaceInfo(workspaceId)
  const connection = info?.connection
  if (connection?.kind === 'server' && !!connection.serverId) return true
  if (!info?.rootPath) return false
  return joinedServerApp(parseLocator(info.rootPath).runtimeId)
}
