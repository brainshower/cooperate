import { englishT } from '../../shared/i18n'
// Wires Phase 12.2's worker resource rules (workerResources.ts) to Cate's live
// stores. Every entry point is best-effort around the store it cannot open: a
// workspace without maps still lists and transfers its boards.
import type { BoardCaller } from '../../shared/boards'
import log from '../logger'
import { grantSpawnerOnCreate, listAgentResources, transferWorkerResources, type WorkerResourceDeps } from './workerResources'

async function liveDeps(workspaceId: string): Promise<WorkerResourceDeps> {
  const [{ actorStore }, { voiceActors }, { getWorkspaceBoards, humanBoardCaller }, { getWorkspaceMaps }] = await Promise.all([
    import('../actorStore'), import('../voice/voiceActors'), import('../boards/boardService'), import('../maps/mapService'),
  ])
  const [boards, maps] = await Promise.all([
    getWorkspaceBoards(workspaceId).catch(error => { log.warn('[worker-resources] boards unavailable', error); return undefined }),
    getWorkspaceMaps(workspaceId).catch(error => { log.warn('[worker-resources] maps unavailable', error); return undefined }),
  ])
  return { boards, maps, getActor: id => actorStore.getActor(id), isVoice: id => voiceActors.has(id), human: humanBoardCaller }
}

/** R6: `cate.board.resources`, which the board and map prompt sections call each turn. */
export async function agentResourceList(workspaceId: string, caller: BoardCaller) {
  try { return await listAgentResources(await liveDeps(workspaceId), caller.actor.id) }
  catch (error) {
    log.warn('[worker-resources] list failed', error)
    return { ok: false as const, code: 'internal-error', message: englishT('agent:workerResources.listFailed') }
  }
}

/** R2: called after a successful board or map create. */
export async function grantSpawnerAfterCreate(workspaceId: string, kind: 'board' | 'map', id: string, creatorId: string): Promise<void> {
  try { await grantSpawnerOnCreate(await liveDeps(workspaceId), kind, id, creatorId) }
  catch (error) { log.error('[worker-resources] could not give the spawner access', kind, id, error) }
}

/** R3: called when a worker finishes, whatever its outcome. */
export async function transferFinishedWorkerResources(workspaceId: string, workerId: string) {
  try { return await transferWorkerResources(await liveDeps(workspaceId), workerId) }
  catch (error) { log.error('[worker-resources] ownership transfer failed', workerId, error); return undefined }
}
