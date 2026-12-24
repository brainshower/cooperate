// =============================================================================
// The person's map requests, done by this app for one of its workspaces: what a
// window asks through `ipcMaps.ts`, and what a joined screen asks the server
// through the `maps` service (mapsServed.ts, Remote Works Like Local REQ-002).
// Both run here, with this app's stores, history and read marks.
// =============================================================================

import type { MapStatePayload } from '../../shared/mapBridge'
import { readMarks, markRead } from '../nodes/readMark'
import { dismissHandoff } from '../nodes/release'
import { BoardError } from '../nodes/errors'
import { englishT } from '../../shared/i18n'
import { getWorkspaceMaps, humanMapCaller, mapState, publishMapState, runMapOperation } from './mapService'

export async function mapStateFor(workspaceId: string, mapId?: string): Promise<MapStatePayload> {
  return mapState(await getWorkspaceMaps(workspaceId), mapId)
}

export function mapOperation(workspaceId: string, operation: string, args: unknown) {
  if (typeof operation !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) return Promise.resolve({ ok: false, code: 'bad-args', message: englishT('canvas:mapRequests.invalidOperation') })
  return runMapOperation(workspaceId, humanMapCaller(), operation as never, args as never, { announceOpen: false, forDisplay: true })
}

/** Open the map in `folder`: its id, or the refused operation. */
export async function mapOpen(workspaceId: string, folder: unknown) {
  if (typeof folder !== 'string') return { ok: false, code: 'bad-args', message: englishT('canvas:mapRequests.folderRequired') }
  const result = await runMapOperation(workspaceId, humanMapCaller(), 'open', { path: folder }, { announceOpen: false, forDisplay: true })
  return result.ok && 'map' in result && result.map ? { mapId: result.map.id } : result
}

export async function mapReadMarks(workspaceId: string, mapId: string) {
  const store = await getWorkspaceMaps(workspaceId)
  return readMarks(store.resolveMap(mapId).folder, humanMapCaller().actor.id)
}

export async function mapMarkRead(workspaceId: string, request: { mapId: string; node: string; index: number }): Promise<void> {
  const store = await getWorkspaceMaps(workspaceId)
  const found = store.resolveMap(request.mapId)
  const node = await found.readNode(request.node)
  if (!node) throw new BoardError('no-such-node', englishT('canvas:mapRequests.nodeMissing'))
  if (!Number.isInteger(request.index) || request.index < 0 || request.index >= node.comments.length) throw new BoardError('bad-args', englishT('canvas:mapRequests.invalidReadMark'))
  await markRead(found.folder, humanMapCaller().actor.id, node.id, request.index)
  await publishMapState(store, found.read().map.id)
}

export async function mapDismissHandoff(workspaceId: string, request: { mapId: string; cursor: string }): Promise<void> {
  const store = await getWorkspaceMaps(workspaceId)
  const found = store.resolveMap(request.mapId)
  await dismissHandoff(found.folder, humanMapCaller().actor.id, request.cursor, entry => found.appendEvent(entry))
}
