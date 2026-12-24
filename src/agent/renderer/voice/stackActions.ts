// What the user's hand does to the stack: open a conversation (from a card, or
// from its row in the nav), clear a card, fold and unfold. These are the only
// callers of `watchConversation` besides a sent ⌘⌃S and + (REQ-021 c1).
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { actorIdOf, runStartedAt } from './conversationCards'
import { conversationOf, markSeen, watchedRecord } from './stackModel'
import { watchConversation } from './watched'

/** A stack card clicked, or a voice row in the nav: it becomes the watched
 *  conversation (REQ-034 c4; Voice Chats in Nav REQ-006). */
export function openConversation(wsId: string, rootPath: string, chatId: string, reason: 'card' | 'nav', now = Date.now()): void {
  const chats = useChatsStore.getState()
  const chat = chats.getChat(rootPath, chatId)
  if (!chat) return
  if (chat.voice) {
    const overview = useAgentOverviewStore.getState().workspaces[wsId]?.find(item => item.actor.id === actorIdOf(wsId, chat))
    // REQ-036 c1: clicked into after it finished, so it has been seen.
    const voice = watchedRecord(chat.voice, conversationOf(chat, overview, { runStartedAt: runStartedAt() }).display, now)
    if (voice !== chat.voice) chats.patchChat(rootPath, chatId, { voice })
  }
  watchConversation(wsId, rootPath, chatId, reason)
}

/** ✓ on a finished or failed card: seen, and gone from the stack at once,
 *  without opening it. It stays in the nav's list (REQ-036 c3, c4). */
export function clearConversation(rootPath: string, chatId: string, now = Date.now()): void {
  const chats = useChatsStore.getState()
  const chat = chats.getChat(rootPath, chatId)
  if (chat?.voice) chats.patchChat(rootPath, chatId, { voice: markSeen(chat.voice, now) })
}

/** One setting for the Voice view, kept across restarts (REQ-037 c4). Only
 *  the deck's click and the handle call this: nothing unfolds it by itself. */
export function setDeckFolded(folded: boolean): void {
  if (useSettingsStore.getState().voiceDeckFolded !== folded) useSettingsStore.getState().setSetting('voiceDeckFolded', folded)
}
