// =============================================================================
// Maps of a joined workspace, the joining app's side (Remote Works Like Local
// REQ-002): as joinedBoards.ts, for maps. Each map request of a window
// (ipcMaps.ts) goes to the server's `maps` service; its map states come back in
// this app's workspace id. Read marks are the server's (AC5).
// =============================================================================

import { MAP_STATE } from '../../shared/ipc-channels'
import type { MapStatePayload } from '../../shared/mapBridge'
import { SERVE_MAPS_FEATURE } from '../runtime/runtimeContract'
import { runtimes } from '../runtime/runtimeManager'
import { broadcastToAll } from '../windowRegistry'
import { SERVE_MAPS_EVENT } from './mapsServed'
import { onServedEvent, workspaceOfRuntime } from './joinedServer'
import { inWorkspace } from './servedPaths'
import { asFailure, servedAsk } from './workspaceDataRoute'
import log from '../logger'

export interface JoinedMaps {
  state(mapId?: string): Promise<MapStatePayload>
  /** A failure is returned as a window's refused operation is, never thrown. */
  operation(operation: string, args: unknown): Promise<unknown>
  /** The map's id, or the refused operation. */
  open(path: string): Promise<unknown>
  readMarks(mapId: string): Promise<unknown>
  markRead(request: { mapId: string; node: string; index: number }): Promise<void>
  dismissHandoff(request: { mapId: string; cursor: string }): Promise<void>
}

/** The joined server's maps for `workspaceId`, or null when this app's own apply. */
export function servedMaps(workspaceId: string): JoinedMaps | null {
  const ask = servedAsk(workspaceId, SERVE_MAPS_FEATURE, 'maps', 'main:serve.workspaceData.mapsNeedUpdate')
  if (!ask) return null
  return {
    state: async mapId => await ask('state', mapId ? [mapId] : []) as MapStatePayload,
    operation: (operation, args) => ask('op', [operation, args]).catch(asFailure),
    open: path => ask('open', [path]).catch(asFailure),
    readMarks: mapId => ask('readMarks', [mapId]),
    async markRead(request) { await ask('markRead', [request]) },
    async dismissHandoff(request) { await ask('dismissHandoff', [request]) },
  }
}

/** Read the joined workspace's maps again from the server and show them (a rejoin). */
async function refresh(runtimeId: string): Promise<void> {
  const workspace = workspaceOfRuntime(runtimeId)
  const maps = workspace ? servedMaps(workspace.id) : null
  if (!maps) return
  try { broadcastToAll(MAP_STATE, await maps.state()) } catch (error) { log.warn('[joined maps] could not read the server\'s maps again: %O', error) }
}

/** Once, at startup. */
export function installJoinedMaps(): void {
  onServedEvent(SERVE_MAPS_EVENT, (runtimeId, event) => {
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace && event.args[0]) broadcastToAll(MAP_STATE, inWorkspace(event.args[0] as MapStatePayload, workspace.id))
  })
  runtimes.onConnected(id => { void refresh(id) })
}
