import { reconcileCommentReplies, generatedCommentIndexes, clearResourceReplies } from '../nodes/commentReplies'
import { handoffState } from '../nodes/changes'
import { readHistory } from './history'
import { releaseDependencies, informArrival, clearHandoffArrival } from '../nodes/handoffRuntime'
import type { BoardCaller, BoardOperation, BoardOperationMap } from '../../shared/boards'
import type { BoardStatePayload } from '../../shared/boardBridge'
import { resolveReference } from '../nodes/resolve'
import { HUMAN_PROCESS_SESSION_KEY, isActorId } from '../../shared/actorIds'
import { BOARD_OPENED, BOARD_STATE } from '../../shared/ipc-channels'
import { localFolderOf } from '../workspaceFolder'
import type { BoardStore } from './boardStore'
import { actorStore } from '../actorStore'
import { getWorkspaceInfo } from '../workspaceManager'
import { broadcastToAll, getWindow, sendToWindow } from '../windowRegistry'
import { closeWindowPanel, getWindowPanels } from '../windowPanels'
import { getWorkspaceLockStore } from '../locks/lockStore'
import log from '../logger'
import { createWorkspaceBoardStore, type WorkspaceBoardStore } from './boardRegistry'
import { acceptJoin, canRead, executeBoardOperation, gate, resolveBoardFor, validateBoardOperation } from './boardOps'
import type { Interrupt } from '../../shared/types'
import { reconcileJoinApprovals } from '../interrupts/participation'
import { BoardError, failureOf } from './errors'
import { hasWorkerRun } from '../agents/workerResults'
import { releaseEndedActorCards } from '../agents/workerDisposition'
import { templates } from './templates'
import { t, englishT } from '../../shared/i18n'
import { reconcileResolvedCardInterrupts } from './boardInterrupts'
import { getInterruptStore, flushBoardInterrupts, notifyParticipationResult } from '../interrupts/ipcInterrupts'

import { isActorWorking } from '../agents/actorWorking'
import { transferWorkerResources } from '../agents/workerResources'
import { voiceActors } from '../voice/voiceActors'
import { observeStalled, stalledIdleMinutes } from './stalled'
import { agentOpenSent } from '../workspaceModel/agentDrawing'
import { openViewerInLayout, windowShowingWorkspace } from '../workspaceModel/viewerOpen'

const stalledObservers = new Map<string, ReturnType<typeof observeStalled>>()
const stores = new Map<string, Promise<WorkspaceBoardStore>>()
const loadedStores = new Map<string, WorkspaceBoardStore>()

const pendingDispositions = new Map<WorkspaceBoardStore, Set<Promise<unknown>>>()
let observingActorEnds = false
function observeActorEnds() {
  if (observingActorEnds) return
  observingActorEnds = true
  actorStore.onActorEnded(actor => {
    if (hasWorkerRun(actor.id)) return
    // Phase 12.2 R3: a worker that ended outside a worker run still hands its
    // boards and maps to its spawner.
    if (actor.parentActorId) for (const store of loadedStores.values()) {
      void import('../agents/workerResourcesRuntime').then(({ transferFinishedWorkerResources }) => transferFinishedWorkerResources(store.workspaceId, actor.id))
    }
    for (const store of loadedStores.values()) {
      const pending = pendingDispositions.get(store) ?? new Set<Promise<unknown>>()
      pendingDispositions.set(store, pending)
      const work = releaseEndedActorCards(store.list(), [actor], getWindowPanels().filter(panel => panel.workspaceId === store.workspaceId))
        .catch(error => log.error('[boards] ended actor disposition failed', error))
      pending.add(work)
      void work.finally(() => pending.delete(work))
    }
  })
}

