import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import type { Actor } from '../../shared/types'

interface ActorLookup {
  actorForSession(sessionKey: string): Actor | null | undefined
  getActor(id: string): Actor | null | undefined
}

/**
 * The actor a terminal starts as (REQ-008 AC1, BUG-10).
 *
 * A terminal panel records the actor that made it (`creatorActorId`). Each CoOperate
 * mints its own `human:<uuid>`, so a panel made by a person on another computer or in
 * another copy of the app carries a human id this app has never seen. That person is
 * the same person at a different screen: the terminal starts as this app's own human.
 * Agent creators keep their own identity, and an agent this app doesn't know stays
 * refused (null), so an agent terminal never runs as the person.
 */
export function resolveTerminalCaller(callerActorId: string | undefined, store: ActorLookup): Actor | null {
  if (!callerActorId || callerActorId === HUMAN_PROCESS_SESSION_KEY) {
    return store.actorForSession(HUMAN_PROCESS_SESSION_KEY) ?? null
  }
  const known = store.getActor(callerActorId)
  if (known) return known
  if (callerActorId.startsWith('human:')) return store.actorForSession(HUMAN_PROCESS_SESSION_KEY) ?? null
  return null
}
