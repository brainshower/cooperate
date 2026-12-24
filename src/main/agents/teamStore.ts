import { costs } from './costs'
import type { Actor, TeamNode, TeamState } from '../../shared/types'
import { actorStore } from '../actorStore'

export interface TeamActorSource {
  listActors(): Actor[]
  subscribe(listener: () => void): () => void
  capabilitiesFor?(actorId: string): Array<{ capability: string }>
}

/** The actor registry is the sole authority for ancestry, including ended actors. */
export function createTeamStore({ actors }: { actors: TeamActorSource }) {
  let index: Map<string, Actor> | undefined
  let children = new Map<string, Actor[]>()
  let unsubscribe: (() => void) | undefined
  const listeners = new Set<() => void>()
  const offCosts = costs.subscribe(() => { for (const listener of listeners) listener() })
  function invalidate() {
    index = undefined
    for (const listener of listeners) listener()
  }
  function read() {
    unsubscribe ??= actors.subscribe(invalidate)
    if (!index) {
      index = new Map(actors.listActors().map(actor => [actor.id, actor]))
      children = new Map()
      for (const actor of index.values()) {
        if (!actor.parentActorId) continue
        children.set(actor.parentActorId, [...(children.get(actor.parentActorId) ?? []), actor])
      }
    }
    return index
  }
  function childrenOf(id: string): Actor[] { read(); return [...(children.get(id) ?? [])] }
  function parentOf(id: string): Actor | undefined {
    const all = read()
    const parentId = all.get(id)?.parentActorId
    return parentId ? all.get(parentId) : undefined
  }
  function rootOf(id: string): Actor | undefined {
    let actor = read().get(id)
    const seen = new Set<string>()
    while (actor?.parentActorId && !seen.has(actor.id)) {
      seen.add(actor.id)
      const parent = read().get(actor.parentActorId)
      if (!parent || seen.has(parent.id)) break
      actor = parent
    }
    return actor
  }
  function teamOf(id: string): Actor[] {
    const all = read()
    const result: Actor[] = []
    const seen = new Set<string>()
    function visit(actorId: string) {
      const actor = all.get(actorId)
      if (!actor || seen.has(actorId)) return
      seen.add(actorId)
      result.push(actor)
      for (const child of childrenOf(actorId)) visit(child.id)
    }
    visit(id)
    return result
  }
  function state(workspaceId: string): TeamState {
    const all = read()
    const included = new Set<string>()
    // Include ancestors even when the parent ended or belongs to the global human.
    for (const actor of all.values()) {
      if (actor.workspaceId !== workspaceId && !actor.id.startsWith(`cate-agent:${workspaceId}:`)) continue
      let current: Actor | undefined = actor
      const seen = new Set<string>()
      while (current && !seen.has(current.id)) {
        seen.add(current.id)
        included.add(current.id)
        current = parentOf(current.id)
      }
    }
    const visited = new Set<string>()
    function node(actor: Actor): TeamNode {
      visited.add(actor.id)
      const descendants = childrenOf(actor.id).filter(child => included.has(child.id) && !visited.has(child.id)).map(node)
      const members = teamOf(actor.id).filter(member => included.has(member.id))
      const usage = costs.sum(members)
      return { actor, children: descendants, ...(usage.cost !== undefined ? { cost: usage.cost } : {}), ownUsage: costs.actor(actor.id, actor), usage, workers: members.filter(member => member.id !== actor.id && member.kind === 'agent' && member.parentActorId).length, unmetered: costs.unmetered(members) }
    }
    const roots: TeamNode[] = []
    for (const actor of all.values()) {
      if (included.has(actor.id) && (!actor.parentActorId || !included.has(actor.parentActorId))) roots.push(node(actor))
    }
    // Hand-edited cycles must not hang or silently hide the entire team.
    for (const id of included) if (!visited.has(id)) roots.push(node(all.get(id)!))
    const workspaceActors = [...all.values()].filter(actor => actor.workspaceId === workspaceId || actor.id.startsWith(`cate-agent:${workspaceId}:`))
    const ownerActors = [...all.values()].filter(actor => included.has(actor.id) || actor.kind === 'human' || !actor.workspaceId)
    return { roots, usage: costs.sum(workspaceActors), unmetered: costs.unmetered(workspaceActors), ownerActors,
      ownerGrants: Object.fromEntries(ownerActors.map(actor => [actor.id, (actors.capabilitiesFor?.(actor.id) ?? []).map(grant => grant.capability)])) }
  }
  return {
    teamOf, parentOf, rootOf, childrenOf, state,
    subscribe(listener: () => void) { read(); listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose() { offCosts(); unsubscribe?.(); unsubscribe = undefined; listeners.clear(); index = undefined },
  }
}

export const teamStore = createTeamStore({ actors: actorStore })
