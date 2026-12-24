import type { Chat, PanelState, TeamNode, WorkerIdentity } from './types'

/** Resolve identity from durable attribution, never from an editable panel title. */
export function workerPanelIdentity(panel: PanelState, workspaceId: string, chats: Chat[], roots: TeamNode[]): WorkerIdentity | undefined {
  const actors = roots.flatMap(function flatten(node): TeamNode['actor'][] {
    return [node.actor, ...node.children.flatMap(flatten)]
  })
  const identities: WorkerIdentity[] = []
  if (panel.type === 'cateAgent') {
    for (const chat of chats.filter(chat => chat.hostPanelId === panel.id && chat.workerManaged)) {
      const actorId = chat.workerIdentity?.actorId ?? `cate-agent:${workspaceId}:cate-direct:${chat.id}`
      const actor = actors.find(actor => actor.id === actorId)
      if (actor?.parentActorId) identities.push({ actorId: actor.id, displayName: actor.displayName, parentActorId: actor.parentActorId })
      else if (chat.workerIdentity) identities.push(chat.workerIdentity)
    }
  } else if (panel.type === 'terminal' && panel.spawnedAgent) {
    const saved = panel.workerIdentity
    const candidates = saved ? actors.filter(actor => actor.id === saved.actorId) : actors.filter(actor =>
      actor.host === 'terminal' && actor.workspaceId === workspaceId && actor.parentActorId === panel.creatorActorId
      && actor.displayName.toLocaleLowerCase() === panel.requestedActorName?.toLocaleLowerCase())
    const actor = candidates.length === 1 ? candidates[0] : undefined
    if (actor?.parentActorId) identities.push({ actorId: actor.id, displayName: actor.displayName, parentActorId: actor.parentActorId })
    else if (saved) identities.push(saved)
  }
  // A panel with multiple different worker chats has no single worker identity.
  const unique = new Map(identities.map(identity => [identity.actorId, identity]))
  return unique.size === 1 ? [...unique.values()][0] : undefined
}
