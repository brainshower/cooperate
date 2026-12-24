import { planMembership, sectionRect } from '../../shared/canvasSections'
import { clearTranslation, rectsOverlap, restingRect } from '../../shared/canvasGeometry'
// =============================================================================
// commitDrop — apply a resolved DropTarget. Pure switch over target.kind. Owns
// every source→target combination directly. Cross-window / detach are delegated to
// caller-provided callbacks so the dispatcher owns the IPC + history side
// effects.
// =============================================================================

import type { PanelTransferSnapshot, PanelType, DockDropTarget, Point, Size } from '../../shared/types'
import type { StoreApi } from 'zustand'
import type { CanvasStore } from '../stores/canvasStore'
import type { DragSource, DropTarget } from './types'
import { findZoneForStack, findTabStackAcrossZones } from '../stores/dockTreeUtils'
import { getDefaultSession } from './session'

export interface CommitContext {
  /** Cross-window resolve callback — ask the main process whether another
   *  window claimed the drop. */
  crossWindowResolve(): Promise<{ claimed: boolean; rejected?: true; rejection?: 'placement' }>
  /** Cancel the active cross-window drag (no window claimed it). */
  crossWindowCancel(): void
  /** Detach the panel into a new dock window. Returns the new windowId, or
   *  null if the main process refused (e.g. fullscreen lock). */
  dragDetach(snapshot: PanelTransferSnapshot, workspaceId: string): Promise<number | null>
  /** Build the transfer snapshot for the source. Called once if a detach is
   *  actually required. */
  buildSnapshot(): PanelTransferSnapshot | null
  workspaceId: string
  /** Notified after the panel is removed from the source canvas — used by the
   *  hook to release terminal PTYs / xterm instances. */
  onRemovedFromCanvas?: (panelId: string, panelType: PanelType) => void
  /** Same-window move hook — arms the terminal registry so a remounted
   *  TerminalPanel reconnects to the live PTY instead of spawning a fresh one. */
  prepareLocalRemount?: (panelId: string, panelType: PanelType) => void
  /** Hold the drag source hidden while the detach commit's IPC round-trips are
   *  in flight — the drag state is already reset by then, so without this the
   *  source flashes at its pre-drag position until removal lands. Called
   *  synchronously before the commit's first await; `end` is guaranteed via
   *  finally (source removed, or detach refused and the source reappears). */
  beginPendingDetach?: (panelId: string, nodeId: string | null) => void
  endPendingDetach?: (panelId: string) => void
}

