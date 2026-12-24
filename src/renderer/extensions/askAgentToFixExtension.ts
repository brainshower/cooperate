// =============================================================================
// Ask the agent to fix an extension (REQ-018.2, REQ-035.3): a plain user
// message, as if the user typed it, to the chat that built the extension when
// that chat is in this workspace, and otherwise to a new chat here. One place
// finds the chat, reopens its window when that was closed, and delivers the
// message, for the broken panel and for the failed-upgrade notice alike.
// =============================================================================

import { create } from 'zustand'
import type { Chat } from '../../shared/types'
import type { UpgradeFailureNotice } from '../../shared/extensionData'
import { nativeActorId } from '../../shared/nativeActorId'
import { t } from '../../shared/i18n'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { openChat } from '../lib/agent/openChat'
import { resolvePanelLocation } from '../lib/workspace/panelReveal'
import { placementBesideOrigin } from '../lib/workspace/besideOrigin'
import { useCodingStore, forgetOwnSend } from '../../agent/renderer/codingStore'
import { codingClient } from '../../agent/renderer/codingClient'
import { directAgentKey, promptDirectChat } from '../../agent/renderer/directChatSession'

export interface BuildChatTarget {
  workspaceId: string
  /** The extension's name: a new chat is titled with it. */
  name: string
  /** Actor id of the chat that built the extension, or null. */
  buildChat: string | null
  /** The panel the request came from; a chat that has to open lands beside it. */
  originPanelId?: string
}

/** How long a reopened chat's window gets to start its own session before the
 *  message starts one itself. */
export const CHAT_START_WAIT_MS = 2000

/** The first line of an error, without the full stop the sentence adds itself. */
const firstLine = (error: string) => error.split('\n')[0].trim().replace(/[.\s]+$/, '')

/** "<Name> didn't load: <error>. Please fix it." */
export function extensionFixMessage(name: string, error: string): string {
  return t('extensions:states.broken.fixMessage', { name, error: firstLine(error) })
}

/** The message for an item whose upgrade failed: the extension, the item, the
 *  version, both formats and the error. */
export function upgradeFixMessage(notice: Pick<UpgradeFailureNotice, 'extensionName' | 'itemName' | 'version' | 'fromFormat' | 'toFormat' | 'error'>): string {
  return t('extensions:notice.fixMessage', {
    name: notice.extensionName, item: notice.itemName, version: notice.version, from: notice.fromFormat, to: notice.toFormat, error: firstLine(notice.error),
  })
}

const rootOf = (workspaceId: string) => useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? ''

async function loadedChats(rootPath: string): Promise<Chat[]> {
  if (!useChatsStore.getState().loadedRoots[rootPath]) await useChatsStore.getState().loadChats(rootPath)
  return useChatsStore.getState().getChats(rootPath)
}

/** Whether a window shows this chat, in this app window or another. */
function hasWindow(workspaceId: string, chat: Chat): boolean {
  const panelId = chat.hostPanelId
  if (!panelId) return false
  return !!resolvePanelLocation(workspaceId, panelId)
    || useWindowPanelStore.getState().panels.some(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)
}

function waitForSessionStart(agentKey: string): Promise<void> {
  const started = () => { const panel = useCodingStore.getState().panels[agentKey]; return !!panel && (panel.sessionReady || panel.sessionStarting) }
  if (started()) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); off(); resolve() }
    const timer = setTimeout(done, CHAT_START_WAIT_MS)
    const off = useCodingStore.subscribe(() => { if (started()) done() })
  })
}

/** Delivers `text` as the user's message to the building chat when it is one
 *  of this workspace's chats; otherwise to a new chat here. A chat whose window
 *  was closed is reopened first. Resolves true only once it was really sent. */
export async function deliverToBuildChat(target: BuildChatTarget, text: string): Promise<boolean> {
  const { workspaceId } = target
  const rootPath = rootOf(workspaceId)
  if (!rootPath) return false
  try {
    // A chat of another workspace has another actor id, so it is never found here.
    let chat = target.buildChat ? (await loadedChats(rootPath)).find(candidate => nativeActorId(workspaceId, candidate) === target.buildChat) : undefined
    const made = !chat
    if (!chat) chat = useChatsStore.getState().createChat(rootPath, target.name)
    let reopened = false
    if (!hasWindow(workspaceId, chat)) {
      const beside = target.originPanelId && resolvePanelLocation(workspaceId, target.originPanelId)
        ? { placement: placementBesideOrigin(workspaceId, target.originPanelId, 'cateAgent') } : {}
      if (!await openChat(workspaceId, rootPath, chat.id, beside)) {
        // No empty chat is left behind for a message that never went.
        if (made) useChatsStore.getState().removeChat(rootPath, chat.id)
        return false
      }
      reopened = true
    }
    const agentKey = directAgentKey(chat.id)
    if (reopened) await waitForSessionStart(agentKey)
    const panel = useCodingStore.getState().panels[agentKey]
    if (panel?.sessionReady) {
      // A live session takes the message as a typed one: it steers a turn in progress.
      const steering = panel.running ?? false
      const messageId = useCodingStore.getState().appendUser(agentKey, text, steering ? 'sending' : undefined)
      try {
        if (steering) await codingClient.steer(agentKey, text, undefined, messageId)
        else await codingClient.prompt(agentKey, text)
        return true
      } catch {
        forgetOwnSend(agentKey)
        if (steering) useCodingStore.getState().setUserDelivery(agentKey, messageId, 'failed')
        return false
      }
    }
    return await promptDirectChat(useChatsStore.getState().getChat(rootPath, chat.id) ?? chat, workspaceId, rootPath, text)
  } catch { return false }
}

// -----------------------------------------------------------------------------
// The broken panel's button: off once a fix was asked for, until the extension
// is reloaded or replaced. Kept outside the panel so every panel of the
// extension, and one closed and reopened, agree.
// -----------------------------------------------------------------------------

/** `asked`: the version a fix was sent for. `sending`: a message is on its way. */
export const useExtensionFixRequests = create<{ asked: Record<string, number>; sending: Record<string, true> }>(() => ({ asked: {}, sending: {} }))

/** Whether Ask the agent to fix is off for this extension at this version. */
export function fixAlreadyAsked(state: { asked: Record<string, number>; sending: Record<string, true> }, extensionId: string, version: number): boolean {
  return !!state.sending[extensionId] || state.asked[extensionId] === version
}

/** A reload (or a new version, which no longer matches) lets the user ask again. */
export function forgetExtensionFix(extensionId: string): void {
  const { [extensionId]: gone, ...asked } = useExtensionFixRequests.getState().asked
  if (gone !== undefined) useExtensionFixRequests.setState({ asked })
}

export interface ExtensionFixRequest extends BuildChatTarget {
  extensionId: string
  version: number
  error: string
}

/** Sends the fix message for a panel that didn't load. True once sent; the
 *  button then stays off for this version. A second press while one message is
 *  on its way sends nothing. */
export async function askAgentToFixExtension(request: ExtensionFixRequest): Promise<boolean> {
  const { extensionId, version } = request
  if (fixAlreadyAsked(useExtensionFixRequests.getState(), extensionId, version)) return false
  useExtensionFixRequests.setState(state => ({ sending: { ...state.sending, [extensionId]: true } }))
  const sent = await deliverToBuildChat(request, extensionFixMessage(request.name, request.error)).catch(() => false)
  useExtensionFixRequests.setState(state => {
    const { [extensionId]: _done, ...sending } = state.sending
    return { sending, asked: sent ? { ...state.asked, [extensionId]: version } : state.asked }
  })
  return sent
}
