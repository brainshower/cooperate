/** Move the divider above region `divider` (1-based into `measured`) by
 *  `delta` px (positive is down). Only the two regions beside it change, and
 *  neither goes below its minimum. */
export function resizeAtDivider(measured: readonly number[], divider: number, delta: number, mins: readonly number[]): number[] {
  const sizes = [...measured]
  if (divider < 1 || divider >= sizes.length) return sizes
  const above = divider - 1
  const below = divider
  const lo = -(sizes[above] - mins[above])
  const hi = sizes[below] - mins[below]
  const d = Math.max(Math.min(lo, 0), Math.min(Math.max(hi, 0), delta))
  sizes[above] += d
  sizes[below] -= d
  return sizes
}

export function stackInsets(heights: readonly number[], available: number): { top: number; bottom: number }[] {
  let bottom = heights.reduce((sum, height) => sum + height, 0)
  // Leave at least one file row between pinned headers.
  if (bottom + 28 > available) return []
  let top = 0
  return heights.map(height => {
    bottom -= height
    const inset = { top, bottom }
    top += height
    return inset
  })
}
