// =============================================================================
// Open a chat search result at its message.
//
// The chat opens as it does from the sidebar: its window is brought forward
// wherever it is, or a new one opens on the current canvas, or as a tab with
// no canvas or when asked. Then the chat scrolls to the matching message,
// outlines it briefly and flashes the matched words. A chat deleted since the
// search opens nothing and returns a notice.
// =============================================================================

import type { WorkspaceSearchHit } from '../../shared/workspaceSearch'
import type { ChatMessageTarget } from '../../shared/panelRevealTarget'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { openChat } from '../lib/agent/openChat'
import { revealPanel, resolvePanelLocation } from '../lib/workspace/panelReveal'
import { requestChatJump } from '../../agent/renderer/chatJumpRequests'
import type { PanelPlacement } from '../stores/appStore'
import { searchHitPlacement } from './pinnedPlacement'
import { t } from '../../shared/i18n'

export interface OpenChatContext {
  workspaceId: string
  target?: 'canvas' | 'tab'
  /** The words searched for, flashed in the message. */
  query: string
  /** Told when the message could not be found once the chat opened. */
  onMessageMissing?: (notice: string) => void
}

export interface OpenChatDependencies {
  rootPath: (workspaceId: string) => string | undefined
  /** Opens the chat's window, or a new one at `placement`. */
  openChat: (workspaceId: string, rootPath: string, chatId: string, placement: PanelPlacement) => Promise<string | null>
  canvasPlacement: (workspaceId: string) => PanelPlacement | undefined
  /** True when the window is in this CoOperate window. */
  isLocal: (workspaceId: string, panelId: string) => boolean
  requestJump: (target: ChatMessageTarget, done: (found: boolean) => void) => void
  revealWithTarget: (workspaceId: string, panelId: string, target: ChatMessageTarget) => Promise<unknown>
  /** A voice conversation: it opens in the Voice view, not in a window. */
  isVoice?: (rootPath: string, chatId: string) => boolean
}

/** A new tab beside the canvas: the centre dock. */
const NEW_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

function defaultDependencies(): OpenChatDependencies {
  return {
    rootPath: workspaceId => useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.rootPath,
    openChat: (workspaceId, rootPath, chatId, placement) => openChat(workspaceId, rootPath, chatId, { placement }),
    canvasPlacement: workspaceId => searchHitPlacement(workspaceId, 'cateAgent'),
    isLocal: (workspaceId, panelId) => !!resolvePanelLocation(workspaceId, panelId),
    requestJump: requestChatJump,
    revealWithTarget: (workspaceId, panelId, message) => revealPanel(workspaceId, panelId, { retry: true, target: { message } }),
    isVoice: (rootPath, chatId) => !!useChatsStore.getState().getChat(rootPath, chatId)?.voice,
  }
}

/** A snippet is windowed with ellipses; its longest piece is real message text. */
function longestPiece(snippet: string): string {
  return snippet.split('…').map(piece => piece.trim()).sort((a, b) => b.length - a.length)[0] ?? ''
}

/** The message a hit names, or undefined for a title match. */
export function chatMessageTarget(hit: WorkspaceSearchHit, query: string): ChatMessageTarget | undefined {
  const chat = hit.chat
  if (!chat || chat.part === 'title') return undefined
  const terms = [...new Set(query.match(/[\p{L}\p{N}_]+/gu) ?? [])].slice(0, 20)
  return {
    chatId: chat.id,
    role: chat.part === 'user' ? 'user' : chat.part === 'webResult' || chat.part === 'pageRead' ? 'tool' : 'assistant',
    ...(chat.entryId ? { entryId: chat.entryId } : {}),
    ...(chat.toolCallId ? { toolCallId: chat.toolCallId } : {}),
    text: chat.part === 'webResult' || chat.part === 'pageRead' ? '' : longestPiece(hit.snippet).slice(0, 400),
    ...(terms.length ? { terms } : {}),
  }
}

/** Open a chat hit. Resolves to a notice when the chat is gone. */
export async function openSearchChat(hit: WorkspaceSearchHit, context: OpenChatContext, dependencies?: OpenChatDependencies): Promise<{ notice?: string }> {
  const chat = hit.chat
  if (!chat) return {}
  return openChatAt(chat.id, chatMessageTarget(hit, context.query), context, dependencies)
}

export async function openChatAt(chatId: string, message: ChatMessageTarget | undefined, context: OpenChatContext, dependencies?: OpenChatDependencies): Promise<{ notice?: string }> {
  const deps = dependencies ?? defaultDependencies()
  const rootPath = deps.rootPath(context.workspaceId)
  // Where search opens files: near the middle of the current canvas, or a tab.
  const placement = (context.target === 'tab' ? undefined : deps.canvasPlacement(context.workspaceId)) ?? NEW_TAB
  const panelId = rootPath ? await deps.openChat(context.workspaceId, rootPath, chatId, placement) : null
  // No window: the chat is gone, unless it is a voice conversation, which openChat showed in the Voice view.
  if (!panelId && !(rootPath && deps.isVoice?.(rootPath, chatId))) return { notice: t('workspace:search.chat.gone') }
  if (!message) return {}
  if (!panelId || deps.isLocal(context.workspaceId, panelId)) {
    deps.requestJump(message, found => { if (!found) context.onMessageMissing?.(t('workspace:search.chat.messageGone')) })
  } else {
    // In another CoOperate window: the target travels with the reveal.
    await deps.revealWithTarget(context.workspaceId, panelId, message)
  }
  return {}
}
