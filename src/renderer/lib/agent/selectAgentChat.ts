import { nativeActorId } from '../../../shared/nativeActorId'
import { useCateAgentStore } from '../../../agent/renderer/agentChatStore'
import { useAppStore } from '../../stores/appStore'
import { isPanelChat, useChatsStore } from '../../stores/chatsStore'
import { useAgentOverviewStore } from '../../stores/agentOverviewStore'

/** Select only a conversation still owned by this physical native panel. */
export function selectAgentChat(workspaceId: string, panelId: string, chatId: string): boolean {
  const app = useAppStore.getState()
  const workspace = app.workspaces.find(item => item.id === workspaceId)
  const chats = useChatsStore.getState()
  const chat = workspace && chats.getChat(workspace.rootPath, chatId)
  if (workspace?.panels[panelId]?.type !== 'cateAgent' || !chat || chat.hostPanelId !== panelId) return false
  const actorId = nativeActorId(workspaceId, chat)
  const closed = useAgentOverviewStore.getState().workspaces[workspaceId]?.some(item => item.actor.id === actorId && item.status === 'closed') ?? false
  // A window already showing your own chat, ready to type, stays that way. Its
  // session is starting or running; the overview can still say "closed" for a
  // moment after a reopen, and going by that would lock the window until Continue.
  const panel = workspace.panels[panelId]
  // Fall back to the durable host mapping used by CateAgentPanel when a
  // restored panel has yet to mount and report which chat it shows.
  const showing = (useCateAgentStore.getState().activeChatByPanel[panelId]
    ?? panel.initialChatId
    ?? chats.getChats(workspace.rootPath).find(item => isPanelChat(item, panelId))?.id) === chatId
  const live = showing && !panel.reopenedReadOnly && !chat.workerManaged
  app.setPanelInitialChat(workspaceId, panelId, chatId)
  app.setPanelReopenedReadOnly(workspaceId, panelId, closed && !live)
  useCateAgentStore.getState().setPanelActiveChat(panelId, chatId)
  return true
}
