// The chat's goal becomes the window title when available.
import { useAppStore } from '../../stores/appStore'
import { isPanelChat, useChatsStore } from '../../stores/chatsStore'
import { useAgentOverviewStore } from '../../stores/agentOverviewStore'
import { nativeActorId } from '../../../shared/nativeActorId'
import type { AgentOverview } from '../../../shared/agentOverview'
import type { Chat } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { shownText } from '../../../shared/i18n/messageError'
import { renameNativeAgentPanel } from '../../../agent/renderer/nativeAgentNaming'

export const GOAL_MAX = 110

interface TitleSources {
  workspaceId: string
  panelId: string
  chats: readonly Chat[] | undefined
  overviews: readonly AgentOverview[] | undefined
}

/** The sole chat owned by this window tab. */
export function windowChat(chats: readonly Chat[] | undefined, panelId: string): Chat | undefined {
  return chats?.find(chat => isPanelChat(chat, panelId))
}

/** The window's goal, or null while its chat has none. */
export function agentWindowGoal({ workspaceId, panelId, chats, overviews }: TitleSources): string | null {
  const chat = windowChat(chats, panelId)
  if (!chat) return null
  const live = overviews?.find(item => item.actor.id === nativeActorId(workspaceId, chat))?.goal?.trim()
  return live || chat.goal?.trim() || null
}

/** The goal of the agent window `panelId`, read once from the stores. */
export function currentAgentWindowGoal(panelId: string): string | null {
  const workspace = useAppStore.getState().workspaces.find(ws => ws.panels[panelId]?.type === 'cateAgent')
  if (!workspace) return null
  return agentWindowGoal({
    workspaceId: workspace.id, panelId,
    chats: useChatsStore.getState().chatsByRoot[workspace.rootPath],
    overviews: useAgentOverviewStore.getState().workspaces[workspace.id],
  })
}

/** The goal of the agent window `panelId`, kept current. */
export function useAgentWindowGoal(workspaceId: string | undefined, panelId: string, isAgent: boolean): string | null {
  const rootPath = useAppStore(state => isAgent ? state.workspaces.find(ws => ws.id === workspaceId)?.rootPath ?? '' : '')
  const chats = useChatsStore(state => isAgent ? state.chatsByRoot[rootPath] : undefined)
  const overviews = useAgentOverviewStore(state => isAgent && workspaceId ? state.workspaces[workspaceId] : undefined)
  if (!isAgent || !workspaceId) return null
  return agentWindowGoal({ workspaceId, panelId, chats, overviews })
}

/** Set a chat's goal. A chat whose agent has never started keeps the goal
 *  itself; its agent takes it on first start. Throws the reason it can't. */
export async function setChatGoal(rootPath: string, chatId: string, title: string, agent: { workspaceId: string; actorId: string }): Promise<boolean> {
  const next = title.trim()
  const chat = useChatsStore.getState().getChat(rootPath, chatId)
  const live = useAgentOverviewStore.getState().workspaces[agent.workspaceId]?.find(item => item.actor.id === agent.actorId)?.goal
  if (!chat || next === (live?.trim() || chat.goal)) return false
  const known = (await window.electronAPI.actorList(agent.workspaceId, agent.actorId)).length > 0
  if (!known) {
    if (!next || [...next].length > GOAL_MAX) throw new Error(t('workspace:sidebar.nav.chatMenu.nameLength', { max: GOAL_MAX }))
    useChatsStore.getState().patchChat(rootPath, chatId, { goal: next })
    return true
  }
  // Main's refusal arrives wrapped by IPC; pass on only its display text.
  await window.electronAPI.agentSetGoal(agent.actorId, next).catch((error: unknown) => {
    throw new Error(shownText(error instanceof Error ? error.message : String(error)))
  })
  useAgentOverviewStore.setState(state => ({ workspaces: { ...state.workspaces,
    [agent.workspaceId]: (state.workspaces[agent.workspaceId] ?? []).map(view => view.actor.id === agent.actorId ? { ...view, goal: next } : view),
  } }))
  useChatsStore.getState().patchChat(rootPath, chatId, { goal: next })
  return true
}

/** Name an unstarted agent, or set the goal once there is a goal or a session. */
export async function renameAgentWindow(workspaceId: string, panelId: string, title: string): Promise<void> {
  const workspace = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)
  if (!workspace?.panels[panelId]) throw new Error(t('agent:naming.errors.panelGone'))
  const { rootPath } = workspace
  await useChatsStore.getState().loadChats(rootPath)
  const chat = windowChat(useChatsStore.getState().getChats(rootPath), panelId)
  if (!chat) return renameNativeAgentPanel(workspaceId, panelId, title)
  const actorId = nativeActorId(workspaceId, chat)
  const overview = useAgentOverviewStore.getState().workspaces[workspaceId]?.find(item => item.actor.id === actorId)
  if (!chat.goal?.trim() && !overview && !chat.sessionFile && !chat.workerManaged
    && (await window.electronAPI.actorList(workspaceId, actorId)).length === 0) {
    return renameNativeAgentPanel(workspaceId, panelId, title)
  }
  const next = title.trim()
  if (!next || [...next].length > GOAL_MAX) throw new Error(t('workspace:sidebar.nav.chatMenu.nameLength', { max: GOAL_MAX }))
  await setChatGoal(rootPath, chat.id, next, { workspaceId, actorId })
}
