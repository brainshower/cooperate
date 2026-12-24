// =============================================================================
// This main window tells main which workspaces it has, in order, and the one it
// shows (Remote Works Like Local REQ-025): a session saved at quit or at the
// last window's close holds each window as it was.
// =============================================================================

import { useAppStore } from '../../stores/appStore'

let installed = false

export function reportWindowWorkspaces(): void {
  if (installed) return
  installed = true
  let last = ''
  const send = () => {
    const state = useAppStore.getState()
    // Its order; main keeps the ones this window has (the list holds every window's).
    const mine = state.workspaces
    const report = { order: mine.map(workspace => workspace.id), selected: state.selectedWorkspaceId ?? null }
    // A workspace given a folder is told again: its folder is what is kept.
    const key = JSON.stringify([report, mine.map(workspace => workspace.rootPath ?? '')])
    if (key === last) return
    last = key
    window.electronAPI.windowWorkspacesState?.(report)
  }
  send()
  useAppStore.subscribe(send)
}
