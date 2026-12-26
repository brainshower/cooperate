// The finish cleanup's wiring (finishCleanup.ts): the workspace's panels and boards, and opens
// and closes made as the finishing agent through its own call's scope.
import type { Actor, WorkerOutcome } from '../../shared/types'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
import { closeScratchPanels, type FinishCleanup, type FinishDeps } from './finishCleanup'

export async function finishDepsFor(scope: InvokeScope, actor: Actor): Promise<FinishDeps> {
  // Modules, not their members: each is read when used.
  const [access, handlers, boards, actors] = await Promise.all([
    import('../extensions/panelAccess'), import('../extensions/extensionHostHandlers'), import('../boards/boardService'), import('../actorStore'),
  ])
  const { actorStore } = actors
  const workspaceId = scope.workspaceId
  const panels = () => access.knownPanels().filter(panel => panel.workspaceId === workspaceId)
  const earlier = () => actorStore.getActor(actor.id)?.deliverablePanelIds ?? []
  return {
    panels,
    matches: reference => access.visiblePanelMatches(workspaceId, actor, reference),
    // A written document opens rendered: that is what the person reads.
    open: path => handlers.dispatchCateInvoke(scope, 'cate.editor.openFile', { path, ...(/\.mdx?$/i.test(path) ? { preview: true } : {}) }),
    async board(boardId) {
      const board = (await boards.getWorkspaceBoards(workspaceId)).list().find(candidate => candidate.read().board.id === boardId)
      if (!board) return undefined
      const { unfinishedBoard } = await import('../boards/boardOps')
      const state = board.read()
      const config = state.board
      return {
        own: config.owner === actor.id || config.created_by === actor.id || actorStore.getActor(actor.id)?.todoBoardId === boardId,
        ...(config.temporary === false ? { retained: true } : {}),
        unfinished: unfinishedBoard(state) || (config.temporary === true && boards.temporaryBoardBusy(workspaceId, board, actor.id)),
      }
    },
    async finishBoards(delivered, protectedBoards) {
      const store = boards.loadedWorkspaceBoards(workspaceId)
      if (!store || !scope.actorSessionKey) return
      const { finishTemporaryBoard } = await import('../boards/boardOps')
      for (const board of store.list()) {
        const config = board.read().board
        if (!config.temporary || config.archived_at) continue
        const deliver = delivered.has(config.id)
        if (!deliver && (protectedBoards.has(config.id) || config.created_by !== actor.id)) continue
        try {
          await finishTemporaryBoard({ actor, sessionKey: scope.actorSessionKey }, store, config.id, () =>
            boards.temporaryBoardBusy(workspaceId, board, actor.id) || panels().some(panel => panel.boardId === config.id && panel.creatorActorId !== actor.id), deliver)
        } catch (error) {
          const { default: log } = await import('../logger')
          log.warn('[boards] could not finish temporary board %s: %O', config.id, error)
        }
      }
    },
    // The ordinary close, as the agent: its checks keep the agent's own chat and host, a panel the
    // person took back, a shared panel and a running worker; the journal records the agent.
    async close(panelId) {
      const denied = handlers.authorizeCateInvoke(scope, 'cate.panel.close', { panelId })
      if (denied) return denied
      // A panel the agent opened and nobody claimed closes as `--if-unshared` lets its creator.
      const visible = access.resolvePanelAccess({ workspaceId, actor, checkClaim: scope.checkPanelClaim }, panelId, 'read')
      if (!visible.ok) return visible.error
      return handlers.dispatchCateInvoke(access.withPanelAccessProof(scope, { panelId, action: 'write' }), 'cate.panel.close', { panelId, ifUnshared: true })
    },
    earlierDeliverables: earlier,
    rememberDeliverables(panelIds) {
      const open = new Set(panels().map(panel => panel.panelId))
      const next = [...new Set([...earlier(), ...panelIds])].filter(id => open.has(id))
      actorStore.updateMetadata(actor.id, { deliverablePanelIds: next })
    },
  }
}

/** A worker's `done`, held until it settles: only a run that ends as `done` closes anything. */
const heldWorkerFinishes = new Map<string, { deps: FinishDeps; deliverables: string[] }>()

export function holdWorkerFinish(actorId: string, finish: { deps: FinishDeps; deliverables: string[] }): void {
  heldWorkerFinishes.set(actorId, finish)
}

/** At a worker's settlement: its cleanup when it ended `done`; nothing for any other outcome
 *  (failed, stopped, incomplete, escalated), so the person sees where it stopped. */
export async function settleWorkerFinish(actorId: string, outcome: WorkerOutcome): Promise<FinishCleanup | undefined> {
  const held = heldWorkerFinishes.get(actorId)
  heldWorkerFinishes.delete(actorId)
  if (!held || outcome !== 'done') return undefined
  return closeScratchPanels(held.deps, actorId, held.deliverables)
}
