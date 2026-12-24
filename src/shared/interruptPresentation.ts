import type { Interrupt, WindowPanelReport } from './types'

export function hasSharedAnswer(record: Interrupt): boolean {
  // An install or replace is answered only on its Needs input row (Extensions REQ-011.9).
  if (record.payload && 'extensionApproval' in record.payload) return false
  if (record.payload && ('toolApproval' in record.payload || 'toolQuestion' in record.payload)) return true
  return record.reason !== 'comment-reply' && record.reason !== 'inform' && record.source !== 'terminal-hook'
    && (record.reason === 'acquire' || record.reason === 'join-request' || record.reason === 'claim-return-request'
      || ['cate-ask', 'ask_user', 'extension-dialog'].includes(record.source))
}

export type PresentationPanel = Pick<WindowPanelReport, 'panelId' | 'workspaceId' | 'boardId' | 'mapId' | 'focused' | 'url' | 'filePath'>
  & Partial<Pick<WindowPanelReport, 'type'>>

export function isTerminalOwnershipRequest(record: Interrupt, panels: readonly PresentationPanel[] = []): boolean {
  return record.reason === 'claim-return-request' && 'panelId' in record.payload
    && (('initialClaim' in record.payload && record.payload.initialClaim === true)
      || record.concernedWindow?.type === 'terminal'
      || panels.some(panel => panel.workspaceId === record.workspaceId && panel.panelId === record.surfaceId && panel.type === 'terminal'))
}

/** Resource identity survives closing/reopening its window. Prefer the active copy. */
export function interruptConcernedPanel(record: Interrupt, panels: readonly PresentationPanel[]): string | undefined {
  const boardId = record.sourceBoardId ?? (record.payload && 'boardId' in record.payload ? record.payload.boardId : undefined)
  const mapId = record.payload && 'mapId' in record.payload ? record.payload.mapId : undefined
  const matches = panels.filter(panel => panel.workspaceId === record.workspaceId
    && ((boardId && panel.boardId === boardId) || (mapId && panel.mapId === mapId)
      || (record.concernedWindow?.url && panel.url === record.concernedWindow.url) || (record.concernedWindow?.filePath && panel.filePath === record.concernedWindow.filePath)))
  return (matches.find(panel => panel.focused) ?? matches[0])?.panelId ?? record.surfaceId
}

/** Concerned window first, then the asker's window. Visibility is not existence. */
export function interruptPresentationPanel(record: Interrupt, exists: (id: string) => boolean, panels: readonly PresentationPanel[] = []): string | undefined {
  const concerned = interruptConcernedPanel(record, panels)
  const preferAsker = record.actor?.id.startsWith('cate-agent:') && isTerminalOwnershipRequest(record, panels)
  return (preferAsker ? [record.askerPanelId, concerned] : [concerned, record.askerPanelId])
    .find((id): id is string => !!id && exists(id))
}
