import type { Actor } from '../../shared/types'
import type { CardSummary } from '../../shared/boards'
import { actorColor } from '../../shared/colors'
import type { WorkspaceBoardStore } from './boardRegistry'
import type { InterruptStore } from '../interrupts/interruptStore'
import { t } from '../../shared/i18n'

export function stalledIdleMinutes(card: CardSummary, terminal: boolean | undefined, threshold: number, working: boolean, now: number): number | undefined {
  const idle = Math.floor((now - Date.parse(card.last_activity_at)) / 60000)
  return !terminal && working && !card.archived_at && idle >= threshold ? idle : undefined
}

/** Episodes track activity independently of the interrupt's lifetime. */
export function observeStalled(options: {
  store: WorkspaceBoardStore
  actor: (id: string) => Actor | undefined
  isWorking: (actor: Actor, workspaceId: string) => boolean
  interrupts: Pick<InterruptStore, 'create' | 'list'>
  publish: () => void
  now?: () => number
}) {
  const now = options.now ?? Date.now
  const episodes = new Map<string, string>()
  function evaluate() {
    const present = new Set<string>()
    const recorded = options.interrupts.list()
    for (const board of options.store.list()) {
      const state = board.read()
      if (state.board.archived_at) continue
      for (const card of state.cards) {
        if (!card.assignee || card.archived_at || state.board.columns.some(column => column.id === card.status && column.terminal)) continue
        const key = `${card.assignee}:${card.id}`
        present.add(key)
        if (episodes.get(key) !== card.last_activity_at) episodes.delete(key)
        try {
          const actor = options.actor(card.assignee)
          const idle = stalledIdleMinutes(card, false, state.board.stalled_after_minutes, !!actor && options.isWorking(actor, options.store.workspaceId), now())
          if (!actor || idle === undefined || episodes.has(key)) continue
          // Recover unchanged episodes after workspace reopen or app restart.
          if (recorded.some(record => record.reason === 'stalled' && record.workspaceId === options.store.workspaceId
            && record.sourceCard === card.id && record.actor.id === card.assignee
            && record.createdAt >= Date.parse(card.last_activity_at))) {
            episodes.set(key, card.last_activity_at)
            continue
          }
          // Reserve before publishing: subscribers may trigger another evaluation.
          episodes.set(key, card.last_activity_at)
          const message = t('boards:card.stalledNotice', { actor: actor.displayName, title: card.title, minutes: idle })
          options.interrupts.create({ actor: { ...actor, color: actorColor(actor) }, workspaceId: options.store.workspaceId,
            source: 'system', reason: 'stalled', blocking: false, affordances: {}, narrative: message, sourceCard: card.id,
            payload: { message, cardId: card.id, boardId: state.board.id, idleMinutes: idle } })
        } catch (error) {
          episodes.delete(key)
          options.store.logger.error('Could not record stalled card', card.id, error)
        }
      }
    }
    for (const key of episodes.keys()) if (!present.has(key)) episodes.delete(key)
  }
  function safelyEvaluate() {
    try { evaluate() } catch (error) { options.store.logger.error('Could not evaluate stalled cards', error) }
    finally { options.publish() }
  }
  const off = options.store.subscribe(safelyEvaluate)
  const timer = setInterval(safelyEvaluate, 30_000)
  timer.unref?.()
  safelyEvaluate()
  return { evaluate: safelyEvaluate, dispose() { off(); clearInterval(timer) } }
}
