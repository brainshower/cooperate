// =============================================================================
// The folders whose layout the server app's model holds live (Always-On Server
// REQ-019): one a screen joined in this run. From then on the app's own window
// sends its changes as intents (model.ts) and its whole-layout saves no longer
// write `workspace.json`: the model is its one writer. No dependencies, so the
// save path can ask without importing the model.
// =============================================================================

import { folderKey } from './terminals'

const live = new Set<string>()

export function markLayoutLive(folder: string): boolean {
  const key = folderKey(folder)
  if (live.has(key)) return false
  live.add(key)
  return true
}

export function isLayoutLive(folder: string): boolean {
  return live.has(folderKey(folder))
}

export function clearLiveLayouts(): void {
  live.clear()
}
