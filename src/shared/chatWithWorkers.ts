import type { Chat } from './types'
import { nativeActorId } from './nativeActorId'

/** The chat and every worker under it, at any depth. */
export function chatWithWorkers(workspaceId: string, chats: readonly Chat[], chatId: string): Chat[] {
  const root = chats.find(chat => chat.id === chatId)
  if (!root) return []
  const found = [root]
  for (let i = 0; i < found.length; i++) {
    const parent = nativeActorId(workspaceId, found[i])
    for (const chat of chats) {
      if (chat.workerIdentity?.parentActorId === parent && !found.includes(chat)) found.push(chat)
    }
  }
  return found
}
