// REQ-007.4: the size the user gives a viewer on the canvas is remembered on
// the artifact, so it reopens at that size from any entry point. A screen that is
// watching sends nothing: the change came from the screen in control (GAP-010).
import { useEffect } from 'react'
import { collectPanelIds } from '../../shared/collectPanelIds'
import { peekCanvasStoreForPanel } from '../stores/canvasStore'
import { resolvePanelLocation } from '../lib/workspace/panelReveal'
import { watchingWorkspace } from '../lib/workspace/workspaceControl'

export const REMEMBER_SIZE_DELAY_MS = 500

export function useRememberSize(workspaceId: string, panelId: string, artifactId: string | undefined) {
  useEffect(() => {
    if (!artifactId) return
    const location = resolvePanelLocation(workspaceId, panelId)
    if (location?.kind !== 'canvas') return
    const store = peekCanvasStoreForPanel(location.canvasPanelId)
    if (!store) return
    const sizeOf = () => Object.values(store.getState().nodes).find(node => collectPanelIds(node.dockLayout).includes(panelId))?.size
    let last = sizeOf()
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = store.subscribe(() => {
      const size = sizeOf()
      if (!size || (last && size.width === last.width && size.height === last.height)) return
      last = size
      // Watching, the size is the screen in control's, which remembers it itself (INV-06).
      if (watchingWorkspace(workspaceId)) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void window.electronAPI.artifactSetSize({ workspaceId, artifactId, size: { width: size.width, height: size.height } }) }, REMEMBER_SIZE_DELAY_MS)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [workspaceId, panelId, artifactId])
}
