// The overview opens itself once per conversation (REQ-042): the first time
// the watched conversation has something to show while it is watched, or on
// switching to one that got its first content in the background. The flag
// lives on the voice record and persists with the chat; once set, only the
// button opens the flyout in that conversation. A deliberate voice-only
// exception to Phase 9 INV-08: canvas Pi panels never auto-open.
import { useEffect } from 'react'
import type { AgentOverview } from '../../../shared/agentOverview'
import type { Chat } from '../../../shared/types'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { overviewHasContent } from './VoiceRowOne'

/** Whether the flyout should open by itself for this watched conversation now. */
export function shouldAutoOpen(chat: Pick<Chat, 'voice'> | null | undefined, overview: Pick<AgentOverview, 'subAgents' | 'resources' | 'files'> | undefined): boolean {
  return !!chat?.voice && !chat.voice.overviewAutoOpened && overviewHasContent(overview)
}

/** Remember that this conversation has opened the overview by itself. */
export function markOverviewAutoOpened(rootPath: string, chatId: string): void {
  const chats = useChatsStore.getState()
  const chat = chats.getChat(rootPath, chatId)
  if (chat?.voice && !chat.voice.overviewAutoOpened) chats.patchChat(rootPath, chatId, { voice: { ...chat.voice, overviewAutoOpened: true } })
}

/** Opens the flyout once for the watched conversation when it first has
 *  content while shown. `shown` is false while the user cannot see the
 *  conversation (the sidebar hidden): the opening waits
 *  until they can. */
export function useOverviewAutoOpen({ rootPath, chat, overview, shown, setOpen }: {
  rootPath: string
  chat: Chat | null
  overview: AgentOverview | undefined
  shown: boolean
  setOpen: (open: boolean) => void
}): void {
  const due = shown && shouldAutoOpen(chat, overview)
  const chatId = chat?.id ?? null
  useEffect(() => {
    if (!due || !chatId) return
    setOpen(true)
    markOverviewAutoOpened(rootPath, chatId)
  }, [due, chatId, rootPath, setOpen])
}
