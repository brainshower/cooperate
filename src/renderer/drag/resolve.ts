import { planMembership, sectionAt, sectionRect } from '../../shared/canvasSections'
import { clearTranslation, clearOrigin, restingRect } from '../../shared/canvasGeometry'
import { perfCount } from '../lib/perf/perfClient'
// =============================================================================
// resolveDrop — pure hit-test pipeline producing a typed DropTarget.
// Reuses the drop-zone registry + edge resolver from drag/registry, and routes
// "cursor over canvas surface" to canvas-reposition / canvas-add.
//
// The DOM dependency (document.elementFromPoint + canvas store lookup) is
// passed as a DropEnvironment so the function itself stays pure and the
// dispatcher (or a test) supplies the real or fake environment.
// =============================================================================

import type { StoreApi } from 'zustand'
import type { PanelType, Point, Size } from '../../shared/types'
import type { CanvasStore } from '../stores/canvasStore'
import type { DragSource, DropTarget, GhostRect } from './types'
import {
  getDropZoneEntries,
  resolveDropEdge,
  type DropZoneEntry,
} from './registry'
import { getOrCreateCanvasStoreForPanel } from '../stores/canvasStore'
import { findNodeIdForDockStore } from '../panels/nodeDockRegistry'
import { getDefaultSession } from './session'
import { cursorToCanvasOrigin } from './geometry'
import { canvasToView } from '../lib/canvas/coordinates'
import { findTabStackAcrossZones } from '../stores/dockTreeUtils'
import { snapToGrid, CANVAS_GRID_SIZE } from '../canvas/layoutEngine'
import type { WindowDockState } from '../../shared/types'

// -----------------------------------------------------------------------------
// DropEnvironment — DOM/store lookups that resolveDrop needs. The dispatcher
// passes the real-DOM implementation via `defaultDropEnvironment`. Tests can
// supply a fake.
// -----------------------------------------------------------------------------

export interface DropEnvironment {
  /** Returns the canvas container under the cursor (or null). */
  canvasAtCursor(
    client: Point,
  ): { panelId: string; rect: DOMRect; canvasStoreApi: StoreApi<CanvasStore> } | null
  /** Dock zones registered for hit-testing. */
  readonly dropZones: readonly DropZoneEntry[]
  /** Resolve a dock-store back to the canvas node it lives inside (or null
   *  for the global dock). */
  findOwningCanvasForDockStore(
    dockStoreApi: unknown,
    sourceNodeId: string | undefined,
  ): { nodeId: string; canvasStoreApi: StoreApi<CanvasStore> } | null
}

/** Default DropEnvironment that reads from the real DOM + global registries. */
const defaultDropEnvironment: DropEnvironment = {
  canvasAtCursor(client) {
    const el = document.elementFromPoint(client.x, client.y) as HTMLElement | null
    if (!el) return null
    const container = el.closest<HTMLElement>('[data-canvas-container]')
    if (!container) return null
    const panelId = container.getAttribute('data-canvas-panel-id')
    if (!panelId) return null
    const canvasStoreApi = getOrCreateCanvasStoreForPanel(panelId) as StoreApi<CanvasStore>
    return { panelId, rect: container.getBoundingClientRect(), canvasStoreApi }
  },
  get dropZones() {
    return getDropZoneEntries()
  },
  findOwningCanvasForDockStore(dockStoreApi, sourceNodeId) {
    const nodeId = sourceNodeId ?? findNodeIdForDockStore(dockStoreApi as never)
    if (!nodeId) return null
    const canvasStoreApi = getDefaultSession().getCanvasStoreForNode(nodeId)
    if (!canvasStoreApi) return null
    return { nodeId, canvasStoreApi }
  },
}

/** Optional resolution context. `env` injects DOM/store lookups (defaults to the
 *  real DOM); `snap` requests canvas-grid snapping for canvas drops. */
export interface ResolveOptions {
  env?: DropEnvironment
  snap?: boolean
  onBlockedDrop?: () => void
}

/** Resolve cursor + source into a typed DropTarget. When `opts.snap` is true,
 *  the committed origin of a canvas drop is snapped to the canvas grid (the
 *  ghost still free-tracks the cursor — see Overlay). */
