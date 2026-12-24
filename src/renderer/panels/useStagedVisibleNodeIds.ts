// =============================================================================
// useStagedVisibleNodeIds — REQ-022 (UF-6, upstream 09ab0bb, adapted).
//
// On a cold canvas open every visible node constructs its Monaco / xterm /
// webview in the same frame. Stage the additions instead: the nodes in view
// join the mounted set NODE_MOUNT_BATCH per animation frame, in z-order.
// Those that are mounted without being in view (in the margin around it, or
// hosting a keep-mounted panel) follow one at a time, each once what is in
// view, in every window, has finished loading (loadQueue).
//
// Only the nodes there when the canvas opens wait like that. One made later,
// or that comes near by panning, mounts in the next frames, and one that comes
// into view mounts at once: an agent's new browser, in particular, must work
// without being in view.
//
// Correction to upstream's `visibleNodeIds.slice(0, mountLimit)`: a limit over
// the *whole* ordered list can push an already-mounted node past the limit
// when a new node is inserted before it in z-order, unmounting a live
// terminal or webview for a frame (destroying xterm state or a guest
// process). Staging here limits ADDITIONS only — a node that is mounted and
// still visible is never dropped by staging (REQ-022 c2, INV-05); a node that
// left the visible set is removed immediately (c3).
//
// The returned ids are in mount order and stay in it: a z-order change (a node
// focused and raised) leaves every mounted node's DOM position alone.
// =============================================================================

import { useEffect, useMemo, useRef, useState } from 'react'
import { whenItsTurn } from '../lib/loading/loadQueue'

export const NODE_MOUNT_BATCH = 6
/** How long a canvas may take to learn its size before its nodes mount without it. */
const SIZE_FRAMES = 30

/** The nodes in view (null: the canvas has no size yet), and when that may have changed. */
export interface NodesInView {
  ids: () => ReadonlySet<string> | null
  subscribe: (onChange: () => void) => () => void
}

export function useStagedVisibleNodeIds(visibleNodeIds: string[], inView: NodesInView): string[] {
  const mountedRef = useRef<Set<string>>(new Set())
  /** Null until the canvas opened: it has a size, so it is known what is in view. */
  const waitingRef = useRef<Set<string> | null>(null)
  const framesRef = useRef(0)
  const [tick, bump] = useState(0)

  const staged = useMemo(() => {
    const mounted = mountedRef.current
    // c3: anything no longer visible leaves now.
    const visible = new Set(visibleNodeIds)
    for (const id of mounted) if (!visible.has(id)) mounted.delete(id)
    const shown = inView.ids()
    // Before its size is known every node counts as visible: which ones are in view isn't known yet.
    if (!waitingRef.current && !shown && visibleNodeIds.length && framesRef.current < SIZE_FRAMES) return [...mounted]
    waitingRef.current ??= new Set(shown ? visibleNodeIds.filter(id => !shown.has(id)) : [])
    const waiting = waitingRef.current
    for (const id of waiting) if (!visible.has(id) || shown?.has(id)) waiting.delete(id)
    // c1: admit up to one batch of newcomers, the ones in view first.
    let budget = NODE_MOUNT_BATCH
    for (const id of visibleNodeIds) if (budget > 0 && !mounted.has(id) && shown?.has(id)) { mounted.add(id); budget-- }
    for (const id of visibleNodeIds) if (budget > 0 && !mounted.has(id) && !waiting.has(id)) { mounted.add(id); budget-- }
    // In the order they were mounted, not z-order (each node stacks by its own
    // z-index). Raising a node must never move its element in the DOM: a
    // <webview> that moves reloads its guest, which would drop an artifact's
    // unsent changes and an extension's page state on every refocus.
    return [...mounted]
  // `tick` advances once per admitted batch (below) so the next batch is computed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleNodeIds, inView, tick])

  const waiting = waitingRef.current?.size ?? 0
  const pending = staged.length + waiting < visibleNodeIds.length
  useEffect(() => {
    if (!pending) return
    const frame = requestAnimationFrame(() => { framesRef.current++; bump((n) => n + 1) })
    return () => cancelAnimationFrame(frame)
  })

  useEffect(() => {
    if (pending || !waiting) return
    const unsubscribe = inView.subscribe(() => {
      const shown = inView.ids()
      if (shown && [...waitingRef.current!].some(id => shown.has(id))) bump(n => n + 1)
    })
    const leave = whenItsTurn('open', () => {
      for (const id of waitingRef.current!) { waitingRef.current!.delete(id); break }
      bump(n => n + 1)
    })
    return () => { leave(); unsubscribe() }
  }, [pending, waiting, inView])

  return staged
}
