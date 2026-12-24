// =============================================================================
// focusFraming — the one framing rule for "show me this window" (Phase 13
// REQ-013, Build Spec B.8). Used by Zoom to Focused Panel (Cmd+2), Enter, the
// switcher commit and the single-item Ctrl+Tab case.
//
// The target rectangle fills the canvas area up to a margin of
// FOCUS_ZOOM_MARGIN on the limiting side, centred, clamped to the zoom range.
// Pure: no store access, so it is table-tested and reused by the E2E specs.
// =============================================================================

import { ZOOM_MAX, ZOOM_MIN, type Point, type Rect, type Size } from '../../../shared/types'

/** Margin on each side of the limiting dimension, as a fraction of the canvas
 *  area. Tunable between 0.05 and 0.10 (Requirements §3.3). */
export const FOCUS_ZOOM_MARGIN = 0.05

/** Preferred zoom for a new window when it fits. */
export const ACTUAL_SIZE_ZOOM = 1

export interface CameraTarget {
  zoom: number
  offset: Point
}

/** The camera that frames `rect` (canvas units) in a canvas area of
 *  `containerSize` pixels: zoom = min(W·(1−2m)/w, H·(1−2m)/h) clamped to
 *  ZOOM_MIN..ZOOM_MAX, with the rect centred. */
export function focusFraming(
  rect: Rect,
  containerSize: Size,
  margin: number = FOCUS_ZOOM_MARGIN,
  opening?: { previousZoom: number; actualSizeZoom?: number },
): CameraTarget {
  const usableW = containerSize.width * (1 - 2 * margin)
  const usableH = containerSize.height * (1 - 2 * margin)
  const w = Math.max(rect.size.width, 1)
  const h = Math.max(rect.size.height, 1)
  const fit = Math.min(usableW / w, usableH / h)
  // An opening uses the same padding as Zoom to Selection, but never
  // pulls back from the zoom the user chose before placement.
  const target = opening ? Math.max(opening.previousZoom, Math.min(opening.actualSizeZoom ?? ACTUAL_SIZE_ZOOM, fit)) : fit
  const zoom = Math.min(Math.max(target, ZOOM_MIN), ZOOM_MAX)
  const centre = { x: rect.origin.x + rect.size.width / 2, y: rect.origin.y + rect.size.height / 2 }
  return {
    zoom,
    offset: {
      x: containerSize.width / 2 - centre.x * zoom,
      y: containerSize.height / 2 - centre.y * zoom,
    },
  }
}

/** Below 50% the section heading sits 38 screen pixels above the frame. */
export function frameTarget(rect: Rect, containerSize: Size, heading: boolean): CameraTarget {
  let camera = focusFraming(rect, containerSize)
  if (heading && camera.zoom < 0.5) {
    const extra = 38 / camera.zoom
    camera = focusFraming(
      {
        origin: { x: rect.origin.x, y: rect.origin.y - extra },
        size: { ...rect.size, height: rect.size.height + extra },
      },
      containerSize,
    )
  }
  return camera
}

/** The bounding rect of several node rects (origin + size), or null for none. */
export function boundsOf(rects: ReadonlyArray<Rect>): Rect | null {
  if (rects.length === 0) return null
  const minX = Math.min(...rects.map((r) => r.origin.x))
  const minY = Math.min(...rects.map((r) => r.origin.y))
  const maxX = Math.max(...rects.map((r) => r.origin.x + r.size.width))
  const maxY = Math.max(...rects.map((r) => r.origin.y + r.size.height))
  return { origin: { x: minX, y: minY }, size: { width: maxX - minX, height: maxY - minY } }
}

/** Screen pixels kept clear around a revealed window (Sections Build Spec C-08). */
export const REVEAL_CLEARANCE = 14
/** The floating canvas toolbar's band along the bottom: 16 px from the edge, about 54 px tall. */
export const TOOLBAR_BAND = 70

/** The camera that brings `rect` into view at the current zoom, moving the view just enough:
 *  14 px clear of the edges and clear of the toolbar band. `null` when it doesn't fit at this
 *  zoom; the current camera when it is already in view. */
export function panToShow(rect: Rect, zoom: number, offset: Point, containerSize: Size): CameraTarget | null {
  const m = REVEAL_CLEARANCE
  const top = m, left = m, right = containerSize.width - m, bottom = containerSize.height - m - TOOLBAR_BAND
  const w = rect.size.width * zoom, h = rect.size.height * zoom
  if (w > right - left || h > bottom - top) return null
  const x = rect.origin.x * zoom + offset.x, y = rect.origin.y * zoom + offset.y
  const dx = x < left ? left - x : x + w > right ? right - (x + w) : 0
  const dy = y < top ? top - y : y + h > bottom ? bottom - (y + h) : 0
  return { zoom, offset: { x: offset.x + dx, y: offset.y + dy } }
}

