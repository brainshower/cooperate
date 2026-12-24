import type { Actor } from './types'

export interface OwnerInput {
  kind: 'panel' | 'board' | 'map'
  actors: readonly Actor[]
  owner?: string | null
  creator?: string | null
  /** Actors with recorded work, including pending proposals; invitations are not work. */
  worked?: readonly string[]
}
export interface OwnerPresentation { dot: Actor | null; parentDot?: Actor | null; invite?: boolean }

export function actorChain(actor: Actor, actors: readonly Actor[]): string {
  const chain: string[] = []
  const seen = new Set<string>()
  let current: Actor | undefined = actor
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    if (current.kind === 'human' && chain.length) break
    chain.unshift(current.displayName)
    current = actors.find(candidate => candidate.id === current?.parentActorId)
  }
  return chain.join(' › ')
}

export function ownerPresentation(input: OwnerInput): OwnerPresentation {
  const human = input.actors.find(actor => actor.kind === 'human')
  const evidence = [input.owner, input.creator, ...(input.worked ?? [])].filter(Boolean)
  const hasAgent = evidence.some(id => input.actors.find(actor => actor.id === id)?.kind === 'agent')
  if (!hasAgent) return { dot: null, invite: input.kind !== 'panel' }
  const dot = input.actors.find(actor => actor.id === input.owner) ?? human ?? null
  const parent = input.actors.find(actor => actor.id === dot?.parentActorId)
  return { dot, parentDot: parent?.kind === 'agent' && !parent.endedAt ? parent : null }
}