export function resolveDrop(
  cursor: { client: Point; screen: Point; insideWindow: boolean },
  source: DragSource,
  grab: Point,
  ghostSize: Size,
  panelType: PanelType,
  opts: ResolveOptions = {},
): DropTarget | null {
  const { env = defaultDropEnvironment, snap = false, onBlockedDrop } = opts

  // A grouped canvas-node drag (multi-selection) is a pure group reposition: it
  // can't detach to a window or dock into a zone. Restrict it to the canvas
  // surface so the ghost only ever resolves canvas-reposition; off-canvas yields
  // no target → a no-op drop that leaves the group where it started.
  const grouped =
    source.origin.kind === 'canvas-node' && source.origin.members !== undefined
  if (grouped) {
    if (!cursor.insideWindow) return null
    // A grouped drag may only reposition within its OWN canvas. Over a different
    // canvas resolveCanvasHit yields `canvas-add`, whose commit moves only the
    // anchor and strands the other members on the source canvas — so accept only
    // a same-canvas reposition; anything else is a no-op that keeps the group put.
    const target = resolveCanvasHit(cursor, source, grab, ghostSize, env, snap)
    return target?.kind === 'canvas-reposition' ? target : null
  }

  if (!cursor.insideWindow) {
    return { kind: 'detach', screen: cursor.screen }
  }

  const host = sourceDragHost(source)
  if (host === 'main-dock' && env.canvasAtCursor(cursor.client)) {
    onBlockedDrop?.()
    return null
  }

  // --- 1. Dock zones (main dock + every per-node mini-dock) ---
  const dockTarget = resolveDockHit(cursor.client, source, panelType, env, onBlockedDrop)
  if (dockTarget) return dockTarget

  // --- 2. Canvas surface under cursor ---
  if (host === 'main-dock') return null
  if (panelType === 'canvas') {
    if (onBlockedDrop && env.canvasAtCursor(cursor.client)) onBlockedDrop()
    return null
  }
  return resolveCanvasHit(cursor, source, grab, ghostSize, env, snap)
}

// -----------------------------------------------------------------------------
// Dock-zone hit testing
// -----------------------------------------------------------------------------

// REQ-026 (Research §5.3.3): `entry.getRect()` is a getBoundingClientRect — a
// forced layout read — and it ran for every registered zone on every resolve.
// Cache each zone's rect for the lifetime of the current animation frame: the
// first read in a frame is real, the rest of that frame reuse it, and the next
// frame reads fresh (so a viewport, window-size or registry change is seen one
// frame later at most; a re-registered zone is a new entry object, so it never
// hits a stale entry). resolveDrop itself stays pure — the cache is keyed by
// the entry object, whichever DropEnvironment supplied it.
const rectCache = new Map<DropZoneEntry, DOMRect | null>()
let rectCacheFrame = 0
function frameRect(entry: DropZoneEntry): DOMRect | null {
  if (rectCache.has(entry)) return rectCache.get(entry) ?? null
  perfCount('dropZoneRectRead')
  const rect = entry.getRect()
  rectCache.set(entry, rect)
  if (!rectCacheFrame && typeof requestAnimationFrame === 'function') {
    rectCacheFrame = requestAnimationFrame(() => { rectCacheFrame = 0; rectCache.clear() })
  }
  return rect
}
/** Drop the cached rects now (tests, and callers that know layout moved). */
export function invalidateDropZoneRects(): void {
  rectCache.clear()
  if (rectCacheFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rectCacheFrame)
  rectCacheFrame = 0
}

export function sourceDragHost(source: DragSource | null): 'canvas' | 'main-dock' | undefined {
  const origin = source?.origin
  if (origin?.kind === 'canvas-node') return 'canvas'
  if (origin?.kind === 'dock-tab') {
    if (origin.sourceNodeId) return 'canvas'
    if (origin.mainDock) return 'main-dock'
  }
  if (origin?.kind === 'remote') {
    return origin.snapshot.dragHost ?? (origin.snapshot.sourceLocation.type === 'canvas' ? 'canvas' : undefined)
  }
}

function resolveDockHit(
  client: Point,
  source: DragSource,
  panelType: PanelType,
  env: DropEnvironment,
  onBlockedDrop?: () => void,
): DropTarget | null {
  const host = sourceDragHost(source)
  type Hit = { entry: DropZoneEntry; rect: DOMRect; area: number }
  const hits: Hit[] = []
  // When dragging a whole canvas node, ignore drop zones owned by that same
  // node's mini-dock — dropping there would remove the source node (committing
  // the drop on its own about-to-be-destroyed dock) and the panel would vanish.
  const sourceOwnNodeId =
    source.origin.kind === 'canvas-node' ? source.origin.nodeId : null
  for (const entry of env.dropZones) {
    const rect = frameRect(entry)
    if (!rect) continue
    if (
      client.x >= rect.left &&
      client.x <= rect.right &&
      client.y >= rect.top &&
      client.y <= rect.bottom
    ) {
      const owning = entry.dockStoreApi && (sourceOwnNodeId || host === 'main-dock' || panelType === 'canvas')
        ? env.findOwningCanvasForDockStore(entry.dockStoreApi, undefined)
        : null
      if ((entry.mainDock && host === 'canvas') || (owning && (host === 'main-dock' || panelType === 'canvas'))) {
        onBlockedDrop?.()
        continue
      }
      if (owning && owning.nodeId === sourceOwnNodeId) continue
      if (entry.acceptsPanelType && !entry.acceptsPanelType(panelType)) continue
      hits.push({ entry, rect, area: rect.width * rect.height })
    }
  }
  if (hits.length === 0) return null

  // Prefer stack-level entries over zone-level, and tighter (smaller-area) fits.
  hits.sort((a, b) => {
    const specA = a.entry.stackId ? 0 : 1
    const specB = b.entry.stackId ? 0 : 1
    if (specA !== specB) return specA - specB
    return a.area - b.area
  })
  const best = hits[0]
  const targetStore = best.entry.dockStoreApi
  if (!targetStore) return null

  if (best.entry.stackId) {
    const edge = resolveDropEdge(client.x, client.y, best.rect)
    if (edge === null) return null
    const isSelfStack =
      source.origin.kind === 'dock-tab' &&
      source.origin.dockStoreApi === targetStore &&
      best.entry.stackId === source.origin.stackId
    if (isSelfStack) {
      // A lone panel can't meaningfully split against its own stack (the other
      // half would be empty), so suppress lone-panel self-splits. But dragging
      // that lone tab back onto its own tab strip (center) is a valid no-op that
      // should still preview as "+ new tab" — so let center fall through to the
      // dock-tab target below. The commit treats it as a no-op (see commit.ts).
      // Multi-panel self-drops (center re-dock or edge split) are real changes.
      const zones = (targetStore.getState() as { zones?: WindowDockState }).zones
      const stack = zones ? findTabStackAcrossZones(zones, best.entry.stackId) : null
      const lonePanel = !stack || stack.panelIds.length <= 1
      if (lonePanel && edge !== 'center') return null
    }
    if (edge === 'center') {
      return { kind: 'dock-tab', dockStoreApi: targetStore, stackId: best.entry.stackId }
    }
    return {
      kind: 'dock-split',
      dockStoreApi: targetStore,
      stackId: best.entry.stackId,
      edge,
    }
  }
  return { kind: 'dock-zone', dockStoreApi: targetStore, zone: best.entry.zone }
}

