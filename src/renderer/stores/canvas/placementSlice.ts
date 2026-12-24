// =============================================================================
// Placement slice — interactive ghost placement: compute recommended spots,
// zoom out to reveal them, and commit the user's pick (numbered ghost, free
// click-anywhere, or cancel). The latest pointer position lives on ctx.
// =============================================================================

import type { Rect, Point, Size, PanelType, CanvasNodeState } from '../../../shared/types'
import { restingRect } from '../../../shared/canvasGeometry'
import { planMembership, sectionAt, sectionRect } from '../../../shared/canvasSections'
import { ZOOM_MIN, ZOOM_MAX, PANEL_DEFAULT_SIZES } from '../../../shared/types'
import { viewToCanvas as viewToCanvasCoords } from '../../lib/canvas/coordinates'
import { recommendPlacements, nudgeToFree, type PlacementTrace, type PlacementCandidate } from '../../canvas/placement'
import type { CanvasGet, CanvasSet, CanvasStore, CanvasStoreActions, CanvasStoreState } from './storeTypes'
import type { CanvasStoreCtx } from './storeCtx'
import { focusedNodeId } from './selectionModel'
import { focusFraming } from './focusFraming'

type PlacementActions = Pick<
  CanvasStoreActions,
  | 'setPlacementPointer'
  | 'beginPlacement'
  | 'refreshPlacement'
  | 'commitPlacement'
  | 'setFreeArmed'
  | 'updatePlacementCursor'
  | 'commitFreePlacement'
  | 'cancelPlacement'
  | 'setPlacementHover'
>

// Dev-only: a fresh trace object the placement algorithm fills in, so the viz
// overlay (Cmd/Ctrl+Shift+G) can render the REAL spots. Undefined in prod, so no
// allocation and the trace path costs nothing.
function buildTrace(): PlacementTrace | undefined {
  const isDev = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV
  return isDev
    ? { area: { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } }, rankAt: { x: 0, y: 0 }, inflated: [], guides: { xs: [], ys: [] }, steps: [] }
    : undefined
}

// What a new window must stay clear of: every window's resting rectangle (a
// maximized window reserves its restore rectangle) and every section, so no
// suggestion or free ghost lands inside a section by accident (REQ-003, REQ-010).
function obstacleNodes(state: CanvasStoreState): Record<string, CanvasNodeState> {
  const out: Record<string, CanvasNodeState> = {}
  for (const n of Object.values(state.nodes)) out[n.id] = { ...n, ...restingRect(n) }
  for (const s of state.sections) {
    const id = 'section:' + s.id
    out[id] = { id, ...sectionRect(s), creationIndex: -1, zOrder: -1, dockLayout: { type: 'tabs', id, panelIds: [], activeIndex: 0 } }
  }
  return out
}

// The free ghost's origin and whether the window joins the section under the
// pointer. Inside a section, the spot comes from the same join plan addNode
// runs on commit, so the ghost, the landing spot and the membership agree.
function freeSpot(state: CanvasStoreState, size: Size, point: Point): { point: Point; join: boolean } {
  const desired = { x: point.x - size.width / 2, y: point.y - size.height / 2 }
  const target = sectionAt(state.sections, point)
  if (target) {
    const probe: CanvasNodeState = { id: 'placement-probe', origin: desired, size, creationIndex: 0, zOrder: 0, dockLayout: { type: 'tabs', id: 'placement-probe', panelIds: [], activeIndex: 0 } }
    const plan = planMembership({ nodes: { ...state.nodes, [probe.id]: probe }, sections: state.sections }, [probe.id], desired, target.id)
    if (plan) return { point: plan.origin, join: true }
  }
  return { point: nudgeToFree(obstacleNodes(state), size, desired), join: false }
}

// Recommend spots for the current focus + viewport. Shared by the initial
// beginPlacement and the focus-change refreshPlacement so both rank identically.
function computeCandidates(
  state: CanvasStoreState,
  ctx: CanvasStoreCtx,
  panelType: PanelType,
  nodeSize: Size,
  trace: PlacementTrace | undefined,
): PlacementCandidate[] {
  return recommendPlacements(
    obstacleNodes(state),
    focusedNodeId(state),
    panelType,
    { offset: state.viewportOffset, zoom: state.zoomLevel, containerSize: state.containerSize },
    ctx.lastPointerCanvasPos,
    undefined,
    nodeSize,
    trace,
  )
}

