// The bottom bar's measured fold point (Toolbar and Sidebar REQ-007, Build Spec
// C-3). The bar stays horizontal only while it fits with room for the minimap
// button on each side; otherwise it folds into the compact button.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Clearance each side: a 16 px edge, the 44 px minimap button and a 16 px gap. */
export const TOOLBAR_SIDE_CLEARANCE = 16 + 44 + 16
/** The bar needs its own width plus the clearance on both sides. */
export const TOOLBAR_FIT_MARGIN = 2 * TOOLBAR_SIDE_CLEARANCE
/** Folded, the canvas must grow this much past the fold point before the bar
 *  unfolds, so a width resting on the boundary does not flip back and forth. */
export const TOOLBAR_FIT_HYSTERESIS = 8

export type ToolbarFitLayout = 'horizontal' | 'compact'

/**
 * The layout for a canvas area `areaWidth` wide and a horizontal bar
 * `barWidth` wide, given the current layout. Before either is measured the
 * current layout stays (horizontal on first render, so nothing flashes). The
 * bar is never horizontal below the fold point; the hysteresis only delays
 * unfolding.
 */
export function chooseToolbarLayout(current: ToolbarFitLayout, areaWidth: number, barWidth: number): ToolbarFitLayout {
  if (areaWidth <= 0 || barWidth <= 0) return current
  const needed = barWidth + TOOLBAR_FIT_MARGIN
  if (current === 'horizontal') return areaWidth >= needed ? 'horizontal' : 'compact'
  return areaWidth >= needed + TOOLBAR_FIT_HYSTERESIS ? 'horizontal' : 'compact'
}

/**
 * Choose the bottom bar's layout from the canvas area's width and the bar's own
 * natural width. `anchorRef` is any element inside the canvas area; `barRef`
 * is the horizontal bar, measured whenever it is on screen. Folded, the last
 * measured bar width is used. When `contentKey` changes (an extension button
 * came or went), the bar is shown horizontal again for one layout pass and
 * measured afresh, before paint.
 */
export function useToolbarFit(
  anchorRef: RefObject<HTMLElement>,
  barRef: RefObject<HTMLElement>,
  contentKey: unknown,
): ToolbarFitLayout {
  const [layout, setLayout] = useState<ToolbarFitLayout>('horizontal')
  const [areaWidth, setAreaWidth] = useState(0)
  const barWidth = useRef(0)

  // The canvas area's width.
  useEffect(() => {
    const area = anchorRef.current?.closest('[data-canvas-area]') as HTMLElement | null
    if (!area) return
    const measure = () => setAreaWidth(area.clientWidth)
    const ro = new ResizeObserver(measure)
    ro.observe(area)
    measure()
    return () => ro.disconnect()
  }, [anchorRef])

  // New content: re-measure the bar from its horizontal form.
  const lastKey = useRef(contentKey)
  useLayoutEffect(() => {
    if (lastKey.current === contentKey) return
    lastKey.current = contentKey
    barWidth.current = 0
    setLayout('horizontal')
  }, [contentKey])

  // Measure the bar while it is horizontal, before paint, and decide: on a new
  // layout, a new canvas width or new content. (Its own size changes are caught
  // by the observer below.)
  useLayoutEffect(() => {
    if (layout === 'horizontal' && barRef.current) barWidth.current = barRef.current.offsetWidth
    setLayout((current) => chooseToolbarLayout(current, areaWidth, barWidth.current))
  }, [layout, barRef, areaWidth, contentKey])

  // The horizontal bar can change width on its own (interface size, a label).
  useEffect(() => {
    const bar = barRef.current
    if (layout !== 'horizontal' || !bar) return
    const ro = new ResizeObserver(() => {
      barWidth.current = bar.offsetWidth
      setLayout((current) => chooseToolbarLayout(current, areaWidth, barWidth.current))
    })
    ro.observe(bar)
    return () => ro.disconnect()
  }, [layout, barRef, areaWidth])

  return layout
}
