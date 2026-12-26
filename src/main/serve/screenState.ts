// =============================================================================
// A joined screen's own state, kept on this computer (Always-On Server REQ-019
// §7.3 "session.json is per screen and kept on that computer", REQ-022 AC2, AC3).
//
// The server app holds a joined workspace's layout and writes its files; this
// computer never writes them. What is this screen's own (each canvas's zoom and
// view position, each panel's zoom, its detached dock windows) is kept here,
// keyed by the workspace's locator (the server's address and the folder), and laid
// over what the server gives back when the workspace is loaded again.
//
// Pure functions; the store is workspaceStateStore.ts's `screen-states.json`.
// =============================================================================

import type { CanvasSnapshot, Point, ProjectSessionFile, ProjectSessionPanel, ProjectWorkspaceFile } from '../../shared/types'

export interface ScreenState {
  closedCanvasIds?: string[]
  /** Each canvas's view on this screen, by canvas panel id. */
  views: Record<string, { zoomLevel: number; viewportOffset: Point }>
  /** Each panel's own zoom on this screen, by panel id. */
  panelZooms: Record<string, number>
  /** This screen's detached dock windows of the workspace. */
  dockWindows?: ProjectSessionFile['dockWindows']
}

/** What of a joined screen's save is its own. */
export function screenStateOf(workspace: ProjectWorkspaceFile | null | undefined, session: ProjectSessionFile | null | undefined): ScreenState {
  const views: ScreenState['views'] = {}
  for (const [id, canvas] of Object.entries(workspace?.canvases ?? {})) {
    if (!canvas || typeof canvas.zoomLevel !== 'number' || !canvas.viewportOffset) continue
    views[id] = { zoomLevel: canvas.zoomLevel, viewportOffset: { x: canvas.viewportOffset.x, y: canvas.viewportOffset.y } }
  }
  const panelZooms: ScreenState['panelZooms'] = {}
  for (const [id, panel] of Object.entries(session?.panels ?? {})) {
    if (typeof panel?.zoom === 'number' && Number.isFinite(panel.zoom)) panelZooms[id] = panel.zoom
  }
  return { views, panelZooms, ...(session?.closedCanvasIds?.length ? { closedCanvasIds: session.closedCanvasIds } : {}), ...(session?.dockWindows?.length ? { dockWindows: session.dockWindows } : {}) }
}

/**
 * The workspace as the server gives it, with this screen's own state laid over:
 * each canvas still there keeps this screen's view, each panel its zoom, and the
 * dock windows are this screen's (never the server window's).
 */
export function withScreenState(
  loaded: { workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null },
  screen: ScreenState | null,
): { workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null } {
  const canvases: Record<string, CanvasSnapshot> | undefined = loaded.workspace.canvases
    ? Object.fromEntries(Object.entries(loaded.workspace.canvases).map(([id, canvas]) => {
      const view = screen?.views[id]
      return [id, view ? { ...canvas, zoomLevel: view.zoomLevel, viewportOffset: view.viewportOffset } : canvas]
    }))
    : undefined
  const serverSession = loaded.session
  const panels: Record<string, ProjectSessionPanel> = {}
  for (const [id, panel] of Object.entries(serverSession?.panels ?? {})) {
    const { zoom: _theServerWindows, ...facts } = panel
    panels[id] = facts
  }
  for (const [id, zoom] of Object.entries(screen?.panelZooms ?? {})) panels[id] = { ...(panels[id] ?? { panelId: id }), zoom }
  const { closedCanvasIds: _hostTabs, dockWindows: _theServerWindowsDocks, ...rest } = serverSession ?? { version: 1 as const, panels: {} }
  return {
    workspace: canvases ? { ...loaded.workspace, canvases } : loaded.workspace,
    session: { ...rest, panels, ...(screen?.closedCanvasIds?.length ? { closedCanvasIds: screen.closedCanvasIds } : {}), ...(screen?.dockWindows?.length ? { dockWindows: screen.dockWindows } : {}) },
  }
}
