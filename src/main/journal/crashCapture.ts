import { BrowserWindow, type App } from 'electron'
import { getWindowPanels } from '../windowPanels'
import { optimizationCaptureActive, recordJournalEvent } from './captureRuntime'
import type { JournalInput } from './envelope'

import { journalContentsPanel } from './contentsPanels'

export { associateJournalContents } from './contentsPanels'

function crashContext(windowId?: number, ws?: string) {
  const panels = getWindowPanels().filter(panel =>
    windowId !== undefined ? panel.ownerWindowId === windowId : ws === undefined || panel.workspaceId === ws)
  return {
    activePanels: [...new Set(panels.map(panel => panel.panelId))],
    activeAgents: [...new Set(panels.flatMap(panel => panel.hostedActorIds ?? []))]
  }
}

function observeCrash(reason: string, capture: () => JournalInput): void {
  if (reason === 'clean-exit' || !optimizationCaptureActive()) return
  try { recordJournalEvent(capture()) }
  catch { /* Recovery and the other Electron event listeners must still run. */ }
}

export function registerCrashCapture(app: App): void {
  app.on('render-process-gone', (_event, contents, details) => {
    observeCrash(details.reason, () => {
      const surface = journalContentsPanel(contents)
      const window = BrowserWindow.fromWebContents(contents) ?? (contents.hostWebContents && BrowserWindow.fromWebContents(contents.hostWebContents))
      const { ws, panel } = surface ?? {}
      return {
        kind: 'app.crash', ...(ws && { ws }), ...(panel && { panel }),
        data: {
          process: 'renderer', reason: details.reason, exitCode: details.exitCode,
          ...crashContext(surface?.windowId ?? window?.id, ws),
        }
      }
    })
  })

  app.on('child-process-gone', (_event, details) => {
    observeCrash(details.reason, () => ({
      kind: 'app.crash', data: {
        process: details.type, reason: details.reason, exitCode: details.exitCode, ...crashContext()
      }
    }))
  })

  app.on('browser-window-created', (_event, window) => {
    let started: number | undefined
    window.on('unresponsive', () => { started ??= performance.now() })
    window.on('responsive', () => {
      if (started === undefined) return
      const ms = performance.now() - started
      started = undefined
      try { recordJournalEvent({ kind: 'app.hang', data: { ms } }) }
      catch { /* Keep Electron's event delivery independent of the journal. */ }
    })
  })
}
