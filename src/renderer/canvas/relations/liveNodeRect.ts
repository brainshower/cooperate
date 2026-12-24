import type { StoreApi } from 'zustand'
import type { CanvasNodeState, Point, Rect } from '../../../shared/types'
import type { CanvasStore } from '../../stores/canvasStore'
import type { DragState } from '../../drag/types'
import { useDragStore } from '../../drag/store'

/**
 * The world rect each window occupies on screen right now. During a whole-node
 * drag the canvas store keeps the pre-drag origin until drop, while the ghost
 * follows the pointer; the drop target's origin is where the ghost is drawn.
 * The overlay's anchors, markers, labels and live-page mask all read this one
 * source, so they follow a dragged window every frame (REQ-016 c6).
 */
export function liveNodeRectsFrom(
  nodes: Record<string, CanvasNodeState>,
  drag: Pick<DragState, 'isDragging' | 'source' | 'target'>,
  canvas: StoreApi<CanvasStore>,
): (nodeId: string) => Rect | undefined {
  const moved = new Map<string, Point>()
  const source = drag.source?.origin
  const target = drag.target
  if (drag.isDragging && source?.kind === 'canvas-node' && source.canvasStoreApi === canvas &&
    target?.kind === 'canvas-reposition' && target.canvasStoreApi === canvas) {
    moved.set(target.nodeId, target.origin)
    const start = source.startOrigin ?? nodes[target.nodeId]?.origin
    if (start) {
      for (const member of source.members ?? []) {
        moved.set(member.nodeId, { x: member.startOrigin.x + target.origin.x - start.x, y: member.startOrigin.y + target.origin.y - start.y })
      }
    }
  }
  return nodeId => {
    const node = nodes[nodeId]
    if (!node) return undefined
    return { origin: moved.get(nodeId) ?? node.origin, size: node.size }
  }
}

export function liveNodeRects(canvas: StoreApi<CanvasStore>): (nodeId: string) => Rect | undefined {
  return liveNodeRectsFrom(canvas.getState().nodes, useDragStore.getState(), canvas)
}

export function subscribeLiveNodeRects(canvas: StoreApi<CanvasStore>, listener: () => void): () => void {
  const offCanvas = canvas.subscribe(listener)
  const offDrag = useDragStore.subscribe((state, prev) => {
    if (state.target !== prev.target || state.isDragging !== prev.isDragging || state.source !== prev.source) listener()
  })
  return () => { offCanvas(); offDrag() }
}