// -----------------------------------------------------------------------------
// Canvas-surface hit testing
// -----------------------------------------------------------------------------

function resolveCanvasHit(
  cursor: { client: Point },
  source: DragSource,
  grab: Point,
  ghostSize: Size,
  env: DropEnvironment,
  snap: boolean,
): DropTarget | null {
  const hit = env.canvasAtCursor(cursor.client)
  if (!hit) return null
  const { canvasStoreApi, rect } = hit
  const state = canvasStoreApi.getState()

  const rawOrigin = cursorToCanvasOrigin(
    cursor,
    rect,
    state.zoomLevel,
    state.viewportOffset,
    grab,
  )
  // Snap the committed origin to the grid when snap-to-grid is active. When
  // snapping, also compute the screen-px rect for the snapped landing position so
  // the overlay can preview it (the ghost previews the grid cell the panel will
  // land in rather than free-tracking the cursor 1:1).
  const requested = snap ? snapToGrid(rawOrigin, CANVAS_GRID_SIZE) : rawOrigin
  const from = source.origin
  const moving = from.kind === 'canvas-node' && from.canvasStoreApi === canvasStoreApi
  const ids=moving?[from.nodeId,...(from.members??[]).map(m=>m.nodeId).filter(id=>!state.nodes[id]?.isPinned)]:[]
  const sections=state.sections??[]
  const destination=sectionAt(sections,{x:rawOrigin.x+grab.x,y:rawOrigin.y+grab.y})?.id??null
  const plan=moving&&sections.length?planMembership(state,ids,requested,destination):null
  const origin = moving
    ? sections.length?plan?.origin:clearTranslation(state.nodes,ids,requested)
    : clearOrigin(requested,ghostSize,[...Object.values(state.nodes).map(restingRect),...sections.map(sectionRect)])
  if (!origin) return null
  const ghostRect = snap || origin !== requested
    ? snappedGhostScreenRect(origin, rect, state.zoomLevel, state.viewportOffset, ghostSize)
    : undefined

  // Source is a canvas-node already on this canvas → reposition (move existing).
  if (source.origin.kind === 'canvas-node' && source.origin.canvasStoreApi === canvasStoreApi) {
    return {
      kind: 'canvas-reposition',
      ...(plan?{destination,previewSections:plan.sections,baseSections:sections}:{}),
      canvasStoreApi: source.origin.canvasStoreApi,
      nodeId: source.origin.nodeId,
      origin,
      ghostRect,
    }
  }

  // (A dock-tab dragged from a per-canvas-node mini-dock back onto its own
  // canvas falls through to canvas-add below — the user is detaching that
  // specific tab into a new node. Single-tab tab-drags are dispatched as
  // `canvas-node` specs by the host, so they hit the branch above instead.)

  return {
    kind: 'canvas-add',
    canvasStoreApi,
    origin,
    size: ghostSize,
    ghostRect,
  }
}

/** Screen-px rect for a canvas-space origin + ghost size, given the canvas
 *  container's client rect and its zoom/pan. Used to preview the snapped landing
 *  position during a snap-to-grid drag. */
function snappedGhostScreenRect(
  origin: Point,
  containerRect: DOMRect,
  zoom: number,
  viewportOffset: Point,
  ghostSize: Size,
): GhostRect {
  const view = canvasToView(origin, zoom, viewportOffset)
  return {
    left: containerRect.left + view.x,
    top: containerRect.top + view.y,
    width: ghostSize.width * zoom,
    height: ghostSize.height * zoom,
  }
}
