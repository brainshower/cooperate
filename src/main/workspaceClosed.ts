// =============================================================================
// workspaceClosed — main's own signal that a workspace has been closed.
//
// Things main holds per workspace (a browser panel's page, for one) listen here
// and let go of it themselves, without waiting for a renderer to ask (phase 23
// REQ-015 AC4). No dependencies, so any main module can listen.
// =============================================================================

const listeners = new Set<(workspaceId: string) => void>()

/** Call `listener` with the id of each workspace main closes. */
export function onWorkspaceClosed(listener: (workspaceId: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Tell every listener a workspace is closed. One failing listener does not stop the rest. */
export function notifyWorkspaceClosed(workspaceId: string): void {
  for (const listener of [...listeners]) {
    try { listener(workspaceId) } catch { /* a listener's own failure is its own */ }
  }
}
