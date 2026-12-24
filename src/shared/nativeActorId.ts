import type { Chat } from './types'

/** Chat identity survives renames and moves between physical panels. */
export function nativeActorId(workspaceId: string, chat: Pick<Chat, 'id' | 'workerIdentity'>): string {
  return chat.workerIdentity?.actorId ?? `cate-agent:${workspaceId}:cate-direct:${chat.id}`
}

/** Build the actor index once per chat list. Search and read records share the same ancestry. */
export function chatFamily(workspaceId: string, chats: Chat[]) {
  const byActor = new Map(chats.map(chat => [nativeActorId(workspaceId, chat), chat]))
  const parentOf = (chat: Chat): Chat | undefined => chat.workerIdentity?.parentActorId ? byActor.get(chat.workerIdentity.parentActorId) : undefined
  /** The chat and its parents, nearest first (a cycle stops the walk). */
  const lineage = (chat: Chat): Chat[] => {
    const out: Chat[] = []
    for (let at: Chat | undefined = chat; at && !out.includes(at); at = parentOf(at)) out.push(at)
    return out
  }
  return { parentOf, lineage }
}
