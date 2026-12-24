import type { PanelRevealTarget } from '../../../shared/panelRevealTarget'
import { requestBoardReveal, requestBoardRevealConfirmed } from '../../kanban/boardReveal'
import { getEditorSnapshotForPanel } from '../editor/activeEditorRegistry'
import { setPendingReveal } from '../editor/editorReveal'
import { useAppStore } from '../../stores/appStore'
import { useWindowPanelStore } from '../../stores/windowPanelStore'
import { requestChatJump } from '../../../agent/renderer/chatJumpRequests'

export function findResourcePanel(workspaceId: string, kind: 'board' | 'map', id: string): string | undefined {
  const field = kind === 'board' ? 'boardId' : 'mapId'
  const workspace = useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId)
  return Object.values(workspace?.panels ?? {}).find(panel => panel[field] === id)?.id
    ?? useWindowPanelStore.getState().panels.find(panel => panel.workspaceId === workspaceId && panel[field] === id)?.panelId
}

/** Deliver after reveal, including requests received from another window. */
export function applyPanelRevealTarget(workspaceId: string, panelId: string, target: PanelRevealTarget): void {
  const panel = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panels[panelId]
  if (typeof target.markdownPreview === 'boolean' && panel?.type === 'editor') {
    useAppStore.getState().setPanelMarkdownPreview(workspaceId, panelId, target.markdownPreview)
  }
  const options = target.comment !== undefined ? { comment: target.comment } : undefined
  if (target.nodeId && panel?.type === 'map') {
    if (target.attention) void requestBoardRevealConfirmed(panelId, target.nodeId, options)
    else requestBoardReveal(panelId, target.nodeId, options)
  }
  if (target.cardId && panel?.type === 'kanban') {
    if (target.attention) void requestBoardRevealConfirmed(panelId, target.cardId, options)
    else requestBoardReveal(panelId, target.cardId, options)
  }
  if (target.message && panel?.type === 'cateAgent') requestChatJump(target.message)
  if (target.line && panel?.type === 'editor' && !(target.markdownPreview ?? panel.markdownPreview)) {
    const snapshot = getEditorSnapshotForPanel(workspaceId, panelId)
    if (snapshot.editor && snapshot.model) {
      const line = Math.min(target.line, snapshot.model.getLineCount())
      snapshot.editor.setPosition({ lineNumber: line, column: 1 })
      snapshot.editor.revealLineInCenter(line)
    } else setPendingReveal(panelId, { line: target.line })
  }
}
