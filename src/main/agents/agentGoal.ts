import type { Actor, ActorMetadata } from '../../shared/types'

export interface GoalChange {
  actorId: string; from: string | null; to: string
  by: { kind: 'agent' | 'human'; actorId?: string }; at: string
}
const refused = (code: string, message: string): never => { throw Object.assign(new Error(message), { code }) }
export function createAgentGoalService(store: {
  getActor(id: string): Actor | undefined
  updateMetadata(id: string, metadata: ActorMetadata): Actor
}) {
  const listeners = new Set<(record: GoalChange) => void>()
  // A person may rename any chat, however old; agents may only change live ones.
  function set(actorId: string, raw: unknown, by: GoalChange['by'], allowEnded = false) {
    const goal = typeof raw === 'string' ? raw.trim() : ''
    if (!goal || [...goal].length > 110) refused('invalid-goal', 'A goal must be 1–110 characters.')
    const actor = store.getActor(actorId)
    if (!actor) return refused('unknown-actor', 'Unknown actor')
    if (actor.endedAt && !allowEnded) refused('closed', 'This agent is closed.')
    const previous = actor.goal ?? null
    const at = new Date().toISOString()
    store.updateMetadata(actorId, { goal, goalSetAt: at })
    for (const listener of listeners) listener({ actorId, from: previous, to: goal, by, at })
    return { ok: true as const, previous }
  }
  return {
    subscribe(listener: (record: GoalChange) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setByHuman: (actorId: string, goal: unknown) => set(actorId, goal, { kind: 'human' }, true),
    setByAgent(caller: Actor, goal: unknown, targetId?: string) {
      if (targetId === undefined && caller.parentActorId) refused('own-goal-forbidden', "A sub-agent's goal is set by the agent that spawned it.")
      if (targetId !== undefined && store.getActor(targetId)?.parentActorId !== caller.id) refused('not-direct-sub-agent', 'This actor is not your direct sub-agent.')
      if (caller.kind !== 'agent' || !(caller.host === 'pi' || caller.id.startsWith('cate-agent:'))) refused('not-direct-sub-agent', 'Only a Pi agent may set agent goals.')
      return set(targetId ?? caller.id, goal, { kind: 'agent', actorId: caller.id })
    },
  }
}
