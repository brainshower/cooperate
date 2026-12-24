import { effectivePanelZoom } from '../lib/panelZoom'
import { panelTextScale } from '../lib/textScale'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { PanelZoomContext } from '../panelHeader/PanelZoomContext'
import { useRenderCount } from '../lib/perf/perfClient'
import React, { useCallback, useRef } from 'react'
import type { PanelState } from '../../shared/types'
import { getPanelDef, renderPanelComponent } from './registry'
import { PanelSuspense } from './PanelSuspense'
import { peekCanvasStoreForPanel } from '../stores/canvasStore'
import { collectPanelIds } from '../../shared/collectPanelIds'

interface PanelHostProps {
  panelId: string
  panels: Record<string, PanelState>
  workspaceId: string
  nodeId?: string
  zoomLevel?: number
  allowCanvas?: boolean
}

/** The sole renderer for panel records, shared by main and detached windows. */
function PanelHostImpl({
  panelId,
  panels,
  workspaceId,
  nodeId = '',
  zoomLevel = 1,
  allowCanvas = true,
}: PanelHostProps): React.ReactElement | null {
  useRenderCount('PanelHost')
  const panel = panels[panelId]
  const tabTextScale = useSettingsStore(state => state.tabTextScale)
  const canvasTextScale = useSettingsStore(state => state.canvasTextScale)
  const tabZoom = effectivePanelZoom(panel?.zoom, !!nodeId || panel?.type === 'browser' || panel?.type === 'canvas')
  const textScale = panelTextScale(panel?.type ?? '', !!nodeId, { tabTextScale,canvasTextScale })
  // xterm cannot live under CSS `zoom` (its WebGL canvas draws at the unzoomed
  // size and its hit-testing scales by the zoom), so a terminal is never
  // CSS-zoomed: it reads `zoom` from the context and scales its font instead.
  const contentZoom = panel?.type === 'terminal' ? 1 : tabZoom * textScale
  // REQ-031: the nested-canvas render callback reads the latest `panels` through
  // a ref so its identity depends on the workspace only — a record change no
  // longer hands every CanvasNodeWrapper a new callback prop.
  const panelsRef = useRef(panels)
  panelsRef.current = panels
  const renderPanelContent = useCallback(
    (childPanelId: string, childNodeId: string, childZoom: number) => (
      <PanelHost
        key={childPanelId}
        panelId={childPanelId}
        panels={panelsRef.current}
        workspaceId={workspaceId}
        nodeId={childNodeId}
        zoomLevel={childZoom}
        allowCanvas={false}
      />
    ),
    [workspaceId],
  )

  if (!panel) return null
  if (!allowCanvas && !getPanelDef(panel.type).canLiveOnCanvas) return null
  const content = renderPanelComponent(panel, {
    workspaceId,
    nodeId,
    zoomLevel,
    renderPanelContent,
  })
  return content ? (
    <PanelZoomContext.Provider value={{
      zoom: tabZoom,
      contentZoom,
      reset: () => useAppStore.getState().setPanelZoom(workspaceId, panel.id, 1),
    }}><div
      key={panel.id}
      data-panel-type={panel.type}
      data-panel-host={panel.id}
      data-workspace-id={workspaceId}
      className="flex h-full min-h-0 w-full min-w-0 flex-col" data-testid={panel.id == null ? undefined : 'panel-host-' + String(panel.id)}
    >
      <div data-panel-content={panel.id} style={{ zoom: contentZoom }} className="min-h-0 min-w-0 flex-1">
        <PanelSuspense>{content}</PanelSuspense>
      </div>
    </div></PanelZoomContext.Provider>
  ) : null
}

/** Panel ids rendered inside a canvas-type panel (every node's mini-dock). */
function childPanelIdsOf(canvasPanelId: string): string[] {
  const store = peekCanvasStoreForPanel(canvasPanelId)
  if (!store) return []
  const out: string[] = []
  for (const node of Object.values(store.getState().nodes)) out.push(...collectPanelIds(node.dockLayout))
  return out
}

/** REQ-031 (Research §4.5.2): the memo boundary between a CanvasNode re-render
 *  and the panel body beneath it. Compares this panel's record identity and the
 *  scalar props; a canvas-type panel also compares the identities of its
 *  children's records — and, because a child record can land in `panels` a
 *  tick before the canvas store knows the node, re-renders when the map itself
 *  changed (a superset of c3; recorded on the checklist). Never reads the
 *  global app store: the dock and detached windows pass their own `panels`. */
export function arePanelHostPropsEqual(prev: PanelHostProps, next: PanelHostProps): boolean {
  if (prev.panelId !== next.panelId || prev.workspaceId !== next.workspaceId) return false
  if ((prev.nodeId ?? '') !== (next.nodeId ?? '') || (prev.zoomLevel ?? 1) !== (next.zoomLevel ?? 1) || (prev.allowCanvas ?? true) !== (next.allowCanvas ?? true)) return false
  const a = prev.panels[prev.panelId]
  const b = next.panels[next.panelId]
  if (a !== b) return false
  if (b?.type === 'canvas' && prev.panels !== next.panels) {
    for (const id of childPanelIdsOf(next.panelId)) if (prev.panels[id] !== next.panels[id]) return false
    // A child record added before the canvas store has the node is not visible
    // through childPanelIdsOf yet; the map changed, so re-render to be safe.
    return false
  }
  return true
}

export const PanelHost = React.memo(PanelHostImpl, arePanelHostPropsEqual)
