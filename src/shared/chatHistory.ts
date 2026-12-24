import type { Chat, QuickChatSubject } from './types'

/** Apply a committed transcript while retaining the chat's identity, placement and settings. */
export function cutChatMetadata(chat: Chat, sessionFile: string, lastMessageAt?: number): Chat {
  return {
    ...chat, sessionFile, lastMessageAt: lastMessageAt ?? chat.lastMessageAt,
    ...(chat.voice ? { voice: {
      ...chat.voice, summary: undefined, interrupted: undefined,
      lastOutcome: undefined, seenFinishedAt: undefined,
    } } : {}),
  }
}

/** Button-opened quick chats for the history icon and its list. */
export function previousQuickChats(chats: readonly Chat[], subject?: QuickChatSubject): Chat[] {
  if (!subject) return []
  return chats.filter(chat =>
    chat.quick && chat.archivedAt && chat.lastMessageAt && !chat.quickSource &&
    chat.quickSubject?.kind === subject.kind && chat.quickSubject.id === subject.id &&
    chat.quickSubject.entryId === undefined
  ).sort((a, b) => b.createdAt - a.createdAt)
}
