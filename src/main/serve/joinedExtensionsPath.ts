// =============================================================================
// Which path a workspace's extension panels take (Always-On Server REQ-030 AC4,
// AC10, AC11; GAP-061). A small module, so the proxy and the reverse API can ask
// without importing the join channel.
//
//   - `own`: today's path, this computer's list, files and programs. A local
//     workspace, a back end of its own (sub-phase 1), or an older server app
//     whose hello is here without `serve.extensions`.
//   - `served`: a server app that serves its own extensions; the panel is the
//     server's (joinedExtensions.ts), never this computer's.
//   - `unreachable`: joined to a server app whose hello isn't here now. Nothing
//     of this computer's is used for it (fail closed): which path it takes is
//     known only once the hello is back, and the panels then open again.
// =============================================================================

import { getWorkspaceInfo } from '../workspaceManager'
import { runtimes } from '../runtime/runtimeManager'
import { SERVE_EXTENSIONS_FEATURE } from '../runtime/runtimeContract'
import { isRemoteRuntimeConnection } from '../../shared/runtimeConnection'
import { parseLocator } from '../../shared/runtimeLocator'
import type { RuntimeConnection } from '../../shared/types'

export type ExtensionsPath = 'own' | 'served' | 'unreachable'

/** A workspace's connection record says it is joined to a server app (so it holds while the
 *  server can't be reached). */
export function joinedServerConnection(connection: RuntimeConnection | undefined | null): boolean {
  return !!connection && isRemoteRuntimeConnection(connection) && connection.kind === 'server' && !!connection.serverId
}

function helloFeatures(runtimeId: string): readonly string[] | undefined {
  try { return runtimes.backEndHello(runtimeId)?.features } catch { return undefined }
}

/** The path `workspaceId`'s extension panels take now. */
export function extensionsPathOf(workspaceId: string | undefined): ExtensionsPath {
  if (!workspaceId) return 'own'
  const info = getWorkspaceInfo(workspaceId)
  if (!info?.rootPath || !joinedServerConnection(info.connection)) return 'own'
  const features = helloFeatures(parseLocator(info.rootPath).runtimeId)
  if (!features) return 'unreachable'
  return features.includes(SERVE_EXTENSIONS_FEATURE) ? 'served' : 'own'
}
