// The watched conversation (REQ-021): the one the Voice view shows and ⌘⌃X
// continues. It changes only by the user's hand — a sent ⌘⌃S, +, a stack card,
// a voice row in the nav, or the user opening a question. Nothing that happens in
// a conversation (a finish, a failure, a question) calls into this module.
import type { Chat } from '../../../shared/types'
import { isVoiceChat, useChatsStore } from '../../../renderer/stores/chatsStore'
import { useCateAgentStore } from '../agentChatStore'

export type WatchReason = 'key-sent' | 'plus' | 'card' | 'nav' | 'restored'

/** The conversation to watch given what is known: the one already watched,
 *  else the one remembered for the workspace, else the most recently active
 *  voice conversation (REQ-021 c3). */
export function resolveWatched(chats: readonly Chat[], current: string | null | undefined, remembered: string | null | undefined): string | null {
  const voice = chats.filter(isVoiceChat)
  if (current && voice.some(chat => chat.id === current)) return current
  if (remembered && voice.some(chat => chat.id === remembered)) return remembered
  voice.sort((a, b) => (b.voice!.lastActiveAt - a.voice!.lastActiveAt) || (b.createdAt - a.createdAt))
  return voice[0]?.id ?? null
}

export function watchedChatId(wsId: string): string | null {
  return useCateAgentStore.getState().byWs[wsId]?.activeChatId || null
}

export function watchedChat(wsId: string, rootPath: string): Chat | null {
  const id = watchedChatId(wsId)
  const chat = id ? useChatsStore.getState().getChat(rootPath, id) : undefined
  return chat && isVoiceChat(chat) ? chat : null
}

const persisted = new Map<string, string | null>()
/** Remember the watched conversation beside the workspace's chats. */
export function rememberWatched(rootPath: string, chatId: string | null): void {
  if (!rootPath || persisted.get(rootPath) === chatId) return
  persisted.set(rootPath, chatId)
  void window.electronAPI.projectChatsWatchedSet?.(rootPath, chatId)?.catch(() => {})
}

/** The one way the watched conversation changes. */
export function watchConversation(wsId: string, rootPath: string, chatId: string | null, _reason: WatchReason): void {
  useCateAgentStore.getState().setActiveChat(wsId, chatId ?? '')
  rememberWatched(rootPath, chatId)
}

/** After the chats load: watch what was watched before the restart. */
export async function restoreWatched(wsId: string, rootPath: string): Promise<string | null> {
  let remembered: string | null = null
  try { remembered = await window.electronAPI.projectChatsWatchedGet?.(rootPath) ?? null } catch { remembered = null }
  persisted.set(rootPath, remembered)
  const current = watchedChatId(wsId)
  const next = resolveWatched(useChatsStore.getState().getChats(rootPath), current, remembered)
  if (next !== current) watchConversation(wsId, rootPath, next, 'restored')
  return next
}

/** Tests only. */
export function resetWatchedMemory(): void { persisted.clear() }
