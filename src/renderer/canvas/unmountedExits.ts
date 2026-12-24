// =============================================================================
// unmountedExits — a removed node that isn't mounted goes at once.
//
// `removeNode` only marks a node `exiting`; the mounted CanvasNode plays its exit
// and then finalizes it. A node culled out of view (off screen, CanvasPanel's
// `mountedNodeIds`) has no CanvasNode to do that, so without this it stayed in the
// store for good: closed, but still counted, navigated to and saved.
// =============================================================================

import { useEffect, useRef } from 'react'
import type { StoreApi } from 'zustand'
import type { CanvasStore } from '../stores/canvas/storeTypes'

/** Finalize every `exiting` node of `store` that isn't in `mounted`. */
export function finalizeUnmountedExits(store: StoreApi<CanvasStore>, mounted: ReadonlySet<string>): void {
  for (const [nodeId, node] of Object.entries(store.getState().nodes)) {
    if (node.animationState === 'exiting' && !mounted.has(nodeId)) store.getState().finalizeRemoveNode(nodeId)
  }
}

/** While a canvas shows `mountedNodeIds`, its other nodes leave as soon as they are removed. */
export function useFinalizeUnmountedExits(store: StoreApi<CanvasStore>, mountedNodeIds: readonly string[]): void {
  const mounted = useRef<ReadonlySet<string>>(new Set())
  mounted.current = new Set(mountedNodeIds)
  useEffect(() => {
    finalizeUnmountedExits(store, mounted.current)
    return store.subscribe((state, prev) => {
      if (state.nodes !== prev.nodes) finalizeUnmountedExits(store, mounted.current)
    })
  }, [store])
  // A node culled while it was leaving: its CanvasNode unmounted before it finalized.
  useEffect(() => { finalizeUnmountedExits(store, mounted.current) }, [store, mountedNodeIds])
}
