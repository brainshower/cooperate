import { perfCount } from '../../lib/perf/perfClient'
// =============================================================================
// Nodes slice — node lifecycle (create/remove/move/resize), focus, z-order,
// maximize, per-node dock layout, and node queries.
// =============================================================================

import type { CanvasNodeState, Rect, Size } from '../../../shared/types'
import { PANEL_DEFAULT_SIZES } from '../../../shared/types'
import { collectPanelIds } from '../../../shared/collectPanelIds'
import {
  retainMembers,
  recoverScene,
  restoreSections,
  sectionInterior,
  sectionRect,
  sectionAt,
  planMembership,
  owner,
} from '../../../shared/canvasSections'
import { clearOrigin, containsRect, rectsOverlap, resizeTogether, restingRect, validRect } from '../../../shared/canvasGeometry'
import { boundsOf, focusFraming, panToShow } from './focusFraming'
import { findFreePosition, nearestFreePosition } from '../../canvas/placement'
import type { CanvasGet, CanvasSet, CanvasStoreActions, CanvasStoreState } from './storeTypes'
import { generateId, IS_E2E } from './helpers'
import { focusedNodeId } from './selectionModel'

type NodesActions = Pick<
  CanvasStoreActions,
  | 'addNode'
  | 'removeNode'
  | 'finalizeRemoveNode'
  | 'setNodeAnimationState'
  | 'moveNode'
  | 'resizeNode'
  | 'applyGeometry'
  | 'focusNode'
  | 'unfocus'
  | 'toggleMaximize'
  | 'fitNodeContents'
  | 'focusAndCenter'
  | 'moveToFront'
  | 'moveToBack'
  | 'togglePin'
  | 'setNodeActiveWorktree'
  | 'setNodeDockLayout'
  | 'nodeForPanel'
  | 'sortedNodesByCreationOrder'
  | 'nextNode'
  | 'previousNode'
>

function windowBounds(state: ReturnType<CanvasGet>, viewportSize: Size = state.containerSize): Rect {
  const { containerSize, viewToCanvas, zoomLevel } = state
  const start = viewToCanvas({ x: 0, y: 0 })
  const end = viewToCanvas({ x: containerSize.width || viewportSize.width, y: containerSize.height || viewportSize.height })
  const padding = 20 / zoomLevel
  return {
    origin: { x: start.x + padding, y: start.y + padding },
    size: { width: end.x - start.x - 2 * padding, height: end.y - start.y - 2 * padding },
  }
}

/** Largest requested rectangle that can grow from the existing top-left. */
function fitInPlace(node: Rect, requested: Size, obstacles: Rect[]): Size {
  if (obstacles.some(other => rectsOverlap(node, other))) return node.size
  const nearby = obstacles.filter(other => rectsOverlap({ origin: node.origin, size: requested }, other))
  const widths = [requested.width, ...nearby.map(other => other.origin.x - node.origin.x)]
  let best = node.size
  for (const width of widths) {
    if (width < node.size.width || width > requested.width) continue
    const height = nearby.reduce((cap, other) => {
      if (node.origin.x + width <= other.origin.x || other.origin.x + other.size.width <= node.origin.x) return cap
      return Math.min(cap, other.origin.y - node.origin.y)
    }, requested.height)
    if (height < node.size.height) continue
    if (width * height > best.width * best.height ||
      (width * height === best.width * best.height && height > best.height)) best = { width, height }
  }
  return best
}

