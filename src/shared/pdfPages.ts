// PDF Thumbnails (Phase B): what main and the renderer share about a PDF panel's
// page window — its frame name, its default and minimum size.

/** The child window's frame name is this prefix plus the panel id (INV-08). */
export const PDF_PAGES_FRAME_PREFIX = 'cate-pdf-pages:'
export const PDF_PAGES_DEFAULT_SIZE = { width: 760, height: 600 }
export const PDF_PAGES_MIN_SIZE = { width: 420, height: 240 }

export function pdfPagesFrameName(panelId: string): string {
  return PDF_PAGES_FRAME_PREFIX + panelId
}

/** The panel a page window's frame name belongs to, or null if it isn't one. */
export function panelIdFromFrameName(frameName: string): string | null {
  if (!frameName.startsWith(PDF_PAGES_FRAME_PREFIX)) return null
  const id = frameName.slice(PDF_PAGES_FRAME_PREFIX.length)
  return id.length > 0 ? id : null
}

export interface PdfPagesBoundsMessage { panelId: string; bounds: { x: number; y: number; width: number; height: number }; displayId: number }
export interface PdfPagesClosedMessage { panelId: string; quitting: boolean }
export interface PdfPagesZoomMessage { panelId: string; step: 1 | -1 }
