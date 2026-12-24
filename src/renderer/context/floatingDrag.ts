// =============================================================================
// floatingDrag — geometry for dragging the floating readout (Build Spec C-1,
// amended 2026-09-22: the shell's anchored position is where it opens, not
// where it must stay).
//
// Pure so the clamping is testable without a layout engine: the host supplies
// the measured shell size and the viewport, this decides where the shell may
// sit. The readout never leaves the viewport and never rides up under the
// window's title strip (macOS drag region / custom title strip).
// =============================================================================

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }

/** Clamp a proposed top-left so the shell stays fully on screen and below the
 *  title strip. A shell taller or wider than the viewport pins to the minimum
 *  edge rather than jumping off the other side. */
export function clampFloatingPosition(point: Point, size: Size, viewport: Size, minTop: number): Point {
  const maxX = Math.max(0, viewport.width - size.width)
  const maxY = Math.max(minTop, viewport.height - size.height)
  return {
    x: Math.min(Math.max(point.x, 0), maxX),
    y: Math.min(Math.max(point.y, minTop), maxY),
  }
}
