import type { BoardCaller } from '../../shared/boards'
import type { Interrupt } from '../../shared/types'
import type { CreateInterruptInput, InterruptStore } from '../interrupts/interruptStore'
import type { WorkspaceBoardStore } from './boardRegistry'
import { BoardError } from './errors'
import { t, englishT } from '../../shared/i18n'
import { readHistory } from './history'
import { acceptJoin, declineJoin, recordInterruptRaised, recordInterruptResolved } from './boardOps'

/** Stalled records retain their timeline links without treating observation as activity.
 * Durable card updates follow the same operation path as every other writer. */
export function connectBoardInterrupts(authority: InterruptStore, options: {
  workspace: (id: string) => Promise<WorkspaceBoardStore>
  human: () => BoardCaller
  logger: Pick<Console, 'error'>
}) {
  let pending = Promise.resolve()
  const unsubscribe = authority.subscribe((record, event) => {
    if (event !== 'created' && event !== 'resolved') return
    // REQ-044: map joins share the authority but never enter board storage.
    if (!record.sourceCard && !(event === 'resolved' && record.reason === 'join-request' && 'boardId' in record.payload)) return
    const work = pending.catch(() => undefined).then(async () => {
      const store = await options.workspace(record.workspaceId)
      if (event === 'created' && record.sourceCard) {
        await recordInterruptRaised({ actor: record.actor, sessionKey: `interrupt:${record.id}` }, store,
          { cardId: record.sourceCard, interruptId: record.id, text: interruptText(record).split(/\r?\n/, 1)[0], observation: record.reason === 'stalled' })
      }
      if (event === 'resolved' || record.state !== 'pending') {
        if (record.reason === 'join-request' && 'boardId' in record.payload && typeof record.payload.boardId === 'string') {
          const args = { board: record.payload.boardId, actor: record.actor.id, interruptId: record.id }
          if (record.resolution === 'accept' && !record.joinApproval?.applied) {
            await acceptJoin(options.human(), store, args)
            authority.prepareJoinApproval(record.id, record.answeredBy ?? 'human:process', true)
          }
          if (record.resolution === 'decline') await declineJoin(options.human(), store, args)
        }
        if (record.sourceCard) await recordInterruptResolved(options.human(), store,
          { cardId: record.sourceCard, interruptId: record.id, resolution: record.resolution ?? record.state, observation: record.reason === 'stalled', clearsEscalation: clearsEscalation(record) })
      }
    })
    // Keep the queue live after a failed disk write, while exposing the failure
    // to the front door awaiting this particular operation.
    pending = work
    void work.catch(error => options.logger.error('Could not update board interrupt history', error))
  })
  return { async flush() {
    const work = pending
    try { await work } finally { if (pending === work) pending = Promise.resolve() }
  }, dispose: unsubscribe }
}

export function validateSourceCard(input: CreateInterruptInput, cardId: string, store?: WorkspaceBoardStore): void {
  if (!store) throw new BoardError('no-such-card', { key: 'boards:errors.notFound.card' })
  const snapshot = store.resolveCard(cardId).read()
  const board = snapshot.board
  if (input.actor.kind !== 'human' && board.owner !== input.actor.id && !board.participants.includes(input.actor.id)) {
    throw new BoardError(board.visibility === 'private' ? 'no-such-card' : 'not-participant', englishT('boards:questionLinks.joinFirst'))
  }
  if (board.archived_at || snapshot.cards.find(card => card.id === cardId)?.archived_at) throw new BoardError('bad-args', englishT('boards:questionLinks.restoreFirst'))
}

export function inferSourceCard(input: CreateInterruptInput, store?: WorkspaceBoardStore): string | undefined {
  const cards = (store?.findAssignedCards(input.actor.id) ?? []).filter(card => {
    try { validateSourceCard(input, card.id, store); return true } catch (error) {
      if (error instanceof BoardError) return false
      throw error
    }
  })
  return cards.length === 1 ? cards[0].id : undefined
}
/** GAP-046: only the human's Clear resolves an escalated card; a restart cancellation leaves it blocked. */
function clearsEscalation(record: Interrupt): boolean {
  return record.reason === 'escalate' && record.state === 'cancelled' && record.cancelledBy === 'human'
}
export function interruptText(record: Interrupt): string {
  if (record.narrative) return record.narrative
  if ('questions' in record.payload) return record.payload.questions.map(question => question.text).join('\n')
  if ('message' in record.payload) return record.payload.message
  if ('site' in record.payload) return t('boards:card.interruptComment.login', { site: record.payload.site })
  if ('boardName' in record.payload) return t('boards:card.interruptComment.joinBoard', { board: record.payload.boardName })
  if ('escalation' in record.payload) return record.payload.escalation.summary
  return record.reason
}

/** Restart cancellation is persisted before workspaces reopen. Complete only
 * missing resolution history, retaining links and avoiding duplicate events. */
export async function reconcileResolvedCardInterrupts(store: WorkspaceBoardStore, records: Interrupt[], human: BoardCaller): Promise<void> {
  for (const board of store.list()) {
    const history = await readHistory(board.folder)
    const resolved = new Set(history.filter(event => event.action === 'interrupt-resolved').map(event => event.interrupt))
    for (const record of records) {
      if (record.workspaceId !== store.workspaceId || record.state === 'pending' || !record.sourceCard || resolved.has(record.id)) continue
      const card = board.read().cards.find(candidate => candidate.id === record.sourceCard)
      if (!card?.linked_interrupts.includes(record.id)) continue
      await recordInterruptResolved(human, store, { cardId: card.id, interruptId: record.id, resolution: record.resolution ?? record.state, observation: record.reason === 'stalled', clearsEscalation: clearsEscalation(record) })
      resolved.add(record.id)
    }
  }
}
