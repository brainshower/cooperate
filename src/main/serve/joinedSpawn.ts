// =============================================================================
// The Spawn workers dialog in a joined workspace, the joining app's side
// (Always-On Server REQ-026 AC5; REQ-012): a worker started from a joined screen
// is the server's, as `cooperate agent spawn` from a joined shell is. The
// dialog's roles and models, and its request, go to the server's `spawn`
// service; this computer starts, binds and waits on nothing for it.
//
//   - Feature there: the server answers (its roles, models and workers). A
//     screen not in control is refused there; the refusal nudges here.
//   - The server can't be reached now, or it is an older server app without
//     the feature: refused at once with a line that says why (never this
//     computer's spawn in its place, whose worker terminal would get no session
//     here and wait 30 s).
//   - A workspace not joined to a server app: null, this computer's own spawn.
// =============================================================================

import { CONTROL_NUDGE } from '../../shared/ipc-channels'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import type { MessageRef } from '../../shared/i18n'
import { isRemoteRuntimeConnection, runtimeServerName } from '../../shared/runtimeConnection'
import type { HumanSpawnOptions, HumanSpawnReply, HumanSpawnRequest } from '../../shared/teams'
import { SERVE_SPAWN_FEATURE } from '../runtime/runtimeContract'
import { getWorkspaceInfo } from '../workspaceManager'
import { broadcastToAll } from '../windowRegistry'
import { callServer, type JoinedServe } from './joinedServer'
import { servedFeatureFor } from './joinedLayouts'
import { withinTime } from './joinedSettings'
import { workspaceJoinedToServerApp } from './joinedWorkspace'

/** Reading the roles mirrors the server's profile first: a little longer than a plain read. */
const OPTIONS_MS = 15_000
/** Each terminal worker may take up to 30 s to be ready on the server; eight at most. */
const START_MS = 5 * 60_000

type Route = { joined: JoinedServe } | { refused: MessageError & { code: string } } | null

function serverName(workspaceId: string): string {
  const connection = getWorkspaceInfo(workspaceId)?.connection
  return connection && isRemoteRuntimeConnection(connection) ? runtimeServerName(connection) : ''
}

function refusal(code: string, key: MessageRef['key'], workspaceId: string): MessageError & { code: string } {
  return new MessageError({ key, params: { server: serverName(workspaceId) } }, code) as MessageError & { code: string }
}

/** Where `workspaceId`'s Spawn workers go: the server, refused at once, or null (this computer's). */
function spawnRoute(workspaceId: string): Route {
  if (!workspaceJoinedToServerApp(workspaceId)) return null
  const joined = servedFeatureFor(workspaceId, SERVE_SPAWN_FEATURE)
  if (joined === 'unreachable') return { refused: refusal('server-unreachable', 'context:spawn.errors.serverUnreachable', workspaceId) }
  if (!joined) return { refused: refusal('server-too-old', 'context:spawn.errors.olderServer', workspaceId) }
  return { joined }
}

/** The server's roles and models for the dialog; null when this computer's own apply. Throws a refusal. */
export async function joinedSpawnOptions(workspaceId: string): Promise<HumanSpawnOptions | null> {
  const route = spawnRoute(workspaceId)
  if (!route) return null
  if ('refused' in route) throw route.refused
  try {
    const answer = await withinTime(callServer(route.joined, 'spawn', 'options', []), OPTIONS_MS) as HumanSpawnOptions
    // Marked joined by the same route: the dialog then reads no boards here (GAP-075).
    return { ...answer, joined: true }
  } catch (error) {
    if (notReached(error)) throw refusal('server-unreachable', 'context:spawn.errors.serverUnreachable', workspaceId)
    throw error
  }
}

/** No answer in time (a dropped join may not answer at all). */
function notReached(error: unknown): boolean {
  return error instanceof Error && error.message === 'not-reachable'
}

function failedReply(error: unknown): HumanSpawnReply {
  const messageRef = refOf(error)
  return { ok: false, code: (error as { code?: string }).code ?? 'spawn-failed', message: error instanceof Error ? error.message : String(error), ...(messageRef ? { messageRef } : {}) }
}

/** The dialog's request started on the server; null when this computer's own spawn applies. */
export async function joinedSpawnStart(request: HumanSpawnRequest): Promise<HumanSpawnReply | null> {
  const route = spawnRoute(request.workspaceId)
  if (!route) return null
  if ('refused' in route) return failedReply(route.refused)
  try {
    return await withinTime(callServer(route.joined, 'spawn', 'start', [request]), START_MS) as HumanSpawnReply
  } catch (error) {
    if ((error as { code?: string }).code === 'not-in-control') {
      // The usual nudge: the window points at Take control.
      broadcastToAll(CONTROL_NUDGE, { workspaceId: request.workspaceId })
      return failedReply(new MessageError({ key: 'main:serve.notInControl' }, 'not-in-control'))
    }
    return failedReply(notReached(error) ? refusal('server-unreachable', 'context:spawn.errors.serverUnreachable', request.workspaceId) : error)
  }
}
