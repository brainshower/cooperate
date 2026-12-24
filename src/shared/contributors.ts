import type { Actor } from './types'
import { actorChain } from './ownerPresentation'
/** A row's tag: a role id the card labels, or the actor's parent chain (names, shown as is). */
export type ContributorTag = { id: 'owner' | 'invited' | 'finished' } | { id: 'chain'; text: string }
export function contributors({ owner, creator, participants = [], worked = [], invited = participants, actors }: {
  owner: string; creator?: string; participants?: readonly string[]; worked?: readonly string[]; invited?: readonly string[]; actors: readonly Actor[]
}) {
  return [...new Set([owner, creator, ...participants, ...worked].filter((id): id is string => !!id))].flatMap(id => {
    const actor = actors.find(a => a.id === id)
    if (!actor) return []
    const tags: ContributorTag[] = []
    if (id === owner) tags.push({ id: 'owner' })
    else if (invited.includes(id) && id !== creator && !worked.includes(id) && !actor.endedAt) tags.push({ id: 'invited' })
    else if (actor.parentActorId && actors.find(a => a.id === actor.parentActorId)?.kind === 'agent') tags.push({ id: 'chain', text: actorChain(actor, actors) })
    if (actor.endedAt) tags.push({ id: 'finished' })
    return [{ actor, tags }]
  })
}
