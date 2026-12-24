import { subscribeAgentOverviews } from '../stores/agentOverviewStore'
import { discardRelatedForCanvas } from '../stores/showRelatedStore'
import { attachRequestPointers } from '../stores/requestPointerStore'
// =============================================================================
// CanvasPanel — a full canvas workspace that lives as a panel in any dock zone.
// Each instance gets its own CanvasStore for independent viewport/zoom/nodes.
// Every canvas panel resolves its store from the renderer session by panel id.
// =============================================================================

import React, { useMemo, useCallback, useEffect, useContext } from 'react'
import { useRenderCount, perfCount } from '../lib/perf/perfClient'
import { getOrCreateCanvasStoreForPanel, useNodeCount, useVisibleNodeIds, selectOnScreenNodeIds } from '../stores/canvasStore'
import { useStagedVisibleNodeIds } from './useStagedVisibleNodeIds'
import { useFinalizeUnmountedExits } from '../canvas/unmountedExits'
import { CanvasStoreProvider, useCanvasStoreContext, useCanvasStoreApi } from '../stores/CanvasStoreContext'
import { focusedNodeId } from '../stores/canvas/selectionModel'
import Canvas from '../canvas/Canvas'
import { ToolCreationProvider } from '../canvas/ToolCreation'
import CanvasNode from '../canvas/CanvasNode'
import CanvasToolbar from '../canvas/CanvasToolbar'
import MinimapButton from '../canvas/MinimapButton'
import { canvasCreateHandlers } from '../canvas/toolbar/useCanvasCreateHandlers'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useSettingsStore } from '../stores/settingsStore'
import { NodeErrorBoundary } from '../ui/NodeErrorBoundary'
import { EmptyCanvasOverlay } from './EmptyCanvasOverlay'
import { SwitcherOverlay } from '../canvas/switcher/SwitcherOverlay'
import { ActivityNotice } from '../canvas/relations/ActivityNotice'
import type { PanelType, Point, DockLayoutNode } from '../../shared/types'
import { useAppStore, type PanelPlacement } from '../stores/appStore'
import { useNodePanelRecords, useOrphanPanelIds } from '../canvas/nodeWorkspaceSelectors'
import type { StoreApi } from 'zustand'
import { useKeepMountedPanelIds } from './keepMountedPanels'
import { setActivePanel } from '../lib/activePanel'
import type { DockStore } from '../stores/dockStore'
import {
  registerNodeDockStore,
  unregisterNodeDockStore,
  getOrCreateNodeDockStore,
  findNodeDockStore,
  findNodeIdForDockStore,
} from './nodeDockRegistry'
import { getPanelDef } from '../panels/registry'
import { activeDockPanelId } from '../../shared/collectPanelIds'
import { StartCard } from '../help/StartCard'

// Re-export the lookup helpers so existing callers (drag dispatcher, drop
// resolver) keep working through the same import path. New code should import
// directly from './nodeDockRegistry' to skip the heavy CanvasPanel module.
export { findNodeDockStore, findNodeIdForDockStore }

interface CanvasPanelProps {
  panelId: string
  workspaceId: string
  nodeId: string
  /** Render function for panel content inside canvas nodes */
  renderPanelContent?: (panelId: string, nodeId: string, zoomLevel: number) => React.ReactNode
}

// ---------------------------------------------------------------------------
// CanvasNodeWrapper — reads its own node slice so re-renders stay local
// ---------------------------------------------------------------------------

function collectLayoutPanelIds(n: DockLayoutNode | null): string[] {
  if (!n) return []
  if (n.type === 'tabs') return n.panelIds
  const out: string[] = []
  for (const c of n.children) out.push(...collectLayoutPanelIds(c))
  return out
}

