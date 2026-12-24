import { create } from 'zustand'
import type { Rect } from '../../shared/types'

/** How far an open request panel reaches out past a canvas window's right edge
 *  (gap plus panel width, world units), per canvas node. Only panels in their
 *  `outside` form are listed: an overlay sits inside the window already. */
interface SlideoutExtents { byNode: Record<string, Record<number, number>> }
export const useSlideoutExtents = create<SlideoutExtents>(() => ({ byNode: {} }))

let nextId = 0
/** Record one open panel's reach beside a node. Returns its removal. */
export function setSlideoutExtent(nodeId: string, reach: number): () => void {
  const id = ++nextId
  useSlideoutExtents.setState(({ byNode }) => ({ byNode: { ...byNode, [nodeId]: { ...byNode[nodeId], [id]: reach } } }))
  return () => useSlideoutExtents.setState(({ byNode }) => {
    const { [id]: _gone, ...rest } = byNode[nodeId] ?? {}
    const { [nodeId]: _node, ...others } = byNode
    return { byNode: Object.keys(rest).length ? { ...others, [nodeId]: rest } : others }
  })
}

/** The window together with any request panel open beside it: the panel is part of
 *  the window while it is open, so an arrow aimed at the window lands on its outer edge. */
export function withSlideout(nodeId: string, rect: Rect | undefined): Rect | undefined {
  const reaches = Object.values(useSlideoutExtents.getState().byNode[nodeId] ?? {})
  if (!rect || !reaches.length) return rect
  return { origin: rect.origin, size: { width: rect.size.width + Math.max(...reaches), height: rect.size.height } }
}