export function humanBoardCaller(): BoardCaller {
  const actor = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  if (!actor) throw new BoardError('no-actor', englishT('boards:service.humanUnknown'))
  return { actor, sessionKey: HUMAN_PROCESS_SESSION_KEY }
}
export async function reconcileBoardReplies(store: WorkspaceBoardStore, board: ReturnType<WorkspaceBoardStore['resolveBoard']>): Promise<void> {
  await reconcileCommentReplies({ workspaceId: store.workspaceId, kind: 'board', resourceId: board.read().board.id,
      folder: board.folder, human: humanBoardCaller().actor.id, authority: getInterruptStore(), actor: id => actorStore.getActor(id),
      load: async () => {
        const history = await readHistory(board.folder, {})
        return Promise.all(board.read().cards.map(async card => ({ ...await board.readCard(card.id), generated: generatedCommentIndexes(history, card.id) })))
      } })
}
export async function boardState(store: WorkspaceBoardStore): Promise<BoardStatePayload> {
  return { workspaceId: store.workspaceId, boards: await Promise.all(store.list().map(async board => {
    const snapshot = store.snapshot(board.read().board.id)
    snapshot.history = await readHistory(board.folder, {})
    await reconcileBoardReplies(store, board)
    for (const { column, cards } of snapshot.columns) for (const card of cards) {
      const actor = card.assignee ? actorStore.getActor(card.assignee) : undefined
      card.stalledIdleMinutes = stalledIdleMinutes(card, column.terminal, snapshot.board.stalled_after_minutes, !!actor && isActorWorking(actor, store.workspaceId), Date.now())
    }
    snapshot.handoff = await handoffState(board.folder, snapshot.board.owner, humanBoardCaller().actor.id, [...snapshot.columns.flatMap(column => column.cards), ...snapshot.archived])
    return snapshot
  })),
    actors: actorStore.listActors(), humanActorId: humanBoardCaller().actor.id, templates: Object.entries(templates).map(([id, template]) => ({ id, name: t(template.nameKey) })) }
}
const stateListeners = new Set<(state: BoardStatePayload) => void>()
/** Told of every workspace's new board state as this app's windows are (the screens joined to it: boardsServed.ts). */
export function subscribeBoardStates(listener: (state: BoardStatePayload) => void): () => void {
  stateListeners.add(listener)
  return () => { stateListeners.delete(listener) }
}
function sendBoardState(state: BoardStatePayload): void {
  broadcastToAll(BOARD_STATE, state)
  for (const listener of stateListeners) {
    try { listener(state) } catch (error) { log.warn('[boards] a board state listener failed', error) }
  }
}
export function publishBoardState(store: WorkspaceBoardStore): void {
  void boardState(store).then(sendBoardState).catch(error => log.error('Could not publish board state', error))
}
export async function applyBoardJoinApproval(record: Interrupt, store?: WorkspaceBoardStore): Promise<void> {
  if (!('boardId' in record.payload) || !record.payload.boardId) throw new Error(englishT('boards:service.participationTargetUnavailable'))
  store ??= await getWorkspaceBoards(record.workspaceId)
  await acceptJoin(humanBoardCaller(), store, { board: record.payload.boardId, actor: record.actor.id, interruptId: record.id })
}
export async function validateBoardJoinApproval(record: Interrupt, store?: WorkspaceBoardStore): Promise<void> {
  if (!('boardId' in record.payload) || !record.payload.boardId) throw new Error(englishT('boards:service.participationTargetUnavailable'))
  store ??= await getWorkspaceBoards(record.workspaceId)
  if (store.resolveBoard(record.payload.boardId).read().board.archived_at) throw new Error(englishT('boards:service.archived'))
}
export async function publishBoardJoinApproval(record: Interrupt, store?: WorkspaceBoardStore): Promise<void> {
  sendBoardState(await boardState(store ?? await getWorkspaceBoards(record.workspaceId)))
}
export async function hasBoardJoinMembership(record: Interrupt): Promise<boolean> {
  if (!('boardId' in record.payload) || !record.payload.boardId) return false
  const store = await getWorkspaceBoards(record.workspaceId)
  try { return store.resolveBoard(record.payload.boardId).read().board.participants.includes(record.actor.id) }
  catch (error) { if (error instanceof BoardError && error.code === 'no-such-board') return false; throw error }
}
export function getWorkspaceBoards(workspaceId: string): Promise<WorkspaceBoardStore> {
  observeActorEnds()
  const existing = stores.get(workspaceId)
  if (existing) return existing
  const pending = (async () => {
    const workspace = getWorkspaceInfo(workspaceId)
    if (!workspace?.rootPath) throw new BoardError('bad-args', { key: 'boards:errors.board.noProjectFolder' })
    // A joined workspace's boards are its server's (ipcBoards.ts asks it first); WSL has none yet.
    const workspacePath = localFolderOf(workspace.rootPath)
    if (!workspacePath) throw new BoardError('bad-args', { key: 'boards:errors.board.localOnly' })
    const store = createWorkspaceBoardStore({ workspaceId, workspacePath,
      locks: getWorkspaceLockStore(workspaceId), logger: log,
      resolveActor(reference) {
        if (isActorId(reference)) return actorStore.getActor(reference)
        const records = actorStore.listActors().map(actor => ({ ...actor, title: actor.displayName, path: actor.displayName }))
        try { return resolveReference(reference, records, 'actor', /^(?:agent|cate-agent|human):/) }
        catch (error) { if (error instanceof BoardError && error.code === 'no-such-actor') return undefined; throw error }
      },
      async requestJoin(caller, board, narrative) {
        const authority = getInterruptStore()
        const existing = authority.listPending().find(record => record.workspaceId === workspaceId
          && record.actor.id === caller.actor.id && record.reason === 'join-request'
          && 'boardId' in record.payload && record.payload.boardId === board.id)
        if (existing) return { interruptId: existing.id, existing: true }
        const actor = actorStore.getActor(caller.actor.id)
        if (!actor) throw new BoardError('no-actor', englishT('boards:service.actorUnknown'))
        const record = authority.create({ actor, workspaceId, source: caller.sessionKey.startsWith('cate-agent:') ? 'ask_user' : 'cate-ask',
          reason: 'join-request', narrative, payload: { boardId: board.id, boardName: board.name },
          affordances: { accept: true, decline: true, cancel: true } })
        return { interruptId: record.id }
      },
    })
    store.handoff = releaseDependencies(workspaceId)
    store.subscribe(() => publishBoardState(store))
    try { await store.load() } catch (error) { await store.close(); throw error }
    loadedStores.set(workspaceId, store)
    void reconcileJoinApprovals(getInterruptStore(), workspaceId, record => applyBoardJoinApproval(record, store), 'board', {
      validate: record => validateBoardJoinApproval(record, store), publish: record => publishBoardJoinApproval(record, store),
      notify: record => notifyParticipationResult(record), onError: error => log.error('Could not recover board participation approval', error),
    })
    for (const actor of actorStore.listActors()) {
      if (hasWorkerRun(actor.id)) continue
      try { await releaseEndedActorCards(store.list(), [actor]) }
      catch (error) { log.error('[boards] ended actor sweep failed', actor.id, error) }
      // Phase 12.2 R3: no board stays owned by a worker that has finished.
      if (actor.kind === 'agent' && actor.endedAt && actor.parentActorId) {
        try { await transferWorkerResources({ boards: store, getActor: id => actorStore.getActor(id), isVoice: id => voiceActors.has(id), human: humanBoardCaller }, actor.id) }
        catch (error) { log.error('[boards] ended worker ownership sweep failed', actor.id, error) }
      }
    }
    try {
      await reconcileResolvedCardInterrupts(store, getInterruptStore().list(), humanBoardCaller())
    } catch (error) {
      loadedStores.delete(workspaceId); await store.close(); throw error
    }
    stalledObservers.set(workspaceId, observeStalled({ store, actor: id => actorStore.getActor(id), isWorking: isActorWorking,
      interrupts: getInterruptStore(), publish: () => publishBoardState(store) }))
    store.subscribeLifecycle((boardId, kind) => {
      if (kind === 'deleted') clearResourceReplies(getInterruptStore(), workspaceId, 'board', boardId)
      for (const panel of getWindowPanels()) if (panel.workspaceId === workspaceId && 'boardId' in panel && panel.boardId === boardId) closeWindowPanel(panel.panelId)
      publishBoardState(store)
    })
    return store
  })()
  stores.set(workspaceId, pending)
  void pending.catch(() => { if (stores.get(workspaceId) === pending) stores.delete(workspaceId) })
  return pending
}
/** Unread activity notices are not requests for help. They are produced for
 * ordinary card moves, including the final move into Done. */
