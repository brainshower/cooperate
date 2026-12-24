// Sizing for the sidebar's column of regions: the chat list first, then each
// open section's body. Sizes are measured once, before any change, and the new
// sizes are applied together; resizing one region at a time made the layout
// reflow mid-drag and collapse the others.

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
