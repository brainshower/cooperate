// The order of the sidebar's chat list: pinned chats first, in the order the
// user set, then recents by when their last message was sent. Voice
// conversations and typed chats are ordered together, on one clock.
import type { Chat } from './types'

/** Last activity for sorting; chats saved before `lastMessageAt` existed fall
 *  back to `updatedAt`. */
export function chatLastMessageAt(chat: Chat): number {
  return chat.lastMessageAt ?? chat.updatedAt
}

export function chatListOrder(chats: readonly Chat[]): { pinned: Chat[]; recents: Chat[] } {
  const pinned = chats.filter(chat => chat.pinned)
    .sort((a, b) => (a.pinOrder ?? Infinity) - (b.pinOrder ?? Infinity) || chatLastMessageAt(b) - chatLastMessageAt(a))
  const recents = chats.filter(chat => !chat.pinned)
    .sort((a, b) => chatLastMessageAt(b) - chatLastMessageAt(a))
  return { pinned, recents }
}

/** Changes that make `pinnedIds` the pinned list, in that order: listed chats
 *  get `pinOrder` 0..n, and any other pinned chat is unpinned. Only chats that
 *  change are returned. */
export function pinChanges(chats: readonly Chat[], pinnedIds: readonly string[]): Record<string, Partial<Chat>> {
  const order = new Map(pinnedIds.map((id, index) => [id, index]))
  const changes: Record<string, Partial<Chat>> = {}
  for (const chat of chats) {
    const index = order.get(chat.id)
    if (index !== undefined) {
      if (!chat.pinned || chat.pinOrder !== index) changes[chat.id] = { pinned: true, pinOrder: index }
    } else if (chat.pinned) {
      changes[chat.id] = { pinned: false, pinOrder: undefined }
    }
  }
  return changes
}

/** The pinned ids after pinning `id` (last), unpinning it, or moving it to `toIndex`. */
export function pinnedIdsAfter(chats: readonly Chat[], id: string, change: { pin: boolean } | { moveTo: number }): string[] {
  const current = chatListOrder(chats).pinned.map(chat => chat.id)
  if ('pin' in change) {
    if (!change.pin) return current.filter(other => other !== id)
    return current.includes(id) ? current : [...current, id]
  }
  const from = current.indexOf(id)
  if (from < 0) return current
  const next = current.filter(other => other !== id)
  next.splice(Math.max(0, Math.min(change.moveTo, next.length)), 0, id)
  return next
}
