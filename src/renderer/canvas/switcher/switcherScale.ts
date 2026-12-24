// =============================================================================
// switcherScale — the switcher's size follows the canvas area (Phase 13
// REQ-023, Build Spec B.3.1). Every length in the overlay is a scale-1 value
// multiplied by this factor; the factor is taken when the overlay opens and
// never changes while it is open.
// =============================================================================

import type { Size } from '../../../shared/types'

export const SWITCHER_REFERENCE_SIZE: Size = { width: 1200, height: 760 }
export const SWITCHER_SCALE_MIN = 0.85
export const SWITCHER_SCALE_MAX = 2.0

/** Scale-1 sizes (Build Spec C-2 – C-6). */
export const SWITCHER_ROW_HEIGHT = 32
export const SWITCHER_LIST_WIDTH = 380
export const SWITCHER_MAP_WIDTH = 300
export const SWITCHER_LIST_PADDING = 8

export function switcherScale(canvas: Size): number {
  if (canvas.width <= 0 || canvas.height <= 0) return 1
  const raw = Math.min(canvas.width / SWITCHER_REFERENCE_SIZE.width, canvas.height / SWITCHER_REFERENCE_SIZE.height)
  return Math.min(Math.max(raw, SWITCHER_SCALE_MIN), SWITCHER_SCALE_MAX)
}

/** Rows that fit in half the canvas height at `scale`, whole rows only
 *  (Build Spec C-3: rowsFit = floor((0.5·canvasH/s − 16) / 32)). */
export function switcherRowsFit(canvasHeight: number, scale: number): number {
  return Math.max(1, Math.floor((0.5 * canvasHeight / scale - 2 * SWITCHER_LIST_PADDING) / SWITCHER_ROW_HEIGHT))
}
