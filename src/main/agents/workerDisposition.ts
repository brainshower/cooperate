import { t } from '../../shared/i18n'
import type { Actor, WorkerOutcome, WindowPanelInfo } from '../../shared/types'
import type { SpawnCaller } from '../../shared/teams'
import type { BoardStore } from '../boards/boardStore'
import { readHistory } from '../boards/history'

export function unsharedReason(panel: Pick<WindowPanelInfo, 'panelId' | 'name'>, actorId: string, actors: Actor[], target: (id: string) => string | undefined, locks: Array<{ holderActorId: string }>): string | undefined {
  if (panel.name) return 'named'
  if (actors.some(actor => actor.id !== actorId && !actor.endedAt && target(actor.id) === panel.panelId)) return 'targeted-by-another-actor'
  if (locks.some(lock => lock.holderActorId !== actorId)) return 'locked-by-another-actor'
  return undefined
}

export async function releaseWorkerCards(boards: BoardStore[], actor: Pick<Actor, 'id' | 'displayName'>, outcome: WorkerOutcome, panelsKept: string[], now = Date.now()) {
  // REQ-034's explicit blocked-in-place escalation takes precedence over the
  // generic normal-exit release rule in REQ-038.
  if (outcome === 'escalate' || outcome === 'handoff') return []
  return releaseActorCards(boards, actor, outcome, panelsKept, now)
}

async function releaseActorCards(boards: BoardStore[], actor: Pick<Actor, 'id' | 'displayName'>, outcome: WorkerOutcome, panelsKept: string[], now: number) {
  const cardsReleased: string[] = []
  for (const board of boards) {
    const snapshot = board.read()
    if (!snapshot.cards.some(card => card.assignee === actor.id)) continue
    const history = await readHistory(board)
    for (const card of snapshot.cards) {
      if (card.assignee !== actor.id || snapshot.board.columns.some(column => column.id === card.status && column.terminal)) continue
      const escalation = history.filter(event => event.card === card.id && ['escalation-raised', 'escalation-resolved'].includes(event.action)).at(-1)
      if (card.blocked_on !== null && escalation?.action === 'escalation-raised' && escalation.from === actor.id) continue
      const assignment = history.filter(event => event.card === card.id && event.action === 'card-assigned' && event.to === actor.id).at(-1)
      // Older assignment events used `from` for the previous assignee.
      const origin = assignment?.columnFrom ?? assignment?.from
      const status = snapshot.board.columns.some(column => column.id === origin) ? String(origin) : card.status
      const heldMinutes = Math.max(0, Math.floor((now - Date.parse(assignment?.ts ?? card.last_activity_at)) / 60000))
      const timestamp = new Date(now).toISOString()
      // Stored as the comment's text from here on. `outcome` is the machine value, as in the history event beside it.
      const panels = panelsKept.join(', ')
      const text = panels
        ? t('context:spawn.released.comment', { name: actor.displayName, minutes: heldMinutes, outcome, panels })
        : t('context:spawn.released.commentNoPanels', { name: actor.displayName, minutes: heldMinutes, outcome })
      let released = false
      await board.write(card.id, current => {
        if (current.assignee !== actor.id || snapshot.board.columns.some(column => column.id === current.status && column.terminal)) return current
        released = true
        return { ...current, assignee: null, status, ...(status !== current.status ? { entered_column_at: timestamp } : {}), last_activity_at: timestamp,
          comments: [...current.comments, { author: 'system:cate', timestamp, text }] }
      }, () => released ? [{ actor: actor.id, action: 'worker-exited', card: card.id, outcome, panelsKept, heldMinutes }] : [])
      if (released) cardsReleased.push(card.id)
    }
  }
  return cardsReleased
}

/** Reconcile persisted attribution, including agents absent from the worker-run map. */
export async function releaseEndedActorCards(boards: BoardStore[], actors: Actor[], panels: WindowPanelInfo[] = [], now = Date.now()) {
  const released: string[] = []
  for (const actor of actors) {
    if (actor.kind !== 'agent' || !actor.endedAt) continue
    released.push(...await releaseActorCards(boards, actor, actor.outcome ?? 'failed',
      panels.filter(panel => panel.creatorActorId === actor.id).map(panel => panel.name || panel.panelId), now))
  }
  return released
}

export async function panelUnsharedReason(workspaceId: string, panelId: string, actorId: string, ignoreAutomaticHumanTransfer = false) {
  const [{ getWindowPanels }, { actorStore }, { actorPanelTarget, isAutomaticallyTransferredWorkerHost }, { getWorkspaceLockStore }] = await Promise.all([
    import('../windowPanels'), import('../actorStore'), import('../extensions/extensionHostReverse'), import('../locks/lockStore'),
  ])
  const panel = getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)
  if (!panel) return 'no-such-panel'
  return unsharedReason(panel, actorId, actorStore.listActors(), id => actorPanelTarget(workspaceId, id), getWorkspaceLockStore(workspaceId).list().filter(lock => lock.resource === `panel:${panelId}` && !(ignoreAutomaticHumanTransfer && isAutomaticallyTransferredWorkerHost(workspaceId, panelId))))
}

export async function workerDisposition(run: { caller: SpawnCaller; worker: { actorId: string; displayName: string } }, outcome: WorkerOutcome) {
  const [{ getWorkspaceBoards }, { getWindowPanels }, { settleWorkerFinish }] = await Promise.all([import('../boards/boardService'), import('../windowPanels'), import('./finishCleanupRuntime')])
  // A clean finish closes what the worker opened for its work first (harness review 2026-12-16).
  // A cleanup that fails leaves the panels open; the worker still settles.
  const finished = await settleWorkerFinish(run.worker.actorId, outcome).catch(() => undefined)
  const panels = getWindowPanels().filter(panel => panel.workspaceId === run.caller.workspaceId && panel.creatorActorId === run.worker.actorId)
  const panelsKept = await Promise.all(panels.map(async panel => `${panel.name || panel.panelId} (${await panelUnsharedReason(run.caller.workspaceId, panel.panelId, run.worker.actorId) ?? 'kept-on-exit'})`))
  const cardsReleased = await releaseWorkerCards((await getWorkspaceBoards(run.caller.workspaceId)).list(), { id: run.worker.actorId, displayName: run.worker.displayName }, outcome, panels.map(panel => panel.name || panel.panelId))
  // Phase 12.2 R3: whatever the outcome, the worker's boards and maps pass to its spawner.
  const { transferFinishedWorkerResources } = await import('./workerResourcesRuntime')
  await transferFinishedWorkerResources(run.caller.workspaceId, run.worker.actorId)
  return { cardsReleased, panelsKept, ...(finished ? { panelsClosed: finished.closed, deliverables: finished.deliverables } : {}) }
}

export async function closeTerminatedPanels(caller: SpawnCaller, ended: string[]) {
  const { getWindowPanels, closeWindowPanel } = await import('../windowPanels')
  const kept: string[] = []
  const closed: string[] = []
  for (const panel of getWindowPanels().filter(panel => panel.workspaceId === caller.workspaceId && panel.creatorActorId && ended.includes(panel.creatorActorId))) {
    const reason = await panelUnsharedReason(caller.workspaceId, panel.panelId, panel.creatorActorId!, true)
    if (reason) kept.push(`${panel.name || panel.panelId} (${reason})`)
    else if (!closeWindowPanel(panel.panelId)) kept.push(`${panel.panelId} (close-unavailable)`)
    else closed.push(panel.panelId)
  }
  return kept
}
