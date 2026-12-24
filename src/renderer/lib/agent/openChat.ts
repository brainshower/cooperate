// Open a chat from a list: bring it into view if a Pi window shows it, or open
// it in a new Pi window holding just that chat. With a canvas in view it goes
// on that canvas (through the numbered placement spots); with a tab in view, or
// no canvas, or when asked for a tab, it opens as a tab next to the current one.
// The chat resumes from its saved session when the window starts it.
// A voice conversation has no window: it opens in the Voice view instead,
// whoever asks (a nav row, a search hit, the harness).
import { refuseWhileWatching } from '../workspace/workspaceControl'
import { useAppStore } from '../../stores/appStore'
import { useChatsStore } from '../../stores/chatsStore'
import type { PanelPlacement } from '../../stores/appStore/types'
import { createSeededChatPanel } from '../../drag/openChatDrop'
import { revealPanel } from '../workspace/panelReveal'
import { placementForOpen, type OpenWhere } from '../workspace/openPlacement'
import { openConversation } from '../../../agent/renderer/voice/stackActions'
import { openVoiceView } from '../../../agent/renderer/voice/voiceConversations'

import { getActivePanelId } from '../activePanel'
import { getPreferredWorkspaceCanvasPanelId } from '../workspace/canvasAccess'
import { useQuickPreview } from '../../../agent/renderer/QuickOutcomeLines'

export type { OpenWhere }

/** Where a new chat window opens; see placementForOpen. */
export function openChatPlacement(workspaceId: string, where: OpenWhere | boolean): PanelPlacement {
  return placementForOpen(workspaceId, where === true ? 'tab' : where === false ? 'auto' : where)
}

/** `placement` places a new window exactly (search results), skipping the spot picker. */
export async function openChat(workspaceId: string, rootPath: string, chatId: string, options: { asTab?: boolean; where?: OpenWhere; placement?: PanelPlacement } = {}): Promise<string | null> {
  const chats = useChatsStore.getState()
  if (!chats.loadedRoots[rootPath]) await chats.loadChats(rootPath)
  const chat = useChatsStore.getState().getChat(rootPath, chatId)
  if (!chat) return null
  if (chat.quick || chat.attachedToPanelId) {
    const panels = useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.panels
    if (!panels || refuseWhileWatching(workspaceId)) return null
    const subject = chat.quickSubject
    const parent = subject?.kind === 'chat' ? chats.getChat(rootPath, subject.id)?.hostPanelId : undefined
    let owner = Object.keys(panels).find(id => {
      const panel = panels[id]
      switch (subject?.kind) {
        case 'file': return panel.filePath === subject.id
        case 'artifact': return panel.artifactId === subject.id
        case 'extension': return panel.extensionItemId === subject.id
        case 'board': return panel.boardId === subject.id
        case 'map': return panel.mapId === subject.id
        case 'chat': return id === parent
        case 'panel': return id === subject.id
        default: return id === chat.attachedToPanelId
      }
    })
    // A file editor can remain open after its file has gone.
    if (owner && subject?.kind === 'file' && !await window.electronAPI.fsStat(subject.id, workspaceId).catch(() => null)) owner = undefined
    const active = getActivePanelId()
    const host = owner ?? getPreferredWorkspaceCanvasPanelId(workspaceId)
      ?? (active && panels[active] ? active : Object.keys(panels)[0])
    if (!host || !await revealPanel(workspaceId, host, { retry: true })) return null
    useQuickPreview.setState({ [host]: { id: chat.id, alone: !owner, after: panels[host].quickChats?.map(c => c.chatId) ?? [] } })
    return host
  }
  // Voice Chats in Nav INV-01: a voice conversation never gets a window.
  if (chat.voice) { openVoiceView(); openConversation(workspaceId, rootPath, chatId, 'nav'); return null }
  if (chat.hostPanelId && await revealPanel(workspaceId, chat.hostPanelId, { retry: true, chatId })) return chat.hostPanelId
  // Always-On Server REQ-020 AC2: nothing new opens while another screen is in control (the strip nudges).
  if (refuseWhileWatching(workspaceId)) return null
  const panelId = createSeededChatPanel(workspaceId, { chatId, rootPath }, undefined, options.placement ?? openChatPlacement(workspaceId, options.where ?? (options.asTab ? 'tab' : 'auto')))
  if (!panelId) return null
  // A worker's own lifetime is main's: its reopened window runs nothing until Continue.
  if (chat.workerManaged) useAppStore.getState().setPanelReopenedReadOnly(workspaceId, panelId, true)
  // The new window already holds this chat. Revealing it by chat would mark an
  // ended chat read-only; your own chat reopens ready to type.
  await revealPanel(workspaceId, panelId, { retry: true })
  return panelId
}