export async function commitDrop(
  source: DragSource,
  target: DropTarget,
  panel: { id: string; type: PanelType; title: string },
  ctx: CommitContext,
): Promise<void> {
  if (source.origin.kind === 'canvas-node') {
    const { canvasStoreApi, nodeId } = source.origin
    if (canvasStoreApi?.getState().nodes[nodeId]?.isPinned) return
  }
  switch (target.kind) {
    case 'canvas-reposition': {
      const store = target.canvasStoreApi.getState()
      const from = source.origin
      if (from.kind !== 'canvas-node') return
      // Locked windows never move with a group; they stay as obstacles (REQ-003 AC2).
      const ids = [target.nodeId, ...(from.members ?? []).map(m => m.nodeId).filter(id => !store.nodes[id]?.isPinned)]
      if (target.baseSections && store.sections !== target.baseSections) return
      const plan=store.sections?.length?planMembership(store,ids,target.origin,target.destination??null):null
      const destination = store.sections?.length?plan?.origin:clearTranslation(store.nodes, ids, target.origin)
      if (target.previewSections && JSON.stringify(plan?.sections)!==JSON.stringify(target.previewSections)) return
      if (!destination || destination.x !== target.origin.x || destination.y !== target.origin.y) return
      const start = store.nodes[target.nodeId].origin
      const dx = destination.x - start.x
      const dy = destination.y - start.y
      if (!dx && !dy) return
      if (from.startOrigin && (from.startOrigin.x !== start.x || from.startOrigin.y !== start.y)) return
      if (from.members?.some(m => {
        const node = store.nodes[m.nodeId]
        return node.origin.x !== m.startOrigin.x || node.origin.y !== m.startOrigin.y
      })) return
      store.pushHistory()
      target.canvasStoreApi.setState(state => {
        const nodes = { ...state.nodes }
        for (const id of ids) {
          const node = nodes[id]
          nodes[id] = { ...node, origin: { x: node.origin.x + dx, y: node.origin.y + dy } }
        }
        const group = ids.length > 1 ? `move:${Date.now()}:${target.nodeId}` : undefined
        for (const node of Object.values(nodes)) {
          if (!ids.includes(node.id) && node.smartNeighbors?.some(id => ids.includes(id))) {
            nodes[node.id] = { ...node, smartNeighbors: node.smartNeighbors.filter(id => !ids.includes(id)) }
          }
        }
        for (const id of ids) {
          const node = nodes[id]
          if (!node) continue
          const neighbors = group ? [] : Object.values(nodes).filter(other => {
            if (other.id === id) return false
            const dx = Math.max(0, node.origin.x - other.origin.x - other.size.width, other.origin.x - node.origin.x - node.size.width)
            const dy = Math.max(0, node.origin.y - other.origin.y - other.size.height, other.origin.y - node.origin.y - node.size.height)
            return Math.hypot(dx, dy) <= 120
          }).map(other => other.id)
          nodes[id] = { ...node, smartGroup: group, smartNeighbors: group ? undefined : neighbors }
        }
        return plan?{nodes,sections:plan.sections,activeSectionId:target.destination}:{nodes}
      })
      return
    }

    case 'canvas-add': {
      // Canvas-on-canvas is unsupported — refuse the drop instead of removing
      // the panel from its source (which would silently delete a canvas tab).
      if (panel.type === 'canvas') return
      if(target.canvasStoreApi.getState().sections?.some(s=>rectsOverlap(target,sectionRect(s))))return
      if (Object.values(target.canvasStoreApi.getState().nodes).some(node =>
        rectsOverlap(target, restingRect(node)))) return
      ctx.prepareLocalRemount?.(source.panelId, panel.type)
      // Remove the panel from its current location first so addNode doesn't
      // race with a stale duplicate (terminal PTY, xterm DOM, etc.).
      removeFromSource(source)
      placeNodeOnCanvas(target.canvasStoreApi, panel.id, panel.type, target.origin, target.size)
      return
    }

    case 'dock-zone': {
      ctx.prepareLocalRemount?.(source.panelId, panel.type)
      removeFromSource(source)
      target.dockStoreApi.getState().dockPanel(panel.id, target.zone)
      return
    }

    case 'dock-tab':
    case 'dock-split': {
      const targetState = target.dockStoreApi.getState()
      const zone = findZoneForStack(targetState.zones, target.stackId)
      // Stack vanished between resolve and commit — abort without touching the
      // source.
      if (!zone) return
      // Lone tab dropped back onto its own stack (center): it's already the sole
      // occupant, so undock+redock would prune the stack out from under the
      // redock. Leave the layout untouched — a visual no-op. (resolve.ts still
      // returns this target so the "+ new tab" preview shows during the drag.)
      if (
        target.kind === 'dock-tab' &&
        source.origin.kind === 'dock-tab' &&
        source.origin.dockStoreApi === target.dockStoreApi &&
        source.origin.stackId === target.stackId
      ) {
        const stack = findTabStackAcrossZones(targetState.zones, target.stackId)
        if (!stack || stack.panelIds.length <= 1) return
      }
      const dockTarget: DockDropTarget =
        target.kind === 'dock-tab'
          ? { type: 'tab', stackId: target.stackId }
          : { type: 'split', stackId: target.stackId, edge: target.edge }
      ctx.prepareLocalRemount?.(source.panelId, panel.type)
      removeFromSource(source)
      targetState.dockPanel(panel.id, zone, dockTarget)
      return
    }

    case 'detach': {
      // The awaits below are real IPC round-trips, and the drag state has
      // already been reset — keep the source hidden until removal (or refusal)
      // so it doesn't flash at its pre-drag position in between.
      ctx.beginPendingDetach?.(
        source.panelId,
        source.origin.kind === 'canvas-node' ? source.origin.nodeId : null,
      )
      try {
        // Ask the main process whether any other window claimed the
        // cross-window drag. If so, just clean up the source.
        const { claimed, rejected } = await ctx.crossWindowResolve()
        if (rejected) {
          return
        }
        if (claimed) {
          removeFromSource(source)
          ctx.onRemovedFromCanvas?.(source.panelId, panel.type)
          return
        }
        // No window claimed: spawn a new dock window holding the panel.
        const snapshot = ctx.buildSnapshot()
        if (!snapshot) {
          ctx.crossWindowCancel()
          return
        }
        const winId = await ctx.dragDetach(snapshot, ctx.workspaceId)
        if (winId != null) {
          removeFromSource(source)
          ctx.onRemovedFromCanvas?.(source.panelId, panel.type)
        }
        return
      } finally {
        ctx.endPendingDetach?.(source.panelId)
      }
    }
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** Add a panel as a node on a canvas, then size + focus it. Shared by the
 *  same-window `canvas-add` commit and the cross-window remote-drop handler so
 *  both place panels identically. */
export function placeNodeOnCanvas(
  canvasStoreApi: StoreApi<CanvasStore>,
  panelId: string,
  panelType: PanelType,
  origin: Point,
  size: Size,
): void {
  const newNodeId = canvasStoreApi.getState().addNode(panelId, panelType, origin, size, true)
  canvasStoreApi.getState().resizeNode(newNodeId, size)
  canvasStoreApi.getState().focusNode(newNodeId)
}

function removeFromSource(
  source: DragSource,
): void {
  const origin = source.origin
  if (origin.kind === 'dock-tab') {
    try {
      origin.dockStoreApi.getState().undockPanel(source.panelId)
    } catch {
      // Swallow — the source dock may have unmounted mid-drag (cross-window).
    }
  } else if (origin.kind === 'canvas-node') {
    const store = getDefaultSession().reconcileCanvasStoreForNode(
      origin.nodeId,
      origin.canvasStoreApi,
    )
    store?.getState().pushHistory()
    store?.getState().finalizeRemoveNode(origin.nodeId)
  }
}
