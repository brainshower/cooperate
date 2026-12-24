// Which panel a guest page or browser page shows, for the journal: a crash names it (crashCapture.ts)
// and a process sample names its extension or host (processSampling.ts).
import type { WebContents } from 'electron'

export interface PanelCrashContext {
  ws?: string
  panel: string
  windowId?: number
}

const panelContents = new WeakMap<WebContents, () => PanelCrashContext>()

export function associateJournalContents(contents: WebContents, scope: () => PanelCrashContext): void {
  panelContents.set(contents, scope)
}

/** The panel a page shows, if it was associated with one. */
export function journalContentsPanel(contents: WebContents): PanelCrashContext | undefined {
  try { return panelContents.get(contents)?.() } catch { return undefined }
}
