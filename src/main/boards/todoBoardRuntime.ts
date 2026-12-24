// Wires the to-do board resolver (Phase 12 D5–D8) to Cate's live stores.
import type { BoardCaller } from '../../shared/boards'
import { actorStore } from '../actorStore'
import { getWorkspaceLockStore } from '../locks/lockStore'
import { voiceActors } from '../voice/voiceActors'
import { getWindowPanels } from '../windowPanels'
import { BoardError, failureOf } from './errors'
import { getWorkspaceBoards, humanBoardCaller, runBoardOperation } from './boardService'
import { resolveTodoBoard } from './todoBoard'

export async function resolveWorkspaceTodoBoard(workspaceId: string, caller: BoardCaller, options: { create: boolean; originPanelId?: string }) {
  try {
    const store = await getWorkspaceBoards(workspaceId)
    return await resolveTodoBoard(caller, options, {
      store,
      getActor: id => actorStore.getActor(id),
      updateActor: (id, metadata) => { actorStore.updateMetadata(id, metadata) },
      isVoice: id => voiceActors.has(id),
      human: humanBoardCaller,
      create: (creator, args) => runBoardOperation(workspaceId, creator, 'create', args, { originPanelId: options.originPanelId }),
      humanHeldPanel(boardId) {
        const locks = getWorkspaceLockStore(workspaceId)
        return getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.type === 'kanban' && panel.boardId === boardId
          && locks.list({ resource: `panel:${panel.panelId}` }).some(lock => actorStore.getActor(lock.holderActorId)?.kind === 'human'))?.panelId
      },
    })
  } catch (error) {
    if (error instanceof BoardError) return failureOf(error)
    throw error
  }
}
