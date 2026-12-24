// The PDF viewer's Fit: the scale that shows the whole page inside the page area
// (its 16 px padding on each side taken off).

/** The page area's padding, both sides together (`[data-pdf-viewer]` p-4). */
export const PAGE_AREA_INSET = 32

/**
 * The scale at which a page `base` (at scale 1) fits inside a page area `box`.
 * A box with no room inside its padding, or a page with no size, keeps `fallback`.
 */
export function fitScale(base: { width: number; height: number }, box: { width: number; height: number }, fallback: number): number {
  const w = box.width - PAGE_AREA_INSET
  const h = box.height - PAGE_AREA_INSET
  if (!(w > 0) || !(h > 0) || !(base.width > 0) || !(base.height > 0)) return fallback
  return Math.min(w / base.width, h / base.height)
}
