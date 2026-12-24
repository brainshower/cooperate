import type { CanvasNodeState, Point, Size } from '../../shared/types'
import { nudgeToFree, PLACEMENT_GAP } from './placement'
export function createWorkerPlacement() {
  const batches = new Map<string, { direction?: 'row' | 'column'; previous?: { origin: Point; size: Size } }>()
  return (nodes: Record<string, CanvasNodeState>, parent: CanvasNodeState, size: Size, batch: { id: string; index: number }, fallback?: () => Point): Point => {
    const free = (point: Point) => Object.values(nodes).every(node => point.x + size.width <= node.origin.x || node.origin.x + node.size.width <= point.x || point.y + size.height <= node.origin.y || node.origin.y + node.size.height <= point.y)
    const next = (source: { origin: Point; size: Size }, direction: 'row' | 'column'): Point => direction === 'row' ? { x: source.origin.x + source.size.width + PLACEMENT_GAP, y: source.origin.y } : { x: source.origin.x, y: source.origin.y + source.size.height + PLACEMENT_GAP }
    let state = batches.get(batch.id)
    if (batch.index === 0) {
      state = {}
      for (const direction of ['row', 'column'] as const) {
        const point = next(parent, direction)
        if (free(point)) { state = { direction, previous: { origin: point, size } }; break }
      }
      batches.set(batch.id, state)
      if (batches.size > 500) batches.delete(batches.keys().next().value!)
      if (state.previous) return state.previous.origin
      return fallback?.() ?? nudgeToFree(nodes, size, next(parent, 'row'))
    }
    if (!state?.direction || !state.previous) return fallback?.() ?? nudgeToFree(nodes, size, next(parent, 'row'))
    const desired = next(state.previous, state.direction)
    const point = free(desired) ? desired : fallback?.() ?? nudgeToFree(nodes, size, desired)
    state.previous = { origin: point, size }
    return point
  }
}