export function createNodesSlice(set: CanvasSet, get: CanvasGet): NodesActions {
  return {
    addNode(panelId, panelType, position, size, exact = panelType === 'search', reveal = true) {
      // Canvas-on-canvas is unsupported and produces broken interaction (nested
      // zoom, ambiguous drag targets, duplicate stores keyed by the same id).
      // Refuse at the data layer regardless of which UI path tried it.
      if (panelType === 'canvas') {
        return ''
      }
      const state = get()
      const defaultSize = size ?? PANEL_DEFAULT_SIZES[panelType]
      // Panel membership is owned solely by each node's dock tree.
      const existing = Object.values(state.nodes).find((n) => collectPanelIds(n.dockLayout).includes(panelId))
      if (existing?.isPinned) {
        state.focusNode(existing.id)
        return existing.id
      }
      const others = { ...state.nodes }
      if (existing) delete others[existing.id]
      const obstacles = [...Object.values(others).map(restingRect),...state.sections.map(sectionRect)]
      const requested = exact && position
        ? position
        : findFreePosition(others, existing ? null : focusedNodeId(state), defaultSize, position)
      if (!validRect({ origin: requested, size: defaultSize })) return ''
      const viewport = windowBounds(state)
      const preferred = panelType === 'browser' && !exact
        ? nearestFreePosition(position ?? requested, defaultSize, obstacles, viewport) ?? requested
        : requested
      const nodeId=existing?.id??generateId()
      const target=position&&'fromCanvasMenu' in position&&position.fromCanvasMenu?sectionAt(state.sections,position):undefined
      const proposed:CanvasNodeState={id:nodeId,origin:preferred,size:defaultSize,creationIndex:state.nextCreationIndex,zOrder:state.nextZOrder,dockLayout:{type:'tabs',id:generateId(),panelIds:[panelId],activeIndex:0}}
      const join=target&&position?planMembership({nodes:{...others,[nodeId]:proposed},sections:state.sections},[nodeId],position,target.id):null
      const sections=join?.sections??(existing?retainMembers(state.sections,others):state.sections)
      const point = join?.origin ?? clearOrigin(preferred, defaultSize, obstacles, viewport)
      const origin = { x: point.x, y: point.y }
      const placed = { origin, size: defaultSize }
      // A user's own pin ('pan') is shown by moving the view just enough at the current zoom,
      // widening only when it can't fit at that zoom.
      const pan = reveal === 'pan' && validRect(placed) ? panToShow(placed, state.zoomLevel, state.viewportOffset, state.containerSize) : null
      if (pan) {
        if (pan.offset.x !== state.viewportOffset.x || pan.offset.y !== state.viewportOffset.y) state.setZoomAndOffset(pan.zoom, pan.offset)
      }
      // Keep the invoking area in frame when the only available spot is outside it.
      else if (reveal && validRect(viewport) && (reveal === 'pan' || origin.x !== preferred.x || origin.y !== preferred.y) && !containsRect(viewport, placed)) {
        const camera = focusFraming(boundsOf([viewport, placed])!, state.containerSize)
        state.setZoomAndOffset(camera.zoom, camera.offset)
      }
      state.pushHistory()
      if (existing) {
        set({
          sections,
          nodes: {
            ...state.nodes,
            [existing.id]: {
              ...existing,
              origin,
              preMaximizeOrigin: undefined,
              preMaximizeSize: undefined,
              size: defaultSize,
              zOrder: state.nextZOrder,
            },
          },
          nextZOrder: state.nextZOrder + 1,
          selection: [existing.id],
          selectionActive: true,
        })
        return existing.id
      }
      const node: CanvasNodeState = {...proposed,origin,animationState:IS_E2E?'idle':'entering'}
      set({
        sections,
        nodes: { ...state.nodes, [nodeId]: node },
        nextZOrder: state.nextZOrder + 1,
        nextCreationIndex: state.nextCreationIndex + 1,
      })

      return nodeId
    },

    removeNode(id) {
      if (get().nodes[id]) get().pushHistory()
      set((state) => {
        const node = state.nodes[id]
        if (!node) return state
        // Drop the node from the selection now (it's on its way out) and
        // deactivate if it was the active lead, so nothing renders a ring/halo
        // on an unmounting node.
        const wasActiveLead = focusedNodeId(state) === id
        return {
          nodes: {
            ...state.nodes,
            [id]: { ...node, animationState: 'exiting' as const },
          },
          selection: state.selection.filter((x) => x !== id),
          selectionActive: wasActiveLead ? false : state.selectionActive,
        }
      })
    },

    finalizeRemoveNode(nodeId) {
      const { [nodeId]: _, ...rest } = get().nodes
      for (const [id, node] of Object.entries(rest)) {
        if (node.smartNeighbors?.includes(nodeId)) rest[id] = { ...node, smartNeighbors: node.smartNeighbors.filter(other => other !== nodeId) }
      }
      set((state) => ({
        nodes: rest,
        sections: retainMembers(state.sections, rest),
        // Defensive: ensure a finalized node never lingers in the selection.
        selection: state.selection.includes(nodeId)
          ? state.selection.filter((x) => x !== nodeId)
          : state.selection,
      }))
    },

    setNodeAnimationState(nodeId, state) {
      const node = get().nodes[nodeId]
      if (node) {
        set({ nodes: { ...get().nodes, [nodeId]: { ...node, animationState: state } } })
      }
    },

    moveNode(id, origin) {
      set((state) => {
        const node = state.nodes[id]
        if (!node || node.isPinned || !validRect({ origin, size: node.size })) return state
        const parent=owner(state.sections,id)
        if(parent){
          const plan=planMembership(state,[id],origin,parent.id)
          return plan?{nodes:{...state.nodes,[id]:{...node,origin:plan.origin}},sections:plan.sections}:state
        }
        const obstacles = [...Object.values(state.nodes).filter(n => n.id !== id).map(restingRect),...state.sections.map(sectionRect)]
        const clear = clearOrigin(origin, node.size, obstacles)
        return {
          nodes: {
            ...state.nodes,
            [id]: { ...node, origin: clear },
          },
        }
      })
    },

    // REQ-029 (Research §7.4): a shared-border resize used to issue one
    // resizeNode per node per frame — k + 1 store notifications, each re-running
    // every subscriber. One set() for the whole frame.
    applyGeometry(updates) {
      if (updates.length === 0) return
      perfCount('resizeStoreWrite')
      set((state) => {
        const nodes = resizeTogether(
          state.nodes,
          updates,
          state.sections.map((s) => ({
            rect: sectionRect(s),
            interior: sectionInterior(s),
            members: s.memberNodeIds,
          })),
        )
        if (state.sections.length && restoreSections(state.sections,nodes).length!==state.sections.length)return state
        return nodes === state.nodes ? state : { nodes }
      })
    },

    resizeNode(id, size, origin) {
      get().applyGeometry([{ id, size, origin }])
    },

    focusNode(id) {
      set((state) => {
        const node = state.nodes[id]
        if (!node) return state
        return {
          nodes: {
            ...state.nodes,
            [id]: { ...node, zOrder: state.nextZOrder },
          },
          nextZOrder: state.nextZOrder + 1,
          activeSectionId: owner(state.sections, id)?.id ?? null,
          // Activating a node collapses the selection to just it and makes it
          // the active lead — so the active panel is always part of (and the
          // only member of) the selection. Mirrors a plain click.
          selection: [id],
          selectionActive: true,
          focusEpoch: state.focusEpoch + 1,
          // An explicit focus (click, switcher, auto-focus) ends keyboard-nav mode.
          suppressAutoFocus: false,
        }
      })
    },

    unfocus() {
      // Deactivate the lead but keep the selection (rings remain), matching the
      // old unfocus() which cleared focus without touching the selection.
      set({ selectionActive: false })
    },

    fitNodeContents(id, requested, allowMove = false) {
      const state = get()
      const node = state.nodes[id]
      if (!node || node.isPinned || node.preMaximizeOrigin ||
        !Number.isFinite(requested.width) || !Number.isFinite(requested.height)) return null
      const target = {
        width: Math.max(node.size.width, requested.width),
        height: Math.max(node.size.height, requested.height),
      }
      const parent = owner(state.sections, id)
      const interior = parent && sectionInterior(parent)
      const obstacles = [
        ...Object.values(state.nodes)
          .filter((other) => other.id !== id)
          .map(restingRect),
        ...state.sections.filter((s) => s !== parent).map(sectionRect),
      ]
      if (interior) {
        target.width = Math.min(target.width, interior.origin.x + interior.size.width - node.origin.x)
        target.height = Math.min(target.height, interior.origin.y + interior.size.height - node.origin.y)
      }
      let origin = node.origin
      let size = fitInPlace(node, target, obstacles)
      if (allowMove && (size.width < target.width || size.height < target.height)) {
        const free = nearestFreePosition(origin, target, obstacles, interior)
        if (free) { origin = free; size = target }
      }

      const changed = size.width !== node.size.width || size.height !== node.size.height
      if (changed) set({ nodes: { ...state.nodes, [id]: { ...node, origin, size } } })
      return { changed, capped: requested.width > size.width || requested.height > size.height }
    },

    toggleMaximize(id, viewportSize, mode) {
      const state = get()
      const node = state.nodes[id]
      if (!node || node.isPinned) return

      const expanded = node.preMaximizeOrigin != null && node.preMaximizeSize != null
      if (!expanded && mode === 'restore') return

      let updated: CanvasNodeState
      if (expanded) {
        updated = {
          ...node,
          origin: node.preMaximizeOrigin!,
          size: node.preMaximizeSize!,
          preMaximizeOrigin: undefined,
          preMaximizeSize: undefined,
        }
      } else {
        const { origin, size } = windowBounds(state, viewportSize)
        if (size.width <= 0 || size.height <= 0) return
        updated = { ...node, origin, size, preMaximizeOrigin: node.origin, preMaximizeSize: node.size }
      }

      // Focus the node as well (bump zOrder)
      updated = { ...updated, zOrder: state.nextZOrder }

      set({
        nodes: { ...state.nodes, [id]: updated },
        nextZOrder: state.nextZOrder + 1,
        selection: [id],
        selectionActive: true,
        focusEpoch: state.focusEpoch + 1,
      })
    },

    nodeForPanel(panelId) {
      const { nodes } = get()
      const found = Object.values(nodes).find((n) => collectPanelIds(n.dockLayout).includes(panelId))
      return found?.id ?? null
    },

    sortedNodesByCreationOrder() {
      const { nodes } = get()
      return Object.values(nodes).sort((a, b) => a.creationIndex - b.creationIndex)
    },

    nextNode() {
      const focused = focusedNodeId(get())
      const sorted = get().sortedNodesByCreationOrder()
      if (sorted.length === 0) return null
      if (!focused) return sorted[0].id
      const index = sorted.findIndex((n) => n.id === focused)
      if (index === -1) return sorted[0].id
      return sorted[(index + 1) % sorted.length].id
    },

    previousNode() {
      const focused = focusedNodeId(get())
      const sorted = get().sortedNodesByCreationOrder()
      if (sorted.length === 0) return null
      if (!focused) return sorted[sorted.length - 1].id
      const index = sorted.findIndex((n) => n.id === focused)
      if (index === -1) return sorted[sorted.length - 1].id
      return sorted[(index - 1 + sorted.length) % sorted.length].id
    },

    moveToFront(nodeId) {
      set((state) => {
        const node = state.nodes[nodeId]
        if (!node) return state
        return {
          nodes: { ...state.nodes, [nodeId]: { ...node, zOrder: state.nextZOrder } },
          nextZOrder: state.nextZOrder + 1,
        }
      })
    },

    moveToBack(nodeId) {
      set((state) => {
        const node = state.nodes[nodeId]
        if (!node) return state
        const nodeList = Object.values(state.nodes)
        const minZOrder = nodeList.reduce((min, n) => Math.min(min, n.zOrder), Infinity)
        return {
          nodes: { ...state.nodes, [nodeId]: { ...node, zOrder: minZOrder - 1 } },
        }
      })
    },

    focusAndCenter(nodeId) {
      const state = get()
      const node = state.nodes[nodeId]
      if (!node) return
      const updated = { ...node, zOrder: state.nextZOrder }
      const cs = state.containerSize
      const zoom = state.zoomLevel
      const newState: Partial<CanvasStoreState> = {
        nodes: { ...state.nodes, [nodeId]: updated },
        nextZOrder: state.nextZOrder + 1,
        selection: [nodeId],
        selectionActive: true,
        focusEpoch: state.focusEpoch + 1,
      }
      if (cs.width > 0 && cs.height > 0) {
        newState.viewportOffset = {
          x: cs.width / 2 - (node.origin.x + node.size.width / 2) * zoom,
          y: cs.height / 2 - (node.origin.y + node.size.height / 2) * zoom,
        }
      }
      set(newState)
    },

    togglePin(id) {
      set((state) => {
        const node = state.nodes[id]
        if (!node) return state
        const nodes = { ...state.nodes, [id]: { ...node, isPinned: !node.isPinned } }
        // Unlocking repairs overlaps; a section grows rather than losing a member.
        return node.isPinned ? recoverScene(nodes, state.sections) : { nodes }
      })
    },

    setNodeActiveWorktree(nodeId, worktreeId) {
      const cur = get().nodeActiveWorktreeId
      if (cur[nodeId] === worktreeId) return
      if (worktreeId === null && !(nodeId in cur)) return
      const next = { ...cur }
      if (worktreeId === null) delete next[nodeId]
      else next[nodeId] = worktreeId
      set({ nodeActiveWorktreeId: next })
    },

    setNodeDockLayout(nodeId, layout) {
      set((state) => {
        const node = state.nodes[nodeId]
        if (!node) return state
        if (!layout) {
          const { [nodeId]: _removed, ...nodes } = state.nodes
          return {
            nodes,
            selection: state.selection.filter((id) => id !== nodeId),
            selectionActive: false,
          }
        }
        return {
          nodes: {
            ...state.nodes,
            [nodeId]: { ...node, dockLayout: layout },
          },
        }
      })
    },
  }
}
