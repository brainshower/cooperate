// =============================================================================
// Saved layouts for a joined workspace, the joining app's side (Always-On Server
// REQ-022 AC1, Parked 27 option A): one list, the server's. With a workspace
// joined to a server app in front, the Saved Layouts dialog, the empty canvas's
// list and the Layouts menu read, save and delete the server's list through the
// join channel's `savedLayouts` service; this computer's `layouts.json` is never
// read or written for it, and keeps no list or override of its own.
//
// A joined workspace whose server can't be reached now lists nothing and saves
// nothing (never this computer's list in its place). A local workspace, a back
// end of its own (sub-phase 1), WSL, or an older server app without the service:
// null, this computer's list.
// =============================================================================

import { SERVE_SAVED_LAYOUTS_FEATURE } from '../runtime/runtimeContract'
import { runtimes } from '../runtime/runtimeManager'
import { isRemoteRuntimeConnection } from '../../shared/runtimeConnection'
import { parseLocator } from '../../shared/runtimeLocator'
import { getWorkspaceInfo } from '../workspaceManager'
import { callServer, joinedServeFor, type JoinedServe } from './joinedServer'
import { withinTime } from './joinedSettings'

export interface SavedLayoutsRoute {
  list(): Promise<string[]>
  load(name: string): Promise<unknown>
  save(name: string, layout: unknown): Promise<void>
  delete(name: string): Promise<void>
}

/** Joined but not reachable: an empty list, nothing loaded, a save or delete refused. */
const UNREACHABLE: SavedLayoutsRoute = {
  list: async () => [],
  load: async () => null,
  save: async () => { throw new Error('not-reachable') },
  delete: async () => { throw new Error('not-reachable') },
}

/** For a workspace joined to a server app (a `server` connection with its id): its
 *  join channel when it offers `feature`; `unreachable` when it can't be asked now;
 *  null when the workspace isn't joined so, or its server app is older and lacks
 *  the feature (this computer's own then stays in use). */
export function servedFeatureFor(workspaceId: string, feature: string): JoinedServe | 'unreachable' | null {
  const info = getWorkspaceInfo(workspaceId)
  const connection = info?.connection
  if (!info?.rootPath || !connection || !isRemoteRuntimeConnection(connection) || connection.kind !== 'server' || !connection.serverId) return null
  const { runtimeId } = parseLocator(info.rootPath)
  let features: readonly string[] | undefined
  try { features = runtimes.backEndHello(runtimeId)?.features } catch { features = undefined }
  if (!features) return 'unreachable'
  if (!features.includes(feature)) return null
  return joinedServeFor(workspaceId) ?? 'unreachable'
}

/** Where `workspaceId`'s saved layouts are: its server's list, or null for this computer's. */
export function savedLayoutsRoute(workspaceId: string): SavedLayoutsRoute | null {
  const joined = servedFeatureFor(workspaceId, SERVE_SAVED_LAYOUTS_FEATURE)
  if (!joined) return null
  if (joined === 'unreachable') return UNREACHABLE
  const ask = (method: string, args: unknown[]) => withinTime(callServer(joined, 'savedLayouts', method, args))
  return {
    async list() {
      const names = await ask('list', []).catch(() => [])
      return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : []
    },
    load: name => ask('load', [name]).catch(() => null),
    async save(name, layout) { await ask('save', [name, layout]) },
    async delete(name) { await ask('delete', [name]) },
  }
}
