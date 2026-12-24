import { t, englishT } from '../../shared/i18n'
import type { Actor, WorkerOutcome } from '../../shared/types'
import { toActorTriple } from '../../shared/types'
import type { WorkspaceBoardStore } from '../boards/boardRegistry'
import type { CreateInterruptInput } from '../interrupts/interruptStore'
import { teamError } from './spawn'
import { keptSummary } from './workerResults'

interface EscalationInput { outcome: WorkerOutcome; summary: string; narrative?: string }
export function createWorkerEscalation(deps: {
  actor(id: string): Actor | undefined
  failed?(id: string): boolean
  boards(workspaceId: string): Promise<WorkspaceBoardStore>
  interrupt(input: CreateInterruptInput): unknown
}) {
  return async (actorId: string, workspaceId: string, input: EscalationInput, panelId?: string) => {
    if (input.outcome !== 'escalate' && input.outcome !== 'handoff') return
    const actor = deps.actor(actorId)
    if (!actor) throw teamError('no-such-actor', englishT('agent:workerEscalation.actorMissing'))
    const parent = actor.parentActorId ? deps.actor(actor.parentActorId) : undefined
    const liveParent = parent && !parent.endedAt && parent.kind !== 'human' && !deps.failed?.(parent.id) ? parent : undefined
    const recipient = liveParent?.id ?? 'human'
    const outcome = liveParent ? input.outcome : 'escalate'
    const narrative = (input.narrative?.trim() || input.summary.split(/\r?\n/)[0] || t('context:interrupts.narrative.escalateFallback')).slice(0, 400)
    const store = await deps.boards(workspaceId)
    let source: { cardId: string; boardId: string } | undefined
    for (const board of store.list()) {
      for (const card of board.read().cards.filter(card => card.assignee === actorId && !card.archived_at)) {
        let changed = false
        await board.write(card.id, current => {
          if (current.assignee !== actorId) return current
          changed = true
          const timestamp = new Date(store.clock()).toISOString()
          return { ...current, blocked_on: recipient, last_activity_at: timestamp,
            comments: [...current.comments, { author: actorId, timestamp, text: `${narrative}\n\n${input.summary}` }] }
        }, updated => changed ? [
          { actor: actorId, action: 'comment-added', card: card.id, index: updated.comments.length - 1 },
          { actor: actorId, action: 'escalation-raised', card: card.id, reason: outcome, from: actorId, to: recipient },
          { actor: actorId, action: 'blocked-set', card: card.id, blocked_on: recipient },
        ] : [])
        if (changed) source ??= { cardId: card.id, boardId: board.read().board.id }
      }
    }
    if (liveParent) return
    // Only the actor's explicit return reaches this site; never infer escalation from a peer's result.
    deps.interrupt({ actor: toActorTriple(actor), workspaceId, source: 'worker-return', reason: 'escalate',
      blocking: false, reversibility: 'reversible', affordances: { cancel: true }, narrative,
      ...(panelId ? { surfaceId: panelId, askerPanelId: panelId } : {}),
      ...(source ? { sourceCard: source.cardId } : {}),
      payload: { escalation: { summary: keptSummary(input.summary).summary, fromActorId: actorId, ...source } },
    })
  }
}
export async function escalateWorker(actorId: string, workspaceId: string, input: EscalationInput, panelId?: string) {
  const [{ actorStore }, { getWorkspaceBoards }, { getInterruptStore }, { agentActivity }] = await Promise.all([
    import('../actorStore'), import('../boards/boardService'), import('../interrupts/ipcInterrupts'), import('./agentActivity'),
  ])
  return createWorkerEscalation({ actor: id => actorStore.getActor(id), boards: getWorkspaceBoards,
    failed: id => !!agentActivity.get(id).failed,
    interrupt: request => getInterruptStore().create(request),
  })(actorId, workspaceId, input, panelId)
}
