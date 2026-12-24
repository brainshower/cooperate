import { useChatsStore } from '../../renderer/stores/chatsStore'
import { t } from '../../shared/i18n'
import { contextTokensIn } from '../../shared/contextCapture'
import { useCateAgentStore } from './agentChatStore'
import {
  promptDirectChat,
  type DirectChatTurnOptions,
} from './directChatSession'

export function deriveChatTitle(text: string): string {
  // A pasted context reference reads as its label ("colors.mp4 at 0:03"), never as the raw token.
  let readable = text
  for (const { token, parsed } of contextTokensIn(text)) if (parsed) readable = readable.replace(token, parsed.label)
  const normalized = readable.trim().replace(/\s+/g, ' ')
  if (!normalized) return t('context:defaults.chatTitle')
  return normalized.length > 60 ? `${normalized.slice(0, 57)}…` : normalized
}

/** Create one durable chat and start its only main-agent session. */
export function sendDirectAgentMessage(
  wsId: string,
  rootPath: string,
  text: string,
  worktreeId?: string,
  options?: DirectChatTurnOptions,
  cwd?: string,
  hostPanelId?: string,
  actorDisplayName?: string,
): string {
  const chats = useChatsStore.getState()
  const chat = chats.createChat(rootPath, deriveChatTitle(text), hostPanelId, worktreeId)
  if (!hostPanelId) useCateAgentStore.getState().setActiveChat(wsId, chat.id)
  if (actorDisplayName?.trim()) {
    void promptDirectChat(chat, wsId, rootPath, text, options, cwd, actorDisplayName)
  } else {
    void promptDirectChat(chat, wsId, rootPath, text, options, cwd)
  }
  return chat.id
}