const CanvasNodeWrapper = React.memo(({ nodeId, canvasPanelId, renderPanelContent }: {
  nodeId: string
  canvasPanelId: string
  renderPanelContent?: (panelId: string, nodeId: string, zoomLevel: number) => React.ReactNode
}) => {
  useRenderCount('CanvasNodeWrapper')
  useEffect(() => { perfCount('nodeMount'); return () => perfCount('nodeUnmount') }, [])
  const node = useCanvasStoreContext((s) => s.nodes[nodeId])
  const isFocused = useCanvasStoreContext((s) => focusedNodeId(s) === nodeId)
  const canvasStoreApi = useCanvasStoreApi()

  // ------------------------------------------------------------------
  // Create (or reuse) the per-node DockStore, keyed by canvasPanelId:nodeId
  // ------------------------------------------------------------------
  const storeKey = `${canvasPanelId}:${nodeId}`
  const dockStoreApi = useMemo<StoreApi<DockStore>>(() => {
    return getOrCreateNodeDockStore(canvasPanelId, nodeId, node?.dockLayout ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey]) // intentionally omit node.dockLayout — seed only on first creation

  // ------------------------------------------------------------------
  // Mirror the live per-node DockStore (the runtime editing authority) into
  // canvasStore.node.dockLayout, and auto-remove the node when its mini-dock
  // empties out.
  //
  // node.dockLayout is the canonical PERSISTED projection of the layout: it is
  // what history snapshots capture (undo/redo), what off-screen/unmounted nodes
  // read back through getNodeDockLayout, and what is written to disk. Keeping it
  // in lock-step with the live store here means it can never drift — readers go
  // through one resolver (getNodeDockLayout: live while mounted, this projection
  // otherwise) and the two always agree. (R3's persistence work made this
  // projection actually round-trip to disk; this keeps it current in memory.)
  // ------------------------------------------------------------------
  useEffect(() => {
    const unsubscribe = dockStoreApi.subscribe((state, prev) => {
      const layout = state.zones.center.layout
      const prevLayout = prev.zones.center.layout
      if (layout === prevLayout) return

      if (layout === null) {
        canvasStoreApi.getState().removeNode(nodeId)
      } else {
        canvasStoreApi.getState().setNodeDockLayout(nodeId, layout)
      }
    })
    return unsubscribe
  }, [dockStoreApi, canvasStoreApi, nodeId])

  // ------------------------------------------------------------------
  // Cleanup: drop from module map when this node unmounts
  // ------------------------------------------------------------------
  useEffect(() => {
    // StrictMode replays setup after cleanup without rerunning the memo.
    // Restore the same store the mounted DockProvider is using.
    registerNodeDockStore(canvasPanelId, nodeId, dockStoreApi)
    return () => {
      unregisterNodeDockStore(canvasPanelId, nodeId)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey])

  // ------------------------------------------------------------------
  // Sweep orphan panel IDs from this mini-dock's layout — IDs that don't
  // exist in ws.panels (e.g. session-restore mismatch, panel cleanup that
  // missed canvas-node layouts). These render as a generic "Panel" tab
  // with the editor icon because the panel record can't be resolved.
  // Watch the workspace's panels record reactively so a panel that's
  // added later (e.g. async restore) doesn't get pruned by an early run.
  // ------------------------------------------------------------------
  // REQ-035: subscribe to THIS node's orphan set (shallow), not the whole
  // panels map — the map changes on every record write anywhere.
  const layoutPanelIds = useMemo(() => collectLayoutPanelIds(node?.dockLayout ?? null), [node?.dockLayout])
  const orphans = useOrphanPanelIds(layoutPanelIds)
  useEffect(() => {
    if (orphans.length === 0) return
    const layout = dockStoreApi.getState().zones.center.layout
    if (!layout) return
    for (const id of orphans) {
      try { dockStoreApi.getState().undockPanel(id) } catch { /* ignore */ }
    }
  }, [orphans, dockStoreApi])

  // Read the live zoom lazily so this callback identity stays STABLE across
  // zoom frames — re-rendering it on every frame would re-render CanvasNode.
  // Only TerminalPanel actually consumes zoom, and it reads it reactively from
  // the canvas store context itself, so the value passed here is incidental.
  const renderPanel = useCallback(
    (panelId: string) =>
      renderPanelContent?.(panelId, nodeId, canvasStoreApi.getState().zoomLevel) ?? null,
    [renderPanelContent, nodeId, canvasStoreApi],
  )
  // The active tab's record (title) — one record, identity-compared.
  const firstPanelIdForTitle = node ? activeDockPanelId(node.dockLayout) : undefined
  const firstPanelRecords = useNodePanelRecords(useMemo(() => (firstPanelIdForTitle ? [firstPanelIdForTitle] : []), [firstPanelIdForTitle]))

  if (!node) return null

  const firstPanelId = activeDockPanelId(node.dockLayout)
  const firstPanel = firstPanelId ? firstPanelRecords[0] : undefined

  return (
    <NodeErrorBoundary nodeId={node.id}>
      <CanvasNode
        nodeId={node.id}
        canvasPanelId={canvasPanelId}
        isFocused={isFocused}
        dockStoreApi={dockStoreApi}
        renderPanel={renderPanel}
        title={firstPanel?.title}
      />
    </NodeErrorBoundary>
  )
})

// ---------------------------------------------------------------------------
// CanvasPanel
// ---------------------------------------------------------------------------

export default function CanvasPanel({ panelId, workspaceId, renderPanelContent }: CanvasPanelProps) {
  useRenderCount('CanvasPanel')
  // The floating bar shows in Bottom position, and always in a detached window,
  // which has no right sidebar (Toolbar and Sidebar REQ-011.1, REQ-014).
  const windowType = useContext(WindowTypeContext)
  const toolbarPosition = useSettingsStore((s) => s.toolbarPosition)
  const showToolbar = windowType === 'dock' || toolbarPosition !== 'right'
  useEffect(() => subscribeAgentOverviews(workspaceId), [workspaceId])
  useEffect(() => () => {
    discardRelatedForCanvas(panelId)
  }, [panelId])
  // Each canvas panel gets a stable, unique store keyed by panelId.
  const store = useMemo(() => getOrCreateCanvasStoreForPanel(panelId), [panelId])
  useEffect(() => attachRequestPointers(panelId, workspaceId), [panelId, workspaceId, store])

  useEffect(() => {
    setActivePanel(panelId)
  }, [panelId])

  const handlePointerDown = useCallback(() => {
    // A canvas IS the active panel (it's a center-zone dock tab). Runs on the
    // bubble phase, AFTER the containing dock stack's capture handler set the
    // stack's active tab — for the canvas's own stack that's this same canvas
    // panel, so they agree; clicking a sibling docked pane keeps that pane.
    // Canvas-type active → placement derives to the default canvas placement.
    setActivePanel(panelId)
  }, [panelId])

  // `nodeCount` counts every node regardless of visibility — the "canvas
  // empty" welcome page and the toolbar gate on it (REQ-021: a count, not a
  // sorted id list, so pan frames never re-sort the nodes).
  // `visibleNodeIds` is viewport-culled: we only mount CanvasNodeWrapper for
  // nodes whose bbox overlaps the visible canvas rect (plus a 1-screen margin),
  // so off-screen terminals/editors don't hold live xterm/Monaco instances.
  // `keepMountedPanelIds` lets the cull exempt webview-backed nodes (extensions)
  // so panning them off-screen doesn't unmount the guest and reset its session
  // state. It's a stable, membership-keyed set (see useKeepMountedPanelIds) so
  // unrelated panel churn (titles, dirty flags) never re-runs the cull.
  const nodeCount = useNodeCount(store)
  const keepMountedPanelIds = useKeepMountedPanelIds(workspaceId)
  const visibleNodeIds = useVisibleNodeIds(store, keepMountedPanelIds)
  // REQ-022: the nodes in view mount first, six per frame; the others after them, one at a time.
  const inView = useMemo(() => ({ ids: () => selectOnScreenNodeIds(store.getState()), subscribe: store.subscribe }), [store])
  const mountedNodeIds = useStagedVisibleNodeIds(visibleNodeIds, inView)
  // A closed node out of view has no CanvasNode to play its exit: it goes at once.
  useFinalizeUnmountedExits(store, mountedNodeIds)
  const workspaceRootPath = useAppStore(
    (s) => s.workspaces.find((w) => w.id === workspaceId)?.rootPath ?? '',
  )

  // Pin interactive creates to THIS canvas so a node made from this panel's
  // toolbar / right-click menu lands here, not on the workspace's primary canvas.
  const here = useCallback(
    (): PanelPlacement => ({ target: 'canvas', canvasPanelId: panelId }),
    [panelId],
  )

  const onCreateAtPoint = useCallback(
    (type: PanelType, canvasPoint: Point) => {
      getPanelDef(type).create({ workspaceId, canvasPoint, placement: here() })
    },
    [workspaceId, here],
  )

  const { onNewTerminal, onNewBrowser, onNewEditor, onNewAgent } = useMemo(
    () => canvasCreateHandlers(workspaceId, panelId),
    [workspaceId, panelId],
  )

  return (
    <CanvasStoreProvider store={store}>
      <ToolCreationProvider workspaceId={workspaceId} canvasPanelId={panelId}>
      {/* `isolate` keeps the toolbar/minimap's z-50 contained within this panel
          so it can never paint over the z-20 sidebar overlays. Without it the
          z-50 escapes to the root stacking context and renders on top of the
          sidebars — visible when the toolbar overflows its inset box on small
          or split-view screens. Behind-the-sidebar is the intended layering. */}
      <div data-canvas-area className="relative w-full h-full isolate" onPointerDown={handlePointerDown}>
        {nodeCount === 0 && (
          <div data-testid="empty-canvas-cards" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 pointer-events-none">
            <StartCard workspaceId={workspaceId} />
            {workspaceRootPath && <EmptyCanvasOverlay workspaceId={workspaceId} panelId={panelId} canvasApi={store} />}
          </div>
        )}

        <Canvas workspaceId={workspaceId} onCreateAtPoint={onCreateAtPoint} panelId={panelId}>
          {mountedNodeIds.map((nId) => (
            <CanvasNodeWrapper
              key={nId}
              nodeId={nId}
              canvasPanelId={panelId}
              renderPanelContent={renderPanelContent}
            />
          ))}
        </Canvas>

        {/* Shown in Bottom position, the welcome page included, so Voice is
            one click away on a new workspace (Toolbar and Sidebar REQ-001 AC5).
            Creating from it there asks for a folder first
            (ensureWorkspaceFolder). In Right position the right sidebar holds
            the same buttons instead. */}
        {showToolbar && (
          <CanvasToolbar
            canvasPanelId={panelId}
            workspaceId={workspaceId}
            rootPath={workspaceRootPath}
            onNewTerminal={onNewTerminal}
            onNewBrowser={onNewBrowser}
            onNewEditor={onNewEditor}
            onNewAgent={onNewAgent}
          />
        )}
        <MinimapButton />

        {/* Phase 13: the Ctrl+Tab switcher, centred in THIS canvas area (not a
            portal, so the sidebar and dock zones stay uncovered and Minimap
            keeps its CanvasStoreProvider). Mounted only once shown (REQ-022.1). */}
        <ActivityNotice canvasPanelId={panelId} />
        <SwitcherOverlay canvasPanelId={panelId} />
      </div>
      </ToolCreationProvider>
    </CanvasStoreProvider>
  )
}