export function temporaryBoardBusy(workspaceId: string, board: BoardStore, owner: string): boolean {
  const { board: config, cards } = board.read()
  if (config.participants.some(id => {
    if (id === owner) return false
    const worker = actorStore.getActor(id)
    return !worker || isActorWorking(worker, workspaceId) || (!!worker.parentActorId && !worker.endedAt && !worker.outcome)
  })) return true
  return getInterruptStore().listAllPending().some(record => record.workspaceId === workspaceId && record.reason !== 'inform'
    && (cards.some(card => card.id === record.sourceCard || card.linked_interrupts.includes(record.id))
      || ('boardId' in record.payload && record.payload.boardId === config.id)))
}

export function loadedWorkspaceBoards(workspaceId: string): WorkspaceBoardStore | undefined { return loadedStores.get(workspaceId) }
export async function closeWorkspaceBoards(workspaceId: string): Promise<void> {
  stalledObservers.get(workspaceId)?.dispose(); stalledObservers.delete(workspaceId)
  const pending = stores.get(workspaceId)
  stores.delete(workspaceId); loadedStores.delete(workspaceId)
  if (pending) { const store = await pending; stalledObservers.get(workspaceId)?.dispose(); stalledObservers.delete(workspaceId); loadedStores.delete(workspaceId); await Promise.all(pendingDispositions.get(store) ?? []); pendingDispositions.delete(store); await store.close() }
}
export function announceBoardOpened(workspaceId: string, boardId: string, caller?: { actorId?: string; panelId?: string }): void {
  const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId)
  const existing = panels.find(panel => panel.type === 'kanban' && panel.boardId === boardId)
  // Artifacts REQ-008.3: an agent-opened board lands beside the agent's chat.
  const origin = panels.find(panel => panel.panelId === caller?.panelId)
  const window = (existing ? getWindow(existing.ownerWindowId) : undefined) ?? (origin ? getWindow(origin.ownerWindowId) : undefined) ?? windowShowingWorkspace(workspaceId)
  if (!window) {
    // No window shows the workspace: the board goes into its layout, for every screen showing it (Remote Works Like Local REQ-001).
    void openViewerInLayout(workspaceId, { type: 'kanban', boardId }, caller?.actorId ? { creatorActorId: caller.actorId } : {})
      .catch(error => log.warn('[boards] could not open a board with no window showing the workspace: %O', error))
    return
  }
  // Drawn as the agent's work: a joined screen in control would refuse the window's own change.
  agentOpenSent(window.webContents.id)
  sendToWindow(window.id, BOARD_OPENED, { workspaceId, boardId, ...(caller?.actorId ? { actorId: caller.actorId } : {}), ...(origin ? { panelId: origin.panelId } : {}) })
}
export async function runBoardOperation<K extends BoardOperation>(workspaceId: string, caller: BoardCaller, operation: K, args: BoardOperationMap[K], options: { announceOpen?: boolean; forDisplay?: boolean; recordAccess?: (value: { id: string; name: string }) => void; originPanelId?: string } = {}) {
  try {
    const store = await getWorkspaceBoards(workspaceId)
    // Resolve and authorize the addressed board before exposing a live access.
    // The operation retains its own gate for state that may change while waiting.
    if (options.recordAccess && !['create', 'open', 'list', 'join'].includes(operation)) {
      validateBoardOperation(operation, args)
      const input = args as Record<string, unknown>
      const cardReference = typeof input.card === 'string' ? input.card : Array.isArray(input.cards) ? input.cards[0] as string : undefined
      const card = cardReference ? (/^crd_[0-9a-f]{6}$/.test(cardReference)
        ? cardReference : store.resolveCardRecord(cardReference, board => canRead(caller, board)).id) : undefined
      const found = card ? store.resolveCard(card) : typeof input.board === 'string'
        ? resolveBoardFor(caller, store, input.board) : undefined
      if (found) {
        const record = card ? found.read().cards.find(value => value.id === card) : undefined
        const verb = ['show', 'readCard', 'history', 'changes'].includes(operation) ? 'read' : operation
        gate(caller, found, verb, record, operation === 'deleteBoard' || operation === 'settings' && input.unarchive === true, store)
        if (operation === 'add' && input.assign) gate(caller, found, 'assign', undefined, false, store)
        if (operation === 'link' || operation === 'unlink') {
          const otherReference = typeof input.blocks === 'string' ? input.blocks : input.waitsFor
          if (typeof otherReference === 'string') {
            const otherId = /^crd_[0-9a-f]{6}$/.test(otherReference) ? otherReference
              : store.resolveCardRecord(otherReference, board => canRead(caller, board)).id
            const other = store.resolveCard(otherId)
            gate(caller, other, 'read', other.read().cards.find(value => value.id === otherId), false, store)
          }
        }
        if (operation === 'move' && Array.isArray(input.cards)) {
          for (const reference of input.cards as string[]) {
            const id = store.resolveCardRecord(reference, board => canRead(caller, board)).id
            const other = store.resolveCard(id)
            if (other !== found) throw new BoardError('bad-args', englishT('boards:service.groupMoveSameBoard'))
            gate(caller, found, 'move', found.read().cards.find(value => value.id === id), false, store)
          }
        }
        options.recordAccess(store.record(found))
      }
    }
    const result = await executeBoardOperation(caller, store, operation, args, { forDisplay: options.forDisplay })
    await flushBoardInterrupts()
    // Phase 12.2 R2: a worker's new board is shared with its spawner at once.
    const created = operation === 'create' && result && typeof result === 'object' && 'board' in result ? result.board as { id?: string; owner?: string; created_by?: string } | undefined : undefined
    if (created?.id && caller.actor.kind === 'agent' && created.created_by === caller.actor.id && created.owner === caller.actor.id) {
      const { grantSpawnerAfterCreate } = await import('../agents/workerResourcesRuntime')
      await grantSpawnerAfterCreate(workspaceId, 'board', created.id, caller.actor.id)
    }
    if (result && typeof result === 'object' && 'board' in result && result.board && typeof result.board === 'object' && 'id' in result.board && typeof result.board.id === 'string') {
      publishBoardState(store)
      if (operation === 'seen' && caller.actor.kind === 'human') await clearHandoffArrival(workspaceId, 'board', result.board.id, (args as { id: string }).id)
      if (caller.actor.kind !== 'human' && !['release', 'seen', 'create', 'open'].includes(operation)) {
        const found = store.resolveBoard(result.board.id)
        await informArrival(workspaceId, 'board', found.folder, store.record(found), caller.actor.id)
      }
    }
    if (result && typeof result === 'object' && 'board' in result && result.board && typeof result.board === 'object' && 'id' in result.board
      && typeof result.board.id === 'string' && (operation === 'create' || operation === 'open')) {
      publishBoardState(store)
      if (options.announceOpen !== false) announceBoardOpened(workspaceId, result.board.id, { actorId: caller.actor.id, panelId: options.originPanelId })
    }
    return result
  } catch (error) {
    if (error instanceof BoardError) return failureOf(error, options.forDisplay)
    throw error
  }
}
