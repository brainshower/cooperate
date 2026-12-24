import type { AttachedChatCloseTarget, WorkspaceState } from '../../shared/types'
import { codingClient } from './codingClient'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { t } from '../../shared/i18n'
import { showTransientNotice } from '../../renderer/ui/transientNoticeStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { directAgentKey, forgetDirectChatView } from './directChatSession'
import { useCodingStore, type PanelCateAgentState } from './codingStore'
import { useAppStore } from '../../renderer/stores/appStore'

export function attachedChatInProgress(state: PanelCateAgentState | undefined): boolean {
  return !!(state?.running || state?.stopping || state?.attachedSubmitting)
}

// The question form has no footer Close. Its header can end the pending
// question, but an ordinary working turn must still refuse a close.
export async function stopWaitingChat(workspaceId:string,chatId:string) {
  const key = directAgentKey(chatId)
  const waiting = useInterruptStore.getState().pending.some(r =>
    r.source === 'ask_user' && r.state === 'pending' && !r.mergedInto &&
    r.workspaceId === workspaceId && r.actor.id === `cate-agent:${workspaceId}:${key}`)
  if (!waiting) return false
  await codingClient.stop(key, 'close')
  // Stop acknowledges the request before the turn settles. On a timeout the
  // ordinary busy guard below still protects the session.
  if (attachedChatInProgress(useCodingStore.getState().panels[key])) {
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); unsubscribe(); resolve() }
      const timer = setTimeout(finish, 10000)
      const unsubscribe = useCodingStore.subscribe(state => {
        if (!attachedChatInProgress(state.panels[key])) finish()
      })
    })
  }
  return true
}

function showCloseNotice(busy: boolean): void {
  const text = t(busy ? 'canvas:attachedChat.closeBusy' : 'canvas:attachedChat.closeFailed')
  showTransientNotice({ state: busy ? 'warning' : 'error', lead: text, text })
}

/** Gate a user close before any panel changes. The commit call reserves and
 * clears every affected Attached Chat together. */
export async function allowAttachedChatClose(targets: AttachedChatCloseTarget[], checkOnly = false): Promise<boolean> {
  const workspaces = useAppStore.getState().workspaces
  const chats = useChatsStore.getState()
  const expanded = targets.map(target => {
    if (!target.panelIds) return target
    const panels = workspaces.find(workspace => workspace.id === target.workspaceId)?.panels ?? {}
    const outlines = Object.values(panels).filter(panel => panel.sourceEditorPanelId
      && target.panelIds!.includes(panel.sourceEditorPanelId))
    return { ...target, panelIds: [...target.panelIds, ...outlines.map(panel => panel.id)] }
  })
  const local = expanded.flatMap(({ workspaceId, panelIds }) => {
    const root = workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? ''
    return chats.getChats(root).flatMap(chat => {
      const panelId = chat.attachedToPanelId
      return panelId && (!panelIds || panelIds.includes(panelId)) ? [{ root, panelId, chatId: chat.id }] : []
    })
  })
  if (local.some(({ chatId }) => attachedChatInProgress(useCodingStore.getState().panels[directAgentKey(chatId)]))) {
    showCloseNotice(true)
    return false
  }
  try {
    const result = await window.electronAPI?.closeAttachedChats?.(expanded, checkOnly)
    if (result?.status === 'busy') {
      showCloseNotice(true)
      return false
    }
    if (!checkOnly) for (const { root, panelId, chatId } of local) {
      chats.setAttachedChat(root, panelId, null, chatId)
      forgetDirectChatView(chatId)
      await chats.loadChats(root, true)
    }
    return true
  } catch {
    showCloseNotice(false)
    return false
  }
}

export async function closeAttachedChat(workspaceId: string, root: string, panelId: string, chatId?: string, outcome?: import('../../shared/types').Chat['quickOutcome']): Promise<boolean> {
  if (!root) return true
  if (chatId) {
    try {
      // The caller captured the report before stopping could discard its reason.
      await stopWaitingChat(workspaceId,chatId)
    } catch {
      showCloseNotice(false)
      return false
    }
    if (attachedChatInProgress(useCodingStore.getState().panels[directAgentKey(chatId)])) {
      showCloseNotice(true)
      return false
    }
    try {
      await window.electronAPI.attachedChat(workspaceId, panelId, 'close', outcome, chatId)
    } catch (error) {
      showCloseNotice(String(error).includes(t('canvas:attachedChat.closeBusy')))
      return false
    }
    const store = useChatsStore.getState()
    store.setAttachedChat(root, panelId, null, chatId)
    forgetDirectChatView(chatId)
    await store.loadChats(root, true)
    return true
  }
  if (typeof window.electronAPI?.closeAttachedChats === 'function') {
    return allowAttachedChatClose([{ workspaceId, panelIds: [panelId] }])
  }
  const store = useChatsStore.getState()
  const chat = store.getChats(root).find(candidate => candidate.attachedToPanelId === panelId)
  try {
    await window.electronAPI.attachedChat(workspaceId, panelId, 'close')
    store.setAttachedChat(root, panelId, null)
    if (chat) forgetDirectChatView(chat.id)
    return true
  } catch {
    const text = t('canvas:attachedChat.closeFailed')
    showTransientNotice({ state: 'error', lead: text, text })
    return false
  }
}

export function closeAttachedChatsForPanels(workspace: WorkspaceState | undefined, panelIds: Iterable<string>): void {
  if (!workspace?.rootPath) return
  for (const panelId of panelIds) {
    if (workspace.panels[panelId]?.attachedChat || workspace.panels[panelId]?.quickChats?.length) void closeAttachedChat(workspace.id, workspace.rootPath, panelId)
  }
}

export function releaseAttachedChatViews(workspace: WorkspaceState | undefined, panelIds: Iterable<string>): void {
  if (!workspace?.rootPath) return
  const store = useChatsStore.getState()
  for (const panelId of panelIds) {
    const chats = store.getChats(workspace.rootPath).filter(candidate => candidate.attachedToPanelId === panelId)
    if (!chats.length) continue
    store.setAttachedChat(workspace.rootPath, panelId, null)
    for (const chat of chats) forgetDirectChatView(chat.id)
  }
}
