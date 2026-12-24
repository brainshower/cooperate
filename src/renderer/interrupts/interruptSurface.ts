import type { Interrupt } from '../../shared/types'
import { interruptConcernedPanel, interruptPresentationPanel, isTerminalOwnershipRequest } from '../../shared/interruptPresentation'
import { directAgentKey } from '../../agent/renderer/directChatSession'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { collectPanelIds } from '../../shared/collectPanelIds'
import { peekCanvasStoreForPanel } from '../stores/canvasStore'
import { resolvePanelLocation } from '../lib/workspace/panelReveal'

export function chatFor(record: Interrupt) {
  const workspace = useAppStore.getState().workspaces.find(candidate => candidate.id === record.workspaceId)
  if (!workspace) return undefined
  const prefix = `cate-agent:${record.workspaceId}:`
  const chat = useChatsStore.getState().getChats(workspace.rootPath).find(candidate =>
    candidate.workerIdentity?.actorId === record.actor.id
      || (record.actor.id.startsWith(prefix) && directAgentKey(candidate.id) === record.actor.id.slice(prefix.length)))
  return chat ? { chat, workspace } : undefined
}

function panelElement(workspaceId: string, panelId: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[data-panel-host], [data-terminal-panel-id]')]
    .find(element => element.dataset.workspaceId === workspaceId
      && (element.dataset.panelHost === panelId || element.dataset.terminalPanelId === panelId))
}

export function presentationPanels(workspaceId: string) {
  const local = useAppStore.getState().workspaces.find(w => w.id === workspaceId)
  return [...Object.values(local?.panels ?? {}).map(panel => ({ ...panel, panelId: panel.id, workspaceId })), ...useWindowPanelStore.getState().panels]
}

export function presentationHost(workspaceId: string, panelId?: string): string {
  const nodeId = panelId && panelElement(workspaceId, panelId)?.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
  const location = panelId ? resolvePanelLocation(workspaceId, panelId) : undefined
  const storedNodeId = panelId && location?.kind === 'canvas' ? Object.values(peekCanvasStoreForPanel(location.canvasPanelId)?.getState().nodes ?? {}).find(node => collectPanelIds(node.dockLayout).includes(panelId))?.id : undefined
  const hostNodeId = nodeId ?? storedNodeId
  return `${workspaceId}:${hostNodeId ? `node:${hostNodeId}` : panelId ?? 'sidebar-chat'}`
}

export function answerSurface(record: Interrupt) {
  const match = chatFor(record)
  const chatElement = match && [...document.querySelectorAll<HTMLElement>('[data-interrupt-chat]')]
    .find(element => element.dataset.workspaceId === record.workspaceId && element.dataset.interruptChat === directAgentKey(match.chat.id))
  const exists = (id: string) => !!panelElement(record.workspaceId, id)
    || !!resolvePanelLocation(record.workspaceId, id)
    || !!useAppStore.getState().workspaces.find(workspace => workspace.id === record.workspaceId)?.panels[id]
    || useWindowPanelStore.getState().panels.some(panel => panel.workspaceId === record.workspaceId && panel.panelId === id)
  const panels = presentationPanels(record.workspaceId)
  const chatHost = match?.chat.attachedToPanelId ?? match?.chat.hostPanelId
  const askerPanelId = isTerminalOwnershipRequest(record, panels) ? chatHost ?? record.askerPanelId : record.askerPanelId ?? chatHost
  const panelId = interruptPresentationPanel({ ...record, askerPanelId }, exists, panels)
  const panel = panelId ? panelElement(record.workspaceId, panelId) : undefined
  const ownChat = !!match && (!panelId || panelId === chatHost || panelId === record.askerPanelId)
  const element = panel ?? (ownChat ? chatElement?.closest<HTMLElement>('[data-cate-agent-host="sidebar"]') ?? chatElement : undefined)
  const concerned = interruptConcernedPanel(record, panels)
  const about = concerned && concerned !== panelId ? concerned : !concerned ? record.sourceBoardId ?? (record.payload && 'boardName' in record.payload ? record.payload.boardName : record.payload && 'mapName' in record.payload ? record.payload.mapName : undefined) : undefined
  return { panelId, match: ownChat ? match : undefined, element, about, exists: !!panelId || !!match,
    host: presentationHost(record.workspaceId, panelId ?? (match ? undefined : 'window')) }
}

/** Screen coordinates clipped by both viewport and scrolling/hidden ancestors. */
export function visibleAnswerRect(element: HTMLElement | undefined): { left: number; top: number; width: number; height: number } | undefined {
  if (!element?.isConnected) return undefined
  const rect = element.getBoundingClientRect()
  let left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right)
  let top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom)
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    if (parent.hidden || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return undefined
    if (parent !== element) {
      const bounds = parent.getBoundingClientRect()
      if (/hidden|clip|auto|scroll/.test(style.overflowX || style.overflow)) {
        left = Math.max(left, bounds.left); right = Math.min(right, bounds.right)
      }
      if (/hidden|clip|auto|scroll/.test(style.overflowY || style.overflow)) {
        top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom)
      }
    }
  }
  // Floating sidebar flyouts (Workspace, Explorer) sit above panel content on
  // one window edge. The frame must leave them clickable, so cut their width
  // off whichever side of the rect they cover.
  for (const flyout of document.querySelectorAll<HTMLElement>('[data-sidebar-flyout]')) {
    const style = getComputedStyle(flyout)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' || style.pointerEvents === 'none') continue
    const bounds = flyout.getBoundingClientRect()
    if (bounds.right <= left || bounds.left >= right || bounds.bottom <= top || bounds.top >= bottom) continue
    if (bounds.left - left >= right - bounds.right) right = Math.min(right, bounds.left)
    else left = Math.max(left, bounds.right)
  }
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : undefined
}
