import { subscribePanelHistory } from '../panelWriteHistory'
import { panelOwnershipEvent } from './interventions'
import { getWindowPanels, subscribeWindowPanels } from '../windowPanels'
import { onOptimizationCaptureStatus, optimizationCaptureStatus, recordJournalEvent } from './captureRuntime'
import { getWorkspaceInfo } from '../workspaceManager'
import { PanelJournal } from './panelEvents'
import { takePanelCloser } from './panelClosers'

export function joinedPanelServer(workspaceId: string): string | undefined {
  const connection = getWorkspaceInfo(workspaceId)?.connection
  return connection?.kind === 'server' ? connection.serverId : undefined
}

export const panelJournal = new PanelJournal(joinedPanelServer, panel => takePanelCloser(panel.panelId, !!getWorkspaceInfo(panel.workspaceId)))

export function registerPanelCapture(): void {
  let previous = optimizationCaptureStatus()
  subscribeWindowPanels(() => {
    if (optimizationCaptureStatus() !== 'off') panelJournal.update(getWindowPanels(), recordJournalEvent)
  })
  subscribePanelHistory((ws, record) => {
    if (optimizationCaptureStatus() === 'off' || record.kind !== 'ownership-change') return
    const panel = getWindowPanels().find(candidate => candidate.workspaceId === ws && candidate.panelId === record.targetId)
    if (!panel) return
    const event = panelOwnershipEvent(panel, record, panelJournal.spanFor(ws, panel.panelId), joinedPanelServer(ws))
    if (event) recordJournalEvent(event)
  })
  onOptimizationCaptureStatus(() => {
    const status = optimizationCaptureStatus()
    if (status === 'off') panelJournal.reset()
    else if (previous === 'off') panelJournal.seed(getWindowPanels())
    previous = status
  })
}
