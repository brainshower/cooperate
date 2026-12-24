// A browser page shown as a picture on a joined screen (Always-On Server
// REQ-024; Build Spec C-17 "Watching, other size"): the picture is scaled to fit
// the screen's panel and centred, and a point in the panel is a point on the
// page. Used by the screen's picture and tested with the server's pacing.

/** Where the picture is drawn in the screen's panel, and the page's size. */
export interface PictureFit {
  /** The panel's picture area on the screen (CSS px). */
  box: { width: number; height: number }
  /** The page's size (the panel of the screen in control). */
  page: { width: number; height: number }
}

/** The picture scaled to fit the screen's panel and centred: its scale and where it starts. */
export function fitPicture(fit: PictureFit): { scale: number; left: number; top: number; width: number; height: number } {
  const page = { width: Math.max(1, fit.page.width), height: Math.max(1, fit.page.height) }
  const scale = Math.min(fit.box.width / page.width, fit.box.height / page.height)
  const width = page.width * scale
  const height = page.height * scale
  return { scale, left: (fit.box.width - width) / 2, top: (fit.box.height - height) / 2, width, height }
}

/** A point in the screen's panel, as a point on the page; null outside the picture. */
export function toPagePoint(point: { x: number; y: number }, fit: PictureFit): { x: number; y: number } | null {
  const placed = fitPicture(fit)
  if (placed.scale <= 0) return null
  const x = (point.x - placed.left) / placed.scale
  const y = (point.y - placed.top) / placed.scale
  if (x < 0 || y < 0 || x > fit.page.width || y > fit.page.height) return null
  return { x: Math.round(x), y: Math.round(y) }
}
