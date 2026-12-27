// =============================================================================
// Workspace canvas access — resolves a workspace's primary ("center") canvas
// panel, its canvas store, and its CanvasOperations bridge.
//
// Canvas stores are keyed by PANEL id (getOrCreateCanvasStoreForPanel in
// canvasStore.ts), not by workspace id, because a workspace can host several
// canvas panels (nested canvases) and a canvas panel belongs to exactly one
// workspace. This module owns the canvas-panel-id -> CanvasOperations registry
// and the discovery of a workspace's primary canvas panel.
//
// It imports from appStore (to read workspace/panel state) and canvasStore (for
// the panel-keyed store factory). That one-directional appStore dependency is
// fine: the appStore <-> session cycle is broken separately via
// lib/workspace/deferredRestore.ts.
// =============================================================================

import { useSyncExternalStore } from 'react'
import { retainMembers } from '../../../shared/canvasSections'
import type { StoreApi } from 'zustand'
import type { CanvasStore } from '../../stores/canvasStore'
import type { CanvasOperations } from '../canvas/canvasBridge'
import type {
  DockLayoutNode,
  CanvasNodeState,
  DockZonePosition,
  WindowDockState,
  CanvasLayoutSnapshot,
} from '../../../shared/types'
import type { PanelPlacement } from '../../stores/appStore'
import { ALL_ZONES, ZOOM_DEFAULT } from '../../../shared/types'
import { useAppStore } from '../../stores/appStore'
import { createCanvasOps } from '../canvas/canvasBridge'
import { getAllCanvasStores, getOrCreateCanvasStoreForPanel, peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { getWorkspaceDockStore } from './dockRegistry'
import { getActivePanelId, useActivePanelStore } from '../activePanel'
import { getLiveNodeDockLayout } from '../../panels/nodeDockRegistry'
import { collectPanelIds } from '../../../shared/collectPanelIds'

export function getCanvasOpsById(canvasPanelId: string): CanvasOperations | null {
  const store = peekCanvasStoreForPanel(canvasPanelId)
  return store ? createCanvasOps(store) : null
}

export function ensureCanvasOpsForPanel(canvasPanelId: string): CanvasOperations {
  return createCanvasOps(getOrCreateCanvasStoreForPanel(canvasPanelId))
}

/** The canvas panel that canvas-targeting actions (keyboard nav/pan/zoom, new
 *  node) should act on. Derived from the canonical activePanelId: if the active
 *  panel IS a live canvas (it has registered ops), that's it; otherwise (a
 *  docked/non-canvas panel is active, or nothing yet) fall back to the active
 *  workspace's primary canvas. The ops registry — not appStore — is the source
 *  of truth for "is this id a canvas", so this needs no panel-type lookup. */
export function getActiveCanvasPanelId(): string | null {
  const activeId = getActivePanelId()
  const workspaceId = useAppStore.getState().selectedWorkspaceId
  if (activeId && isWorkspaceCanvas(workspaceId, activeId)) return activeId
  return getWorkspaceCanvasPanelId(workspaceId)
}

/** A live canvas that isn't another workspace's. A canvas of the workspace
 *  switched away from keeps its store registered, so the registry alone
 *  isn't enough. */
function isWorkspaceCanvas(workspaceId: string, panelId: string): boolean {
  if (!peekCanvasStoreForPanel(panelId) || useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.closedCanvasIds?.includes(panelId)) return false
  return !useAppStore.getState().workspaces.some((ws) => ws.id !== workspaceId && ws.panels[panelId])
}

/** The front tab of a workspace's main (center) area, if any. */
export function centerFrontTab(workspaceId: string): string | null {
  const layout = getWorkspaceDockStore(workspaceId)?.getState().zones.center.layout
  const find = (node: DockLayoutNode | null | undefined): string | null => {
    if (!node) return null
    if (node.type === 'tabs') return node.panelIds[node.activeIndex] ?? node.panelIds[0] ?? null
    for (const child of node.children) { const hit = find(child); if (hit) return hit }
    return null
  }
  return find(layout)
}

// "Beside" a window that's a tab: the first item splits the tab area to its
// right; later items for the same anchor go into that split as tabs, while the
// anchor stays in the stack it was in when the split was made.
const besideStacks = new Map<string, { anchorStack: string; besideStack: string }>()

/** Placement beside `anchorPanelId` when it's a docked tab, else null. */
export function placementBesideTab(workspaceId: string, anchorPanelId: string, focus = true): PanelPlacement | null {
  const dock = getWorkspaceDockStore(workspaceId)?.getState()
  const location = dock?.getPanelLocation(anchorPanelId)
  if (location?.type !== 'dock') return null
  const key = `${workspaceId}:${anchorPanelId}`
  const remembered = besideStacks.get(key)
  if (remembered && remembered.anchorStack === location.stackId && remembered.besideStack !== location.stackId
    && stackExists(workspaceId, remembered.besideStack)) {
    return { target: 'dock', zone: location.zone, stackId: remembered.besideStack, focus }
  }
  const anchorStack = location.stackId
  return {
    target: 'dock', zone: location.zone, stackId: location.stackId, split: 'right', focus,
    onDocked: (panelId: string) => {
      const placed = getWorkspaceDockStore(workspaceId)?.getState().getPanelLocation(panelId)
      if (placed?.type === 'dock') besideStacks.set(key, { anchorStack, besideStack: placed.stackId })
    },
  }
}

function stackExists(workspaceId: string, stackId: string): boolean {
  const zones = getWorkspaceDockStore(workspaceId)?.getState().zones
  if (!zones) return false
  const has = (node: DockLayoutNode | null | undefined): boolean =>
    !!node && (node.type === 'tabs' ? node.id === stackId : node.children.some(has))
  return Object.values(zones).some((zone) => has(zone.layout))
}

/** CanvasOperations for the active canvas (see getActiveCanvasPanelId), or null
 *  if it isn't registered (e.g. a detached dock window with no canvas mounted).
 *  Lets call-time consumers (keyboard shortcuts) route to the canvas actually on
 *  screen rather than a mount-time context store. */
export function getActiveCanvasOps(): CanvasOperations | null {
  const canvasPanelId = getActiveCanvasPanelId()
  return canvasPanelId ? getCanvasOpsById(canvasPanelId) : null
}

const lastActiveCanvasByWorkspace = new Map<string, string>()
useActivePanelStore.subscribe(({ activePanelId }) => {
  if (!activePanelId) return
  const workspace = useAppStore.getState().workspaces.find((ws) => ws.panels[activePanelId]?.type === 'canvas')
  if (workspace) lastActiveCanvasByWorkspace.set(workspace.id, activePanelId)
})

/** Canvas the user was last working on in this workspace, falling back to its primary canvas. */
export function getPreferredWorkspaceCanvasPanelId(workspaceId: string): string | null {
  const ws = useAppStore.getState().workspaces.find((candidate) => candidate.id === workspaceId)
  if (!ws) return null
  const activeId = getActivePanelId()
  if (activeId && ws.panels[activeId]?.type === 'canvas' && resolvePanelLocation(workspaceId, activeId)?.kind === 'dock') return activeId
  if (activeId) {
    const location = resolvePanelLocation(workspaceId, activeId)
    if (location?.kind === 'canvas' && resolvePanelLocation(workspaceId, location.canvasPanelId)?.kind === 'dock') return location.canvasPanelId
  }
  const lastId = lastActiveCanvasByWorkspace.get(workspaceId)
  if (lastId && ws.panels[lastId]?.type === 'canvas' && resolvePanelLocation(workspaceId, lastId)?.kind === 'dock') return lastId
  return getWorkspaceCanvasPanelId(workspaceId)
}

/** Whether a panel of the workspace is placed in this (main) window: a dock tab,
 *  or a canvas node on a canvas that is itself in this window. A panel detached
 *  to its own window has no location here. */
function isInMainWindow(workspaceId: string, panelId: string, seen = new Set<string>()): boolean {
  if (seen.has(panelId)) return false
  seen.add(panelId)
  const location = resolvePanelLocation(workspaceId, panelId)
  if (!location) return false
  return location.kind === 'dock' || isInMainWindow(workspaceId, location.canvasPanelId, seen)
}

/**
 * The canvas the right rail's buttons act on (Toolbar and Sidebar REQ-012.1):
 *   1. the active panel, if it is a canvas of the workspace in the main window
 *      (a nested canvas resolves to itself);
 *   2. else the canvas holding the active panel;
 *   3. else the canvas last active in the workspace;
 *   4. else its primary canvas, or failing that any canvas in the main window.
 * A canvas in a detached window, or another workspace's, is never chosen.
 */
export function getToolbarCanvasPanelId(workspaceId: string): string | null {
  const ws = useAppStore.getState().workspaces.find((candidate) => candidate.id === workspaceId)
  if (!ws) return null
  const usable = (id: string | null | undefined): id is string =>
    !!id && ws.panels[id]?.type === 'canvas' && isInMainWindow(workspaceId, id)
  const activeId = getActivePanelId()
  if (usable(activeId)) return activeId
  if (activeId && ws.panels[activeId]) {
    const location = resolvePanelLocation(workspaceId, activeId)
    if (location?.kind === 'canvas' && usable(location.canvasPanelId)) return location.canvasPanelId
  }
  const lastId = lastActiveCanvasByWorkspace.get(workspaceId)
  if (usable(lastId)) return lastId
  const primary = getWorkspaceCanvasPanelId(workspaceId)
  if (usable(primary)) return primary
  return Object.values(ws.panels).find((panel) => usable(panel.id))?.id ?? null
}

/** getToolbarCanvasPanelId as a live React value: it re-resolves when the
 *  active panel, the workspace's panels, its dock layout or the nodes on any
 *  canvas change (a panel moved onto another canvas changes which canvas holds
 *  it). Pans and zooms don't touch nodes, so they don't re-resolve. */
export function useToolbarCanvasPanelId(workspaceId: string): string | null {
  return useSyncExternalStore(
    (onChange) => {
      const canvasUnsubscribes = new Map<StoreApi<CanvasStore>, () => void>()
      // Canvas stores appear as canvas panels mount; pick up new ones whenever
      // the workspace's panels change.
      const watchCanvases = () => {
        for (const store of getAllCanvasStores()) {
          if (canvasUnsubscribes.has(store)) continue
          canvasUnsubscribes.set(store, store.subscribe((state, previous) => { if (state.nodes !== previous.nodes || state.sections !== previous.sections) onChange() }))
        }
      }
      watchCanvases()
      const unsubscribes = [
        useActivePanelStore.subscribe(onChange),
        useAppStore.subscribe(() => { watchCanvases(); onChange() }),
      ]
      const dock = getWorkspaceDockStore(workspaceId)
      if (dock) unsubscribes.push(dock.subscribe(onChange))
      return () => {
        unsubscribes.forEach((unsubscribe) => unsubscribe())
        canvasUnsubscribes.forEach((unsubscribe) => unsubscribe())
      }
    },
    () => getToolbarCanvasPanelId(workspaceId),
  )
}

/** Placement for a keyboard-created panel (Cmd+T / Cmd+N / …) based on the
 *  canonical active panel. A docked active panel → tab into its exact stack (so
 *  a split lands in the focused pane, not the zone's first stack). A canvas
 *  active panel → pinned to THAT canvas; none → undefined, the default
 *  (primary) canvas placement. */
export function placementForActivePanel(): PanelPlacement | undefined {
  const activeId = getActivePanelId()
  if (!activeId) return undefined
  // A canvas is itself a center-zone dock tab, so it HAS a dock location — but a
  // create while a canvas is active must land ON the canvas, not as a sibling
  // tab beside it. Canvas panels register ops, so the registry distinguishes
  // them. Pin to the active canvas explicitly: the unpinned default routes to
  // the workspace's PRIMARY canvas, which is the wrong (hidden) one whenever a
  // secondary canvas tab is active.
  const workspaceId = useAppStore.getState().selectedWorkspaceId
  if (isWorkspaceCanvas(workspaceId, activeId)) return { target: 'canvas', canvasPanelId: activeId }
  const location = getWorkspaceDockStore(workspaceId)?.getState().getPanelLocation(activeId)
  if (location?.type === 'dock') {
    return { target: 'dock', zone: location.zone, stackId: location.stackId }
  }
  return undefined
}

/** Placement for host-API creates (CLI + extensions). API callers may add
 * panels to the canvas, but must not steal the user's focus/selection or move
 * the camera. Pin to the canvas currently on screen when possible; otherwise
 * the normal placement fallback resolves the workspace's primary canvas. */
export function placementForBackgroundPanel(
  workspaceId: string,
  placementGroupId?: string,
): PanelPlacement {
  const state = useAppStore.getState()
  const panels = state.workspaces.find((ws) => ws.id === workspaceId)?.panels ?? {}
  const groupedPanel = placementGroupId
    ? panels[placementGroupId] ?? Object.values(panels).find((panel) => panel.placementGroupId === placementGroupId)
    : undefined
  const groupedLocation = groupedPanel
    ? resolvePanelLocation(workspaceId, groupedPanel.id)
    : null
  // The group's window (usually the chat) is a tab: beside it, in the tab area.
  if (groupedPanel && groupedLocation?.kind === 'dock') {
    const beside = placementBesideTab(workspaceId, groupedPanel.id, false)
    if (beside) return beside
  }
  const canvasPanelId = groupedLocation?.kind === 'canvas'
    ? groupedLocation.canvasPanelId
    : state.selectedWorkspaceId === workspaceId
      ? getActiveCanvasPanelId()
      : null
  return {
    target: 'canvas',
    focus: false,
    ...(placementGroupId ? { placementGroupId } : {}),
    ...(canvasPanelId ? { canvasPanelId } : {}),
  }
}

function computeWorkspaceCanvasPanelId(workspaceId: string): string | null {
  const state = useAppStore.getState()
  const ws = state.workspaces.find((candidate) => candidate.id === workspaceId)
  if (!ws) return null

  // The workspace's own live dock store is authoritative once created; before
  // that (deferred / never-activated) fall back to the persisted snapshot.
  const dockSnapshot = getWorkspaceDockSnapshot(workspaceId)

  if (dockSnapshot) {
    const centerPanelIds = collectPanelIds(dockSnapshot.zones.center.layout)
    for (const panelId of centerPanelIds) {
      if (ws.panels[panelId]?.type === 'canvas') return panelId
    }
    const remainingPanelIds = ALL_ZONES
      .filter((zoneName) => zoneName !== 'center')
      .flatMap((zoneName) => collectPanelIds(dockSnapshot.zones[zoneName].layout))
    for (const panelId of remainingPanelIds) {
      if (ws.panels[panelId]?.type === 'canvas') return panelId
    }
  }

  const fallback = Object.values(ws.panels).find((panel) => panel.type === 'canvas' && !ws.closedCanvasIds?.includes(panel.id))
  return fallback?.id ?? null
}

export function getWorkspaceCanvasPanelId(workspaceId: string): string | null {
  return computeWorkspaceCanvasPanelId(workspaceId)
}

/** Every canvas-type panel id in a workspace (the primary + any secondaries).
 *  Used by per-canvas save/restore and the cold-start sidebar attribution. */
export function getWorkspaceCanvasPanelIds(workspaceId: string): string[] {
  const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  if (!ws) return []
  return Object.values(ws.panels)
    .filter((p) => p.type === 'canvas')
    .map((p) => p.id)
}

/** Whether the selected workspace has any canvas panel, as a live React value.
 *  A workspace without one (tabs only) shows the right rail with the toolbar's
 *  canvas-free buttons and Voice (Toolbar and Sidebar REQ-008, ASSUMPTION-04). */
export function useSelectedWorkspaceHasCanvas(): boolean {
  return useAppStore((s) => {
    const ws = s.workspaces.find((w) => w.id === s.selectedWorkspaceId)
    return !!ws && Object.values(ws.panels).some((p) => p.type === 'canvas' && !ws.closedCanvasIds?.includes(p.id))
  })
}

export function getWorkspaceCanvasStore(workspaceId: string): StoreApi<CanvasStore> | null {
  const panelId = getWorkspaceCanvasPanelId(workspaceId)
  if (panelId) return ensureCanvasOpsForPanel(panelId).storeApi
  return null
}

/** The canvas store the Cate Agent should act on for a pinned run: the pinned
 *  `canvasPanelId` if it's still a live canvas panel of the workspace, else the
 *  workspace's primary canvas. Pinning lets a running job keep acting on the canvas
 *  it started on even if the primary changes or the user navigates away. */
export function getAgentCanvasStore(workspaceId: string, canvasPanelId?: string): StoreApi<CanvasStore> | null {
  if (canvasPanelId) {
    const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
    if (ws?.panels[canvasPanelId]?.type === 'canvas') return ensureCanvasOpsForPanel(canvasPanelId).storeApi
  }
  return getWorkspaceCanvasStore(workspaceId)
}

/** CanvasOperations for a workspace's center canvas, or null if it has none yet. */
export function getWorkspaceCanvasOps(workspaceId: string): CanvasOperations | null {
  const canvasPanelId = getWorkspaceCanvasPanelId(workspaceId)
  return canvasPanelId ? ensureCanvasOpsForPanel(canvasPanelId) : null
}

// -----------------------------------------------------------------------------
// Live-store snapshot resolvers (Fix 3) — the live per-canvas CanvasStore and
// per-workspace DockStore are the single in-memory source of truth. The
// persisted WorkspaceState.canvases and dockState fields are persistence-only
// projections. These resolvers read the live store when it is mounted, falling
// back to the persisted projection for a never-mounted (background / cold-start)
// workspace so save still round-trips.
// -----------------------------------------------------------------------------

export type WorkspaceCanvasSnapshot = CanvasLayoutSnapshot

/** Snapshot for a SPECIFIC canvas panel (multi-canvas support). Reads the LIVE
 *  per-panel CanvasStore when it's mounted; otherwise falls back to the persisted
 *  `ws.canvases[canvasPanelId]` projection.
 *
 *  As with getWorkspaceCanvasSnapshot, this only reads a LIVE store — it never
 *  creates one for an unmounted canvas, so a never-mounted secondary canvas can't
 *  serialize an empty `{}` over its saved state. */
export function getCanvasSnapshotForPanel(canvasPanelId: string): WorkspaceCanvasSnapshot | null {
  const liveOps = getCanvasOpsById(canvasPanelId)
  if (liveOps) {
    const s = liveOps.storeApi.getState()
    return {
      nodes: { ...s.nodes },
      sections: s.sections,
      zoomLevel: s.zoomLevel,
      viewportOffset: { ...s.viewportOffset },
    }
  }
  // Find the workspace that owns this canvas panel to read its persisted
  // projection. A canvas panel belongs to exactly one workspace.
  const ws = useAppStore
    .getState()
    .workspaces.find((w) => w.panels[canvasPanelId]?.type === 'canvas')
  if (!ws) return null

  // `canvases` is the single persisted projection for EVERY canvas (primary and
  // secondary alike) of a never-mounted workspace.
  const persisted = ws.canvases?.[canvasPanelId]
  if (persisted) {
    return {
      nodes: { ...persisted.canvasNodes },
      sections: persisted.sections,
      zoomLevel: persisted.zoomLevel,
      viewportOffset: { ...persisted.viewportOffset },
    }
  }
  return { nodes: {}, zoomLevel: ZOOM_DEFAULT, viewportOffset: { x: 0, y: 0 } }
}

/** Live canvas snapshot for a workspace's center (primary) canvas, or the
 *  persisted projection if the canvas has never been mounted this session.
 *  Implemented in terms of the per-canvas resolver. */
export function getWorkspaceCanvasSnapshot(workspaceId: string): WorkspaceCanvasSnapshot | null {
  const canvasPanelId = getWorkspaceCanvasPanelId(workspaceId)
  if (!canvasPanelId) {
    // No canvas panel at all — return an empty snapshot for a known workspace so
    // save round-trips, null for an unknown one.
    const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
    if (!ws) return null
    return { nodes: {}, zoomLevel: ZOOM_DEFAULT, viewportOffset: { x: 0, y: 0 } }
  }
  return getCanvasSnapshotForPanel(canvasPanelId)
}

/** Resolve a canvas node's center dock layout, preferring the LIVE per-node
 *  DockStore (the single runtime authority) and falling back to the persisted
 *  `node.dockLayout` projection when the node's store isn't mounted (e.g. a
 *  viewport-culled off-screen node, or a background workspace whose canvas was
 *  never mounted this session). Returns `null` when neither yields a layout. */
export function getNodeDockLayout(canvasPanelId: string, nodeId: string): DockLayoutNode | null {
  const live = getLiveNodeDockLayout(canvasPanelId, nodeId)
  if (live !== undefined) return live
  return getCanvasSnapshotForPanel(canvasPanelId)?.nodes[nodeId]?.dockLayout ?? null
}

/** Capture one canvas's lossless layout and complete child membership. */
export function captureCanvasPanel(canvasPanelId: string): CanvasLayoutSnapshot & { panelIds: string[] } {
  const state = getCanvasSnapshotForPanel(canvasPanelId) ?? {
    nodes: {},
    viewportOffset: { x: 0, y: 0 },
    zoomLevel: ZOOM_DEFAULT,
  }
  const nodes: Record<string, CanvasNodeState> = {}
  const panelIds = new Set<string>()
  for (const [nodeId, node] of Object.entries(state.nodes)) {
    // A removed node on its way out is not part of the layout (never saved or sent).
    if (node.animationState === 'exiting') continue
    const dockLayout = getNodeDockLayout(canvasPanelId, nodeId) ?? node.dockLayout ?? null
    if (!dockLayout) continue
    nodes[nodeId] = { ...node, dockLayout }
    collectPanelIds(dockLayout, panelIds)
  }
  return {
    nodes,
    sections: state.sections && retainMembers(state.sections, nodes),
    viewportOffset: { ...state.viewportOffset },
    zoomLevel: state.zoomLevel,
    panelIds: [...panelIds],
  }
}

/** Live dock snapshot for a workspace, or the persisted projection if the dock
 *  store has never been activated this session. */
export function getWorkspaceDockSnapshot(
  workspaceId: string,
): { zones: WindowDockState } | undefined {
  const liveDock = getWorkspaceDockStore(workspaceId)
  if (liveDock) return liveDock.getState().getSnapshot()
  const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  return ws?.dockState
}

// -----------------------------------------------------------------------------
// Panel location facade — the ONE probe that answers "where does panel X live in
// workspace W?", joining the three stores (dock tree + every canvas of the
// workspace) behind a single fixed probe order. Lives here, the lowest module
// that already owns dock + canvas + appStore access, so both panelReveal
// (read/reveal) and appStore.closePanel (remove) consume the same probe instead
// of each re-deriving it with a subtly different order/scope.
// -----------------------------------------------------------------------------

export type ResolvedPanelLocation =
  | { kind: 'dock'; zone: DockZonePosition; stackId: string }
  | { kind: 'canvas'; canvasPanelId: string }

/**
 * Locate a panel within a workspace. Fixed probe order:
 *   1. the workspace dock store (live tree, derived location)
 *   2. any canvas panel of the workspace (nodeForPanel)
 * Returns null if the panel is not currently placed anywhere.
 */
export function resolvePanelLocation(
  workspaceId: string,
  panelId: string,
): ResolvedPanelLocation | null {
  const dock = getWorkspaceDockStore(workspaceId)?.getState()
  const dockLocation = dock?.getPanelLocation(panelId)
  if (dockLocation?.type === 'dock') {
    return { kind: 'dock', zone: dockLocation.zone, stackId: dockLocation.stackId }
  }

  // Scan every canvas panel in the workspace (a workspace may host several
  // canvases; the primary one is preferred but we check all).
  const primary = getWorkspaceCanvasPanelId(workspaceId)
  const candidateCanvasIds = new Set<string>()
  if (primary) candidateCanvasIds.add(primary)
  const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  if (ws) {
    for (const p of Object.values(ws.panels)) {
      if (p.type === 'canvas') candidateCanvasIds.add(p.id)
    }
  }
  for (const canvasPanelId of candidateCanvasIds) {
    const nodes = getCanvasSnapshotForPanel(canvasPanelId)?.nodes ?? {}
    const containsPanel = Object.values(nodes).some((node) =>
      collectPanelIds(getNodeDockLayout(canvasPanelId, node.id)).includes(panelId),
    )
    if (containsPanel) {
      return { kind: 'canvas', canvasPanelId }
    }
  }
  return null
}
