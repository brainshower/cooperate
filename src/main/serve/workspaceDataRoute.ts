// =============================================================================
// Where a workspace's data is read and written (Remote Works Like Local INV-04,
// INV-05, REQ-007): the one place that tells a workspace on this computer from
// one joined to a server's CoOperate. Boards, maps, artifacts, search and the
// voice log ask here first:
//
//   - `local`: the folder is on this computer; this app's own stores do the work.
//   - `joined`: the server's CoOperate offers the feature; ask it (`callServer`).
//   - `unreachable`: joined, but the server can't be asked now ("Can't reach …").
//   - `older`: joined to a server whose CoOperate doesn't offer the feature yet;
//     said plainly, never an empty answer (INV-05).
//   - `elsewhere`: a folder on another computer that isn't joined (WSL, a back end
//     of its own): today's local-only refusal stands.
// =============================================================================

import { CONTROL_NUDGE } from '../../shared/ipc-channels'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import { isRemoteRuntimeConnection, runtimeServerName } from '../../shared/runtimeConnection'
import { parseLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../runtime/runtimeManager'
import { getWorkspaceInfo } from '../workspaceManager'
import { broadcastToAll } from '../windowRegistry'
import { callServer, joinedServeFor, type JoinedServe } from './joinedServer'
import { withinTime } from './joinedSettings'
import { inWorkspace } from './servedPaths'

export type WorkspaceDataRoute =
  | { kind: 'local' }
  | { kind: 'joined'; joined: JoinedServe; server: string }
  | { kind: 'unreachable'; server: string }
  | { kind: 'older'; server: string }
  | { kind: 'elsewhere' }

/** Where `workspaceId`'s data for `feature` is: see the header. An unknown workspace is `local`
 *  (this app's own code then says what is missing, as today). */
export function workspaceDataRoute(workspaceId: string, feature: string): WorkspaceDataRoute {
  const info = getWorkspaceInfo(workspaceId)
  if (!info?.rootPath) return { kind: 'local' }
  const { runtimeId } = parseLocator(info.rootPath)
  const connection = info.connection
  if (!connection || !isRemoteRuntimeConnection(connection)) return { kind: 'local' }
  if (connection.kind !== 'server' || !connection.serverId) return { kind: 'elsewhere' }
  const server = runtimeServerName(connection)
  let features: readonly string[] | undefined
  try { features = runtimes.backEndHello(runtimeId)?.features } catch { features = undefined }
  if (!features) return { kind: 'unreachable', server }
  if (!features.includes(feature)) return { kind: 'older', server }
  const joined = joinedServeFor(workspaceId)
  return joined ? { kind: 'joined', joined, server } : { kind: 'unreachable', server }
}

/** The refusal a screen shows for a route that can't answer: the server can't be reached, or its
 *  CoOperate needs updating for `needsUpdateKey`'s feature. */
export type NeedsUpdateKey = 'main:serve.workspaceData.boardsNeedUpdate' | 'main:serve.workspaceData.mapsNeedUpdate' | 'main:serve.workspaceData.artifactsNeedUpdate'
  | 'main:serve.workspaceData.wallpapersNeedUpdate' | 'main:serve.workspaceData.signInsNeedUpdate' | 'main:serve.workspaceData.grantsNeedUpdate'

export function routeRefusal(route: { kind: 'unreachable' | 'older'; server: string }, needsUpdateKey: NeedsUpdateKey): MessageError {
  return route.kind === 'unreachable'
    ? new MessageError({ key: 'main:serve.workspaceData.unreachable', params: { server: route.server } }, 'not-reachable')
    : new MessageError({ key: needsUpdateKey, params: { server: route.server } }, 'server-older')
}

/** "Choose the folder at {server}": this computer's folder dialog shows only its own folders,
 *  never the server's (the server's folder browser is Remote Works Like Local REQ-036). */
export function chooseAtServer(workspaceId: string): MessageError {
  const connection = getWorkspaceInfo(workspaceId)?.connection
  const server = connection && isRemoteRuntimeConnection(connection) ? runtimeServerName(connection) : ''
  return new MessageError({ key: 'main:serve.workspaceData.chooseFolderAtServer', params: { server } }, 'choose-at-server')
}

/** How long a request for a workspace's boards, maps or artifacts may take before the server
 *  counts as not reached. */
const ANSWER_MS = 15_000

export type ServedAsk = (method: string, args: unknown[]) => Promise<unknown>

/** For a workspace whose `feature` data is its server's: ask its `service`, the answer in this
 *  app's workspace id (servedPaths.ts `inWorkspace`). Null when this app's own stores apply
 *  (local, or a folder elsewhere that isn't joined: today's refusal stands). Every ask fails
 *  plainly while the server can't be reached or when its CoOperate needs updating
 *  (`needsUpdateKey`, INV-05); a change refused because another screen is in control nudges
 *  the control strip (S3 REQ-016). */
export function servedAsk(workspaceId: string, feature: string, service: string, needsUpdateKey: NeedsUpdateKey): ServedAsk | null {
  const route = workspaceDataRoute(workspaceId, feature)
  if (route.kind === 'local' || route.kind === 'elsewhere') return null
  return async (method, args) => {
    if (route.kind !== 'joined') throw routeRefusal(route, needsUpdateKey)
    try {
      return inWorkspace(await withinTime(callServer(route.joined, service, method, args), ANSWER_MS), workspaceId)
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'not-in-control') broadcastToAll(CONTROL_NUDGE, { workspaceId })
      if (error instanceof Error && error.message === 'not-reachable') throw routeRefusal({ kind: 'unreachable', server: route.server }, needsUpdateKey)
      throw error
    }
  }
}

/** A refused request as a window's board, map or artifact call returns one: never thrown. */
export function asFailure(error: unknown): { ok: false; code: string; message: string; messageRef?: unknown } {
  const code = (error as { code?: unknown } | null)?.code
  const messageRef = refOf(error)
  return { ok: false, code: typeof code === 'string' ? code : 'internal-error', message: error instanceof Error ? error.message : String(error), ...(messageRef ? { messageRef } : {}) }
}
