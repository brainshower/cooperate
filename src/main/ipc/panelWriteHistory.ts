import { BrowserWindow, ipcMain } from 'electron'
import { PANEL_HUMAN_WRITE } from '../../shared/ipc-channels'
import { getWindowPanels } from '../windowPanels'
import { recordHumanPanelWrite } from '../panelWriteHistory'
import { notePanelCloser } from '../journal/panelClosers'

const HUMAN_ACTIONS = new Set(['click', 'type', 'navigate', 'rename', 'close'])

export function recordOwnedHumanPanelWrite(
  ownerWindowId: number,
  workspaceId: string | undefined,
  panelId: string,
  action: string,
): boolean {
  if (!workspaceId || !HUMAN_ACTIONS.has(action)) return false
  const owned = getWindowPanels().some((panel) =>
    panel.ownerWindowId === ownerWindowId
      && panel.workspaceId === workspaceId
      && panel.panelId === panelId,
  )
  if (!owned) return false
  // The person's close, sent just before the window drops the panel.
  if (action === 'close') notePanelCloser(panelId, { by: 'person' })
  return recordHumanPanelWrite(workspaceId, panelId, action) !== null
}

export function recordOwnedHumanPanelWriteByPanel(
  ownerWindowId: number,
  panelId: string,
  action: string,
): boolean {
  const panel = getWindowPanels().find((candidate) =>
    candidate.ownerWindowId === ownerWindowId && candidate.panelId === panelId,
  )
  return recordOwnedHumanPanelWrite(ownerWindowId, panel?.workspaceId, panelId, action)
}

export function registerPanelWriteHistoryHandlers(): void {
  ipcMain.on(PANEL_HUMAN_WRITE, (event, workspaceId: string, panelId: string, action: string) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || owner.isDestroyed()) return
    recordOwnedHumanPanelWrite(owner.id, workspaceId, panelId, action)
  })
}
