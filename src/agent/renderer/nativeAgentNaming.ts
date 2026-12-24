import { useAppStore } from '../../renderer/stores/appStore'
import { isPanelChat, useChatsStore } from '../../renderer/stores/chatsStore'
import { useCateAgentStore } from './agentChatStore'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import type { AgentRef } from '../../shared/agentOverview'

import { nativeActorId } from '../../shared/nativeActorId'
export { nativeActorId } from '../../shared/nativeActorId'

/** Project an accepted canonical name only while the chat still owns this panel. */
export function projectNativeActorName(workspaceId: string, panelId: string, chatId: string, name: string, automaticName = false): void {
  const ws = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)
  const panel = ws?.panels[panelId]
  const chat = ws ? useChatsStore.getState().getChat(ws.rootPath, chatId) : undefined
  if (!panel || !chat || !isPanelChat(chat, panelId) || (automaticName && panel.titleIsDefault)) return
  useAppStore.setState(state => ({ workspaces: state.workspaces.map(workspace => {
    if (workspace.id !== workspaceId) return workspace
    return { ...workspace, panels: { ...workspace.panels, [panelId]: {
      ...panel, title: name, titleUserOverridden: false, ...(panel.titleIsDefault && { titleIsDefault: false }),
    } } }
  }) }))
}

/** All human native-panel renames pass main's workspace uniqueness validation. */
export async function renameNativeAgentPanel(workspaceId: string, panelId: string, requestedName: string, { keepRejectedName = false } = {}): Promise<void> {
  const workspace = useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId)
  const panel = workspace?.panels[panelId]
  if (!workspace || !panel) throw new Error(t('agent:naming.errors.panelGone'))
  const name = requestedName.trim()
  if (!name) throw new Error(t('agent:naming.errors.empty'))
  const actors = await window.electronAPI.actorList(workspaceId)
  const livePanel = useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId)?.panels[panelId]
  if (!livePanel) throw new Error(t('agent:naming.errors.panelGone'))
  // Resolve the chat after awaiting main: nothing below may yield between
  // minting a chat and recording its requested name, because a mounted chat
  // starts its session at once and reads that name.
  const workspaceChats = useChatsStore.getState().getChats(workspace.rootPath)
  const chats = workspaceChats.filter(chat => isPanelChat(chat, panelId))
  const selectedId = useCateAgentStore.getState().activeChatByPanel[panelId]
  let chat = chats.find(candidate => candidate.id === selectedId)
  if (!chat && chats.length === 1) chat = chats[0]
  if (!chat && chats.length > 1) throw new Error(t('agent:naming.errors.selectChat'))
  if (chat && actors.some(actor => actor.id === nativeActorId(workspaceId, chat!))) {
    // Main's refusal arrives as English plus a message tag; pass on the display
    // text, IPC wrapper intact, so no caller ever shows the tag.
    await window.electronAPI.actorRename(nativeActorId(workspaceId, chat), name).catch((error: unknown) => {
      throw new Error(shownText(error instanceof Error ? error.message : String(error)))
    })
    // One name: the chat title follows a human rename (the sidebar row shows it).
    useChatsStore.getState().patchChat(workspace.rootPath, chat.id, { pendingActorName: undefined, title: name.slice(0, 80) })
  } else {
    const folded = name.toLocaleLowerCase()
    const taken = actors.some(actor => actor.displayName.toLocaleLowerCase() === folded)
      || workspaceChats.some(other => other.id !== chat?.id && other.pendingActorName?.toLocaleLowerCase() === folded)
    if (taken && (!keepRejectedName || chat?.workerManaged)) throw new Error(t('agent:naming.errors.taken', { name }))
    if (chat?.workerManaged) throw new Error(t('agent:naming.errors.workerUnregistered'))
    // A legacy name stays requested if main cannot register it, so the
    // restored chat cannot start under a name its user did not choose.
    if (chat) {
      useChatsStore.getState().patchChat(workspace.rootPath, chat.id, { pendingActorName: name, ...(!taken && { title: name.slice(0, 80) }) })
    } else {
      chat = useChatsStore.getState().createChat(workspace.rootPath, name, panelId, undefined, { pendingActorName: name })
      useCateAgentStore.getState().setPanelActiveChat(panelId, chat.id)
    }
    if (taken) throw new Error(t('agent:naming.errors.taken', { name }))
  }
  projectNativeActorName(workspaceId, panelId, chat.id, name)
}

/** Registry broadcasts also refresh labels for panels currently outside the viewport. */
export function reconcileNativePanelNames(workspaceId: string, actors: readonly AgentRef[]): void {
  const workspace = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)
  if (!workspace) return
  const chats = useChatsStore.getState().getChats(workspace.rootPath)
  const byId = new Map(actors.map(actor => [actor.id, actor]))
  for (const panel of Object.values(workspace.panels)) {
    if (panel.type !== 'cateAgent' || panel.titleUserOverridden || panel.requestedActorName) continue
    const chat = chats.find(chat => isPanelChat(chat, panel.id))
    if (!chat) continue
    const actor = byId.get(nativeActorId(workspaceId, chat))
    if (actor?.name && panel.title !== actor.name) projectNativeActorName(workspaceId, panel.id, chat.id, actor.name, actor.automaticName)
  }
}
