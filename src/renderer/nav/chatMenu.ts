import { restoreChat } from '../../agent/renderer/restoreChat'
// A chat row's right-click menu: open it on the canvas or as a tab, rename,
// pin, make private (kept from other agents' searches), the team actions (for
// a chat with workers), and delete. A voice conversation stays in the Voice view,
// so its menu has no way to open it in a window: rename, colour, pin, delete.
import { LINKED_NOTICE_HOLD_MS } from '../ui/TransientNotice'
import { workspaceColorItems } from '../sidebar/workspaceColors'
import type { Chat } from '../../shared/types'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { chatWithWorkers, deleteChat } from '../../agent/renderer/deleteChat'
import { nativeActorId } from '../../shared/nativeActorId'
import { pinChanges, pinnedIdsAfter } from '../../shared/chatListOrder'
import { useChatsStore } from '../stores/chatsStore'
import { usePauseStore } from '../stores/pauseStore'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { shownText } from '../../shared/i18n/messageError'
import { openChat } from '../lib/agent/openChat'
import { setChatGoal } from '../lib/agent/agentWindowTitle'
import { t } from '../../shared/i18n'

export interface ChatMenuState {
  /** A worker row: no pin or team actions. */
  actorColor?: string
  isWorker: boolean
  hasWorkers: boolean
  hasCanvas: boolean
  teamPaused: boolean
  /** A worker's own pause control: Pause, or Resume (disabled while a team
   *  or the workspace holds it paused). */
  workerPause?: { action: 'pause' | 'resume'; enabled: boolean }
}

export function chatMenuItems(chat: Chat, state: ChatMenuState): NativeContextMenuItem[] {
  if (chat.voice && !state.isWorker) {
    return [
      { id: 'rename', label: t('workspace:sidebar.nav.chatMenu.rename') },
      { label: t('workspace:sidebar.nav.switcher.changeColor'), submenu: workspaceColorItems({ color: state.actorColor ?? '' }) },
      { id: chat.pinned ? 'unpin' : 'pin', label: chat.pinned ? t('workspace:sidebar.nav.chatMenu.unpin') : t('workspace:sidebar.nav.chatMenu.pin') },
      { type: 'separator' },
      { id: 'archive', label: t('workspace:sidebar.nav.chatMenu.archive') },
      { id: 'delete', label: t('workspace:sidebar.nav.chatMenu.delete') },
    ]
  }
  const items: NativeContextMenuItem[] = [
    { id: 'open-canvas', label: t('workspace:sidebar.nav.chatMenu.openOnCanvas'), enabled: state.hasCanvas },
    { id: 'open-tab', label: t('workspace:sidebar.nav.chatMenu.openAsTab') },
    { type: 'separator' },
    { id: 'rename', label: t('workspace:sidebar.nav.chatMenu.rename') },
    { label: t('workspace:sidebar.nav.switcher.changeColor'), submenu: workspaceColorItems({ color: state.actorColor ?? '' }) },
  ]
  if (state.isWorker && state.workerPause) {
    items.push(state.workerPause.action === 'pause'
      ? { id: 'pause-worker', label: t('workspace:sidebar.nav.chatMenu.pauseWorker'), enabled: state.workerPause.enabled }
      : { id: 'resume-worker', label: t('workspace:sidebar.nav.chatMenu.resumeWorker'), enabled: state.workerPause.enabled })
  }
  if (!state.isWorker) {
    items.push(
      { id: chat.pinned ? 'unpin' : 'pin', label: chat.pinned ? t('workspace:sidebar.nav.chatMenu.unpin') : t('workspace:sidebar.nav.chatMenu.pin') },
      // A worker follows its parent chat, so only a top-level chat has this.
      { id: chat.private ? 'share' : 'make-private', label: chat.private ? t('workspace:sidebar.nav.chatMenu.shareWithAgents') : t('workspace:sidebar.nav.chatMenu.makePrivate') },
      { type: 'separator' },
      { id: 'spawn', label: t('workspace:sidebar.nav.chatMenu.spawnWorkers') },
    )
    if (state.hasWorkers) {
      items.push(state.teamPaused
        ? { id: 'resume-team', label: t('workspace:sidebar.nav.chatMenu.resumeTeam') }
        : { id: 'pause-team', label: t('workspace:sidebar.nav.chatMenu.pauseTeam') })
    }
  }
  items.push({ type: 'separator' })
  if (!state.isWorker) items.push({ id: 'archive', label: t('workspace:sidebar.nav.chatMenu.archive') })
  items.push({ id: 'delete', label: t('workspace:sidebar.nav.chatMenu.delete') })
  return items
}

/** Pin, unpin or move a chat among the pins, saved once. */
export function setChatPin(rootPath: string, chatId: string, change: { pin: boolean } | { moveTo: number }): void {
  const store = useChatsStore.getState()
  const chats = store.getChats(rootPath)
  store.patchChats(rootPath, pinChanges(chats, pinnedIdsAfter(chats, chatId, change)))
}

/** Keep a chat (and its workers) from other agents' searches, or share it again. */
export function setChatPrivate(rootPath: string, chatId: string, isPrivate: boolean): void {
  useChatsStore.getState().patchChats(rootPath, { [chatId]: { private: isPrivate ? true : undefined } })
}

