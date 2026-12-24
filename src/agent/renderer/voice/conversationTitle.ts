// The goal is a conversation's title everywhere: header, cards and the nav's list
// (REQ-028 c4). Until the agent has set one there is no title to show, and
// the view draws no header block (REQ-019 c5).
import type { Chat } from '../../../shared/types'
import type { AgentOverview } from '../../../shared/agentOverview'
import { t } from '../../../shared/i18n'

/** What a voice conversation is called until its agent sets a goal: made from
 *  the resources when the chat is created, then stored as plain text. */
export function newConversationTitle(): string {
  return t('voice:conversation.defaultTitle')
}

/** The placeholder's wording in chats saved before it came from the resources.
 *  Only for reading those records; never use it to produce a title. */
export const LEGACY_NEW_CONVERSATION_TITLE = 'New conversation'

/** Whether a voice chat still carries the placeholder: the stored marker, or
 *  the legacy wording for a chat saved before the marker existed. */
function isPlaceholderTitle(chat: Pick<Chat, 'title' | 'titleIsDefault'>): boolean {
  return chat.titleIsDefault ?? chat.title === LEGACY_NEW_CONVERSATION_TITLE
}

/** The goal, live from the agent or as last kept on the chat; null when the
 *  agent has not set one. */
export function conversationTitle(chat: Pick<Chat, 'title' | 'voice' | 'titleIsDefault'> | null | undefined, overview?: Pick<AgentOverview, 'goal'> | null): string | null {
  const goal = overview?.goal?.trim()
  if (goal) return goal
  if (!chat) return null
  // A typed chat is titled by its first words; a voice chat only by a goal.
  if (!chat.voice) return chat.title || null
  return chat.title && !isPlaceholderTitle(chat) ? chat.title : null
}

/** Whether the header block is drawn. */
export function showsHeader(chat: Pick<Chat, 'title' | 'voice' | 'titleIsDefault'> | null | undefined, overview?: Pick<AgentOverview, 'goal' | 'status'> | null): boolean {
  if (!chat) return false
  if (chat.voice?.interrupted) return true
  return !!overview?.status && conversationTitle(chat, overview) !== null
}