// Camera that frames every recommendation plus the focused node for context.
// Only ever zooms OUT from the current zoom — never further in.
function fitCamera(state: CanvasStoreState, candidates: PlacementCandidate[]): { zoom: number; offset: Point } {
  let nextZoom = state.zoomLevel
  let nextOffset = state.viewportOffset
  const cs = state.containerSize
  if (cs.width > 0 && cs.height > 0) {
    const rects: Rect[] = candidates.map((c) => ({ origin: c.point, size: c.size }))
    const focusedId = focusedNodeId(state)
    const focused = focusedId ? state.nodes[focusedId] : null
    if (focused) rects.push({ origin: focused.origin, size: focused.size })
    const minX = Math.min(...rects.map((r) => r.origin.x))
    const minY = Math.min(...rects.map((r) => r.origin.y))
    const maxX = Math.max(...rects.map((r) => r.origin.x + r.size.width))
    const maxY = Math.max(...rects.map((r) => r.origin.y + r.size.height))
    const padding = 80
    const contentW = maxX - minX + padding * 2
    const contentH = maxY - minY + padding * 2
    const fitZoom = Math.min(cs.width / contentW, cs.height / contentH)
    nextZoom = Math.min(Math.max(Math.min(state.zoomLevel, fitZoom), ZOOM_MIN), ZOOM_MAX)
    nextOffset = {
      x: (cs.width - contentW * nextZoom) / 2 - (minX - padding) * nextZoom,
      y: (cs.height - contentH * nextZoom) / 2 - (minY - padding) * nextZoom,
    }
  }
  return { zoom: nextZoom, offset: nextOffset }
}

/** After a user creates a window, focus it and glide from the current
 *  camera (possibly the picker) to the final placement. */
export function focusNewWindow(state: CanvasStore, nodeId: string, previousZoom = state.zoomLevel) {
  const node = state.nodes[nodeId]
  if (!node) return
  state.focusNode(nodeId)
  const { containerSize } = state
  if (containerSize.width > 0 && containerSize.height > 0) {
    state.animateCameraTo(focusFraming(node, containerSize, undefined, { previousZoom }))
  }
}