/** Rename a navigation entry by changing its agent goal. */
export async function renameChat(rootPath: string, chatId: string, title: string, agent?: { workspaceId: string; actorId: string }): Promise<boolean> {
  if (!agent) return false
  try {
    const renamed = await setChatGoal(rootPath, chatId, title, agent)
    // A voice conversation is titled by its goal everywhere, the Voice view's
    // header included, and that reads the stored title when its agent is not running.
    if (renamed && useChatsStore.getState().getChat(rootPath, chatId)?.voice) {
      useChatsStore.getState().patchChat(rootPath, chatId, { title: title.trim(), titleIsDefault: false })
    }
    return renamed
  } catch (error) {
    const text = t('workspace:sidebar.nav.chatMenu.renameFailed', { error: shownText(error instanceof Error ? error.message : String(error)) })
    showTransientNotice({ state: 'warning', lead: text, text })
    return false
  }
}

export interface ChatQuestion {
  title: string
  body: string
  kept?: string
  confirmLabel: string
}

export interface ChatMenuContext {
  workspaceId: string
  rootPath: string
  chat: Chat
  beginRename: () => void
  openSpawn: () => void
  confirm: (question: ChatQuestion) => Promise<boolean> | boolean
}

export async function runChatMenuAction(action: string | null, ctx: ChatMenuContext): Promise<void> {
  const { workspaceId, rootPath, chat } = ctx
  if (action?.startsWith('color:')) {
    const result = await window.electronAPI.actorSetColor(nativeActorId(workspaceId, chat), action.slice(6))
    if (!result.ok) { const text = result.message ?? t('workspace:sidebar.nav.chatMenu.colorFailed'); showTransientNotice({ state:'warning',lead:text,text }) }
    return
  }
  switch (action) {
    case 'open-canvas': await openChat(workspaceId, rootPath, chat.id, { where: 'canvas' }); return
    case 'open-tab': await openChat(workspaceId, rootPath, chat.id, { where: 'tab' }); return
    case 'rename': ctx.beginRename(); return
    case 'pin': setChatPin(rootPath, chat.id, { pin: true }); return
    case 'unpin': setChatPin(rootPath, chat.id, { pin: false }); return
    case 'make-private': setChatPrivate(rootPath, chat.id, true); return
    case 'share': setChatPrivate(rootPath, chat.id, false); return
    case 'spawn': ctx.openSpawn(); return
    case 'pause-worker':
    case 'resume-worker': {
      const next = await window.electronAPI.pauseSet({ workspaceId, scope: { actor: nativeActorId(workspaceId, chat) }, paused: action === 'pause-worker' })
      usePauseStore.getState().put(workspaceId, next)
      return
    }
    case 'pause-team':
    case 'resume-team': {
      const next = await window.electronAPI.pauseSet({ workspaceId, scope: { team: nativeActorId(workspaceId, chat) }, paused: action === 'pause-team' })
      usePauseStore.getState().put(workspaceId, next)
      return
    }
    case 'archive': {
      const archive = (stop = false) => window.electronAPI.projectChatArchive(rootPath, chat.id, 'archive', stop)
      let result = await archive()
      if (result.code === 'working') {
        const count = result.workers ?? 0
        if (!await ctx.confirm({
          title: t('workspace:sidebar.nav.chatMenu.archiveWorkingTitle', { title: chat.title }),
          body: count ? t('workspace:sidebar.nav.chatMenu.archiveWorkingBodyWorkers', { count }) : t('workspace:sidebar.nav.chatMenu.archiveWorkingBody'),
          confirmLabel: t('workspace:sidebar.nav.chatMenu.archiveWorkingConfirm'),
        })) return
        result = await archive(true)
      }
      if (!result.ok) return
      await useChatsStore.getState().loadChats(rootPath, true)
      const lead = t('workspace:sidebar.nav.chatMenu.archivedNotice', { title: chat.title })
      showTransientNotice({ state: 'success', lead, text: lead, holdMs: LINKED_NOTICE_HOLD_MS,
        action: { label: t('workspace:sidebar.nav.chatMenu.undo'), run: () => { void restoreChat(workspaceId, rootPath, chat.id) } } })
      return
    }
    case 'delete': {
      const workers = chatWithWorkers(workspaceId, useChatsStore.getState().getChats(rootPath), chat.id).length - 1
      if (!await ctx.confirm({
        title: t('workspace:sidebar.nav.chatMenu.deleteTitle', { title: chat.title }),
        body: workers > 0
          ? t('workspace:sidebar.nav.chatMenu.deleteBodyWorkers', { title: chat.title, count: workers })
          : t('workspace:sidebar.nav.chatMenu.deleteBody', { title: chat.title }),
        kept: workers > 0 ? t('workspace:sidebar.nav.chatMenu.deleteKeptWorkers') : t('workspace:sidebar.nav.chatMenu.deleteKept'),
        confirmLabel: t('workspace:sidebar.nav.chatMenu.deleteConfirm'),
      })) return
      await deleteChat(workspaceId, rootPath, chat.id)
      return
    }
  }
}
