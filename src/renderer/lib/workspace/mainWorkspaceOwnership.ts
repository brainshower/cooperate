// Only the main window that acquired a workspace may materialize its layout.
// Other workspaces in appStore are metadata from the shared workspace list.
const owned = new Set<string>()

export function ownMainWorkspace(id: string): void {
  owned.add(id)
}

export function forgetMainWorkspace(id: string): void {
  owned.delete(id)
}

export function ownsMainWorkspace(id: string): boolean {
  return owned.has(id) || typeof window === 'undefined' || !window.electronAPI?.workspaceActivate
}

/** The Navigator is a portal of the main renderer, so use its host's id. */
export function inThisWindow(workspace: { id: string; holderWindowId?: number }): boolean {
  if (owned.has(workspace.id)) return true
  return workspace.holderWindowId === undefined
    ? ownsMainWorkspace(workspace.id)
    : workspace.holderWindowId === window.electronAPI?.contextWindowId?.()
}
