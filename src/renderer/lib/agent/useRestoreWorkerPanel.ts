import { useEffect } from 'react'

/** Restored chats may mount before main receives their physical panel report. */
export function useRestoreWorkerPanel(enabled: boolean, workspaceId: string, panelId: string, parentActorId?: string): void {
  useEffect(() => {
    if (!enabled) return
    let settled = false
    const restore = () => {
      if (settled) return
      void window.electronAPI.workerPanelRestore?.({ workspaceId, panelId, parentActorId })
        .then(result => { if (result.ok) settled = true })
        .catch(() => {})
    }
    const unsubscribe = window.electronAPI.onWindowPanelsChanged?.(panels => {
      if (panels.some(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)) restore()
    })
    restore()
    return () => { settled = true; unsubscribe?.() }
  }, [enabled, workspaceId, panelId, parentActorId])
}
