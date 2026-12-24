import type { ChatEvent, CloseCause } from '../../shared/chatEvents'
import type { Actor, WorkerOutcome } from '../../shared/types'
import type { GoalChange } from './agentGoal'
import { actorStore } from '../actorStore'
import { codingManager } from '../../agent/main/codingManager'

export const closedOutcome = (outcome?: WorkerOutcome) => outcome === 'aborted' ? 'stopped' : outcome === 'escalate' ? 'escalated' : outcome === 'handoff' ? 'handed-off' : outcome ?? 'incomplete'
export function goalChatEvents(record: GoalChange, actor: Actor, by?: Actor): Array<{ actorId: string; event: Extract<ChatEvent, { kind: 'goal' }> }> {
  // `who` is what the card renders from. `name` keeps its English words beside
  // it: saved session files and older readers hold nothing else.
  const other = record.by.kind === 'human' || record.by.actorId === actor.id ? undefined : by?.displayName
  const named: { name: string; who?: 'you' | 'agent' } = record.by.kind === 'human' ? { name: 'you', who: 'you' } : other == null ? { name: 'the agent', who: 'agent' } : { name: other }
  const event: Extract<ChatEvent, { kind: 'goal' }> = { kind: 'goal', ...record, by: { ...record.by, ...named } }
  const events = [{ actorId: actor.id, event }]
  if (record.from !== null && actor.parentActorId === record.by.actorId) events.push({ actorId: actor.parentActorId!, event: { ...event, subject: actor.displayName } })
  return events
}
export async function recordGoalChange(record: GoalChange) {
  const actor = actorStore.getActor(record.actorId)
  if (!actor || actor.host === 'terminal') return
  for (const item of goalChatEvents(record, actor, record.by.actorId ? actorStore.getActor(record.by.actorId) : undefined)) {
    await codingManager.appendActorChatEvent(item.actorId, item.event)
  }
}

/** `how` is the English wording; `cause` is what the card renders from. */
export async function recordClose(actor: Actor, how: string, cause?: CloseCause) {
  if (!actorStore.getActor(actor.id)) return
  const parent = actor.parentActorId && actorStore.getActor(actor.parentActorId)
  if (!parent || parent.kind !== 'agent' || parent.host === 'terminal') return
  await codingManager.appendActorChatEvent(parent.id, { kind: 'close', at: new Date().toISOString(), actorId: actor.id, name: actor.displayName, how, ...(cause ? { cause } : {}) })
}
