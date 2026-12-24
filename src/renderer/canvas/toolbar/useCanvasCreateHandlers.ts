// The toolbar's create handlers for one canvas: what Terminal, Browser,
// Document and Agent make is pinned to that canvas, not the workspace's primary
// one. Used by each canvas's own bar and by the right rail, which acts on the
// focused canvas (Toolbar and Sidebar REQ-012.2).

import { useMemo } from 'react'
import { useAppStore, type PanelPlacement } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel } from '../../stores/canvasStore'
import { ensureWorkspaceFolder } from '../../hooks/useShortcuts'
import { inheritedWorktreeFromSelection } from '../../lib/inheritWorktree'
import { seedAgentPanelWithWorktreeChat } from '../../../agent/renderer/seedWorktreeChat'

export interface CanvasCreateHandlers {
  onNewTerminal: () => void
  onNewBrowser: () => void
  onNewEditor: () => void
  onNewAgent: () => void
}

export function canvasCreateHandlers(workspaceId: string, canvasPanelId: string): CanvasCreateHandlers {
  const here = (): PanelPlacement => ({ target: 'canvas', canvasPanelId })
  const store = () => getOrCreateCanvasStoreForPanel(canvasPanelId)
  return {
    onNewTerminal: async () => {
      const wsId = await ensureWorkspaceFolder(workspaceId)
      if (!wsId) return
      // Open the new terminal in the same worktree as the terminal/agent
      // selected on this canvas (see inheritedWorktreeFromSelection).
      const app = useAppStore.getState()
      const wt = inheritedWorktreeFromSelection(store().getState(), app.getWorkspace(wsId)?.panels)
      const newId = app.createTerminal(wsId, undefined, undefined, here(), wt.cwd)
      if (newId && wt.worktreeId) app.setPanelWorktreeId(wsId, newId, wt.worktreeId)
    },
    onNewBrowser: async () => {
      const wsId = await ensureWorkspaceFolder(workspaceId)
      if (wsId) useAppStore.getState().createBrowser(wsId, undefined, undefined, here())
    },
    onNewEditor: async () => {
      const wsId = await ensureWorkspaceFolder(workspaceId)
      if (wsId) useAppStore.getState().createEditor(wsId, undefined, undefined, here())
    },
    onNewAgent: async () => {
      const wsId = await ensureWorkspaceFolder(workspaceId)
      if (!wsId) return
      const app = useAppStore.getState()
      const wt = inheritedWorktreeFromSelection(store().getState(), app.getWorkspace(wsId)?.panels)
      const newId = app.createCateAgent(wsId, undefined, here())
      const rootPath = app.getWorkspace(wsId)?.rootPath
      if (newId && rootPath && wt.worktreeId) {
        await seedAgentPanelWithWorktreeChat(wsId, rootPath, newId, wt.worktreeId)
      }
    },
  }
}

/** canvasCreateHandlers, stable while the canvas stays the same; none without one. */
export function useCanvasCreateHandlers(workspaceId: string, canvasPanelId: string | null): Partial<CanvasCreateHandlers> {
  return useMemo(
    () => (canvasPanelId ? canvasCreateHandlers(workspaceId, canvasPanelId) : {}),
    [workspaceId, canvasPanelId],
  )
}