export function createPlacementSlice(set: CanvasSet, get: CanvasGet, ctx: CanvasStoreCtx): PlacementActions {
  return {
    setPlacementPointer(point) {
      // Intentionally not via set() — this must not cause re-renders.
      ctx.lastPointerCanvasPos = point
    },

    beginPlacement(panelId, panelType, onCancelled, size, onPlaced) {
      const state = get()
      const nodeSize = size ?? PANEL_DEFAULT_SIZES[panelType]
      // Re-trigger while a placement is pending: latest wins. Roll the previous
      // pending panel back before replacing it so no orphan record lingers.
      const prev = state.pendingPlacement
      if (prev && prev.panelId !== panelId) {
        prev.onCancelled?.(prev.panelId)
      }
      // Empty canvas: there's nothing to place around, so ghost recommendations
      // add a needless choose-a-spot step. Drop the panel straight onto where the
      // camera is looking (the viewport centre) and skip the picker.
      if (Object.keys(state.nodes).length === 0) {
        const cs = state.containerSize
        const center =
          cs.width > 0 && cs.height > 0
            ? viewToCanvasCoords({ x: cs.width / 2, y: cs.height / 2 }, state.zoomLevel, state.viewportOffset)
            : null
        const origin = center
          ? { x: center.x - nodeSize.width / 2, y: center.y - nodeSize.height / 2 }
          : undefined
        const nodeId = get().addNode(panelId, panelType, origin, nodeSize, undefined, false)
        if (!nodeId) return false
        focusNewWindow(get(), nodeId)
        onPlaced?.(panelId, nodeId)
        return true
      }
      const trace = buildTrace()
      const candidates = computeCandidates(state, ctx, panelType, nodeSize, trace)
      if (candidates.length === 0) return false

      // Zoom out so every recommendation (plus the focused node for context) is
      // visible at once. Only ever zoom OUT — never further in.
      const { zoom, offset } = fitCamera(state, candidates)

      state.cancelZoomAnimation()
      set({
        pendingPlacement: {
          panelId,
          panelType,
          candidates,
          hoveredIndex: null,
          freeArmed: false,
          freeGhost: null,
          size: nodeSize,
          trace,
          prevZoom: prev?.prevZoom ?? state.zoomLevel,
          prevOffset: prev?.prevOffset ?? state.viewportOffset,
          onCancelled,
          onPlaced,
        },
        zoomLevel: zoom,
        viewportOffset: offset,
      })
      return true
    },

    refreshPlacement() {
      const state = get()
      const pending = state.pendingPlacement
      if (!pending) return
      // Free "place anywhere" mode owns the camera and the cursor ghost — leave it
      // alone; re-ranking ghosts under the user mid-drag would be disorienting.
      if (pending.freeArmed) return
      // Re-rank around whatever is focused NOW (the user clicked another panel) and
      // re-frame the camera, but keep the open transaction: same panel, same
      // original-viewport snapshot to restore on cancel/commit.
      const trace = buildTrace()
      const candidates = computeCandidates(state, ctx, pending.panelType, pending.size, trace)
      if (candidates.length === 0) return
      const { zoom, offset } = fitCamera(state, candidates)
      set({
        pendingPlacement: { ...pending, candidates, hoveredIndex: null, trace },
        zoomLevel: zoom,
        viewportOffset: offset,
      })
    },

    commitPlacement(index) {
      const pending = get().pendingPlacement
      if (!pending) return null
      const candidate = pending.candidates[index]
      if (!candidate) return null
      set({ pendingPlacement: null })
      const nodeId = get().addNode(pending.panelId, pending.panelType, candidate.point, candidate.size, undefined, false)
      if (!nodeId) return null
      focusNewWindow(get(), nodeId, pending.prevZoom)
      pending.onPlaced?.(pending.panelId, nodeId)
      return nodeId
    },

    setFreeArmed(armed) {
      const pending = get().pendingPlacement
      if (!pending || pending.freeArmed === armed) return
      set({ pendingPlacement: { ...pending, freeArmed: armed, freeGhost: armed ? pending.freeGhost : null } })
    },

    updatePlacementCursor(point) {
      const pending = get().pendingPlacement
      if (!pending) return
      const size = pending.size
      const p = freeSpot(get(), size, point).point
      const cur = pending.freeGhost
      if (cur && cur.point.x === p.x && cur.point.y === p.y) return
      set({ pendingPlacement: { ...pending, freeGhost: { point: p, size } } })
    },

    commitFreePlacement(point) {
      const pending = get().pendingPlacement
      if (!pending) return null
      const size = pending.size
      const spot = freeSpot(get(), size, point)
      set({ pendingPlacement: null })
      // The ghost is already clear: place it exactly. Inside a section the drop is
      // explicit creation there, so it joins (REQ-010 AC1).
      const at = spot.join ? { ...spot.point, fromCanvasMenu: true } : spot.point
      const nodeId = get().addNode(pending.panelId, pending.panelType, at, size, true, false)
      if (!nodeId) return null
      focusNewWindow(get(), nodeId, pending.prevZoom)
      pending.onPlaced?.(pending.panelId, nodeId)
      return nodeId
    },

    cancelPlacement() {
      const pending = get().pendingPlacement
      if (!pending) return
      // Restore the viewport we zoomed out from.
      set({ pendingPlacement: null, zoomLevel: pending.prevZoom, viewportOffset: pending.prevOffset })
      pending.onCancelled?.(pending.panelId)
    },

    setPlacementHover(index) {
      const pending = get().pendingPlacement
      if (!pending || pending.hoveredIndex === index) return
      set({ pendingPlacement: { ...pending, hoveredIndex: index } })
    },
  }
}
