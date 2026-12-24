import { useRenderCount } from '../lib/perf/perfClient'
// =============================================================================
// CanvasGrid — screen-space CSS-background grid (dots or lines).
//
// Renders OUTSIDE the world's transform so the pattern always lands on whole
// device pixels and looks identical at every zoom level. The pattern step is
// computed in screen px (BASE_SPACING * zoom), and background-position slides
// the pattern with the pan offset.
//
// Performance: viewportOffset AND zoomLevel are subscribed imperatively (no
// React re-render during pan or zoom — REQ-030, Research §7.5). Only the grid
// style and container size trigger a re-render.
// =============================================================================

import React, { useRef, useEffect } from 'react'
import { useCanvasStoreApi } from '../stores/CanvasStoreContext'
import { useWorkspaceConfig } from '../stores/workspaceConfigStore'
import { CANVAS_GRID_SIZE } from './layoutEngine'

interface CanvasGridProps {
  workspaceId: string
  containerWidth: number
  containerHeight: number
}

const BASE_SPACING = CANVAS_GRID_SIZE

// LOD: when zoomed out, the on-screen step would get too small. Double the
// canvas-space spacing until the screen step is comfortably readable.
const MIN_SCREEN_STEP = 16
/** Screen-pixel grid step for a zoom — the LOD doubling rule, unchanged. */
export function gridStep(zoom: number): number {
  let canvasStep = BASE_SPACING
  while (canvasStep * zoom < MIN_SCREEN_STEP) canvasStep *= 2
  return canvasStep * zoom
}

const CanvasGrid: React.FC<CanvasGridProps> = ({
  workspaceId,
  containerWidth,
  containerHeight,
}) => {
  useRenderCount('CanvasGrid')
  const canvasApi = useCanvasStoreApi()
  const style = useWorkspaceConfig(workspaceId).appearance.gridStyle

  const divRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (style === 'none') return
    const apply = (zoom: number, offsetX: number, offsetY: number) => {
      const el = divRef.current
      if (!el) return
      const step = gridStep(zoom)
      el.style.backgroundSize = `${step}px ${step}px`
      el.style.backgroundPosition = `${offsetX}px ${offsetY}px`
    }
    const { zoomLevel, viewportOffset } = canvasApi.getState()
    apply(zoomLevel, viewportOffset.x, viewportOffset.y)
    const unsubscribe = canvasApi.subscribe((state, prev) => {
      if (state.viewportOffset !== prev.viewportOffset || state.zoomLevel !== prev.zoomLevel) {
        apply(state.zoomLevel, state.viewportOffset.x, state.viewportOffset.y)
      }
    })
    return unsubscribe
  }, [canvasApi, style])

  if (style === 'none') return null

  const { zoomLevel: initialZoom, viewportOffset: initialOffset } = canvasApi.getState()
  const step = gridStep(initialZoom)

  const backgroundImage =
    style === 'lines'
      ? `linear-gradient(to right, var(--grid-line) 1px, transparent 1px), linear-gradient(to bottom, var(--grid-line) 1px, transparent 1px)`
      : `radial-gradient(circle, var(--grid-dot) 1px, transparent 1px)`

  return (
    <div
      ref={divRef}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: containerWidth,
        height: containerHeight,
        pointerEvents: 'none',
        zIndex: 0,
        backgroundImage,
        backgroundSize: `${step}px ${step}px`,
        backgroundPosition: `${initialOffset.x}px ${initialOffset.y}px`,
      }}
    />
  )
}

export default React.memo(CanvasGrid)
