import { ACCENT_PALETTE, HUMAN_ACTOR_COLOR } from '../shared/colors'
import type { Actor } from '../shared/types'

/** Pick a persisted palette slot for a new actor. Agents prefer an unused slot,
 * then reuse the slot whose most recent live holder is oldest. */
export function assignActorColor(existingActors: readonly Actor[], kind: Actor['kind']): string {
  if (kind === 'human') return HUMAN_ACTOR_COLOR

  const live = existingActors.filter((actor) => actor.endedAt === undefined)
  const humanMoved = live.some((actor) => actor.kind === 'human' && actor.color !== HUMAN_ACTOR_COLOR)
  const candidates = ACCENT_PALETTE.filter((slot) => (
    slot.workspace !== HUMAN_ACTOR_COLOR || humanMoved
  ))

  const free = candidates.find((slot) => !live.some((actor) => actor.color === slot.workspace))
  if (free) return free.workspace

  return candidates
    .map((slot, index) => ({
      slot,
      index,
      lastUsed: Math.max(...live
        .filter((actor) => actor.color === slot.workspace)
        .map((actor) => Date.parse(actor.createdAt))),
    }))
    .sort((a, b) => a.lastUsed - b.lastUsed || a.index - b.index)[0].slot.workspace
}
