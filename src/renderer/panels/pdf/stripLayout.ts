// PDF Thumbnails: the pure layout rules for the thumbnails strip and the page
// window — widths, the narrow-panel rule, card sizes from a page's aspect
// ratio, keyboard steps and the remembered last choice. Values come from the
// Frontend Build Spec §B.4.

/** REQ-005 AC3: the strip's default, minimum and keyboard step, in px. */
export const STRIP_DEFAULT_WIDTH = 168
export const STRIP_MIN_WIDTH = 96
export const STRIP_KEY_STEP = 16
/** REQ-005 AC3: the page area keeps at least this much width beside the strip. */
export const PAGE_AREA_MIN_WIDTH = 320
/** The page area's own padding (16 px each side, `[data-pdf-viewer]` p-4). */
export const PAGE_AREA_PADDING = 32
/** The divider's visible line. Its hit area overlaps its neighbours, so it takes no more room. */
export const DIVIDER_WIDTH = 1
/** Strip padding (10) plus item padding (6), on each side, at the default width and wider. */
export const STRIP_CARD_INSET = 32

/** The docked strip's spacing at one width: gaps, paddings and the number chip. */
export interface StripSpacing {
  gap: number
  item: number
  side: number
  top: number
  bottom: number
  chip: { height: number; font: number; inset: number }
}

const lerp = (from: number, to: number, t: number) => from + (to - from) * t

/**
 * Matt, 2026-11-18: the spacing follows the thumbnails. From the minimum width (96) to the
 * default (168) every gap and padding grows in proportion; at the default and wider it stays at
 * the drawn values. The side padding stops at 8, so the always-shown 8 px scrollbar still fits
 * inside the right padding. A non-finite width is the default.
 */
export function stripSpacing(stripWidth: number): StripSpacing {
  const w = Number.isFinite(stripWidth) ? stripWidth : STRIP_DEFAULT_WIDTH
  const t = Math.min(1, Math.max(0, (w - STRIP_MIN_WIDTH) / (STRIP_DEFAULT_WIDTH - STRIP_MIN_WIDTH)))
  return {
    gap: Math.round(lerp(4, 10, t)),
    item: Math.round(lerp(3, 6, t)),
    side: Math.round(lerp(8, 10, t)),
    top: Math.round(lerp(8, 12, t)),
    bottom: Math.round(lerp(10, 16, t)),
    chip: { height: Math.round(lerp(14, 16, t)), font: Math.round(lerp(9.5, 10.5, t) * 2) / 2, inset: Math.round(lerp(3, 5, t)) },
  }
}
/** Build Spec B.4: an item's padding on both sides together. */
export const ITEM_PADDING = 12
/** REQ-002 AC3 (ruled OQ-1): a portrait card is this fraction of the landscape card's width. */
export const PORTRAIT_RATIO = 0.62

export type ThumbnailsState = 'hidden' | 'docked' | 'popped'
export type ThumbnailsLayout = 'vertical' | 'horizontal' | 'grid'
export interface LastChoice { shown: boolean; width: number }

/** REQ-005 AC3: the widest the strip may be in a panel body this wide. */
export function stripMaxWidth(bodyWidth: number): number {
  return Math.max(STRIP_MIN_WIDTH, Math.floor(bodyWidth - DIVIDER_WIDTH - PAGE_AREA_MIN_WIDTH - PAGE_AREA_PADDING))
}

/** REQ-005 AC3, REQ-006 AC4: the width to draw, given the wanted width and the body. A non-finite width draws at the default. */
export function clampStripWidth(width: number | undefined, bodyWidth: number): number {
  const wanted = typeof width === 'number' && Number.isFinite(width) ? width : STRIP_DEFAULT_WIDTH
  return Math.round(Math.min(stripMaxWidth(bodyWidth), Math.max(STRIP_MIN_WIDTH, wanted)))
}

/** REQ-006 AC1: the strip steps aside when the body can't hold its minimum plus the minimum page area. */
export function isStripNarrow(bodyWidth: number): boolean {
  return bodyWidth < STRIP_MIN_WIDTH + DIVIDER_WIDTH + PAGE_AREA_MIN_WIDTH + PAGE_AREA_PADDING
}

/** REQ-002 AC3: a landscape card's width in a strip this wide, inside its spacing (stripSpacing). */
export function stripCardWidth(stripWidth: number): number {
  const { side, item } = stripSpacing(stripWidth)
  return Math.max(1, stripWidth - 2 * (side + item))
}

/**
 * REQ-002 AC3 (ruled OQ-1): a card keeps its page's aspect ratio. A landscape or square
 * page takes the full landscape width; a portrait page 0.62 of it, so it is taller.
 */
export function cardSize(pageWidth: number, pageHeight: number, landscapeWidth: number): { width: number; height: number } {
  const w = pageWidth > 0 && pageHeight > 0 ? pageWidth : 16
  const h = pageWidth > 0 && pageHeight > 0 ? pageHeight : 9
  const width = Math.max(1, Math.round(w >= h ? landscapeWidth : landscapeWidth * PORTRAIT_RATIO))
  return { width, height: Math.max(1, Math.round(width * h / w)) }
}

/** REQ-011 AC3: in the horizontal layout every card shares the row's height. */
export function cardSizeForHeight(pageWidth: number, pageHeight: number, height: number): { width: number; height: number } {
  const ratio = pageWidth > 0 && pageHeight > 0 ? pageWidth / pageHeight : 16 / 9
  const h = Math.max(1, Math.round(height))
  return { width: Math.max(1, Math.round(h * ratio)), height: h }
}

/** REQ-011 AC4: grid columns for a body this wide (inside its padding) at this card size. */
export function gridColumns(innerWidth: number, size: number, gap = 10): number {
  return Math.max(1, Math.floor((innerWidth + gap) / (size + ITEM_PADDING + gap)))
}

/** Build Spec B.4: the landscape card width each of `cols` equal columns gets. */
export function gridCardWidth(innerWidth: number, cols: number, gap = 10): number {
  return Math.max(1, Math.floor((innerWidth - gap * (cols - 1)) / cols) - ITEM_PADDING)
}

/**
 * REQ-003 AC3, REQ-011 AC6: where a key moves the selection, or null when the key is
 * not this list's. The edges stop; nothing wraps.
 */
export function stepSelection(page: number, key: string, count: number, layout: ThumbnailsLayout = 'vertical', columns = 1): number | null {
  if (count < 1) return null
  if (key === 'Home') return 1
  if (key === 'End') return count
  const cols = layout === 'grid' ? Math.max(1, columns) : 1
  let delta = 0
  if (layout === 'vertical') delta = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
  else if (layout === 'horizontal') delta = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0
  else delta = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : key === 'ArrowUp' ? -cols : key === 'ArrowDown' ? cols : 0
  if (!delta) return null
  const next = page + delta
  return next >= 1 && next <= count ? next : page
}

/** REQ-007 AC6: a saved strip state that isn't one of the three values reads as absent. */
export function readThumbnailsState(value: unknown): ThumbnailsState | undefined {
  return value === 'hidden' || value === 'docked' || value === 'popped' ? value : undefined
}

/** REQ-007 AC6: a saved width that isn't a finite number reads as absent. */
export function readThumbnailsWidth(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** REQ-008 AC2: the last choice a panel's state gives. Docked and popped are both "shown". */
export function lastChoiceFrom(state: ThumbnailsState, width: number): LastChoice {
  return { shown: state !== 'hidden', width }
}

/** REQ-008 AC3, AC4, AC7: what a new PDF takes from the last choice. Never popped. */
export function applyLastChoice(last: LastChoice | undefined): { pdfThumbnails: 'hidden' | 'docked'; pdfThumbnailsWidth: number } {
  const width = last && Number.isFinite(last.width) ? last.width : STRIP_DEFAULT_WIDTH
  return { pdfThumbnails: last && !last.shown ? 'hidden' : 'docked', pdfThumbnailsWidth: width }
}

// ---------------------------------------------------------------------------
// Page window (Phase B): REQ-011, REQ-012, REQ-014
// ---------------------------------------------------------------------------

/** REQ-012 AC1, AC3: the grid size slider and the ⌘+ / ⌘− step, in px of card width. */
export const GRID_SIZE_MIN = 100
export const GRID_SIZE_MAX = 420
export const GRID_SIZE_STEP = 10
export const GRID_SIZE_KEY_STEP = 40
export const GRID_SIZE_DEFAULT = 200
/** Build Spec B.4: the page window body's padding (each side). The page number sits on the card, so it takes no room. */
export const WINDOW_PADDING = 14

export interface PagesWindowBounds { x: number; y: number; width: number; height: number }
export interface PagesWindowState {
  layout: ThumbnailsLayout
  size: number
  /** REQ-012 AC6: Fit all pages. Absent means off. */
  auto?: boolean
  bounds?: PagesWindowBounds
  displayId?: number
}

export const DEFAULT_PAGES_WINDOW: PagesWindowState = { layout: 'grid', size: GRID_SIZE_DEFAULT }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** REQ-012 AC1: a size snapped to the slider's step, within its limits. */
export function clampGridSize(size: number): number {
  if (!finite(size)) return GRID_SIZE_DEFAULT
  return Math.min(GRID_SIZE_MAX, Math.max(GRID_SIZE_MIN, Math.round(size / GRID_SIZE_STEP) * GRID_SIZE_STEP))
}

/** REQ-012 AC3: ⌘+ / ⌘− change the size by 40 in grid; in the other layouts they do nothing. */
export function stepGridSize(state: Pick<PagesWindowState, 'layout' | 'size'>, step: 1 | -1): number {
  if (state.layout !== 'grid') return state.size
  return clampGridSize(state.size + step * GRID_SIZE_KEY_STEP)
}

/** REQ-014 AC7: a saved page window state, normalized field by field. */
export function readPagesWindow(value: unknown): PagesWindowState {
  const o = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const layout = o.layout === 'vertical' || o.layout === 'horizontal' || o.layout === 'grid' ? o.layout : DEFAULT_PAGES_WINDOW.layout
  const size = finite(o.size) ? clampGridSize(o.size) : DEFAULT_PAGES_WINDOW.size
  const b = o.bounds && typeof o.bounds === 'object' ? o.bounds as Record<string, unknown> : null
  const bounds = b && finite(b.x) && finite(b.y) && finite(b.width) && finite(b.height) && b.width > 0 && b.height > 0
    ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined
  return { layout, size, ...(o.auto === true ? { auto: true } : {}), ...(bounds ? { bounds } : {}), ...(finite(o.displayId) ? { displayId: o.displayId } : {}) }
}

/**
 * REQ-012 AC7: the tallest card's height per unit of landscape card width, over these pages
 * (a portrait card is PORTRAIT_RATIO of the landscape width, its height by the page's shape).
 */
export function tallestCardRatio(pages: ReadonlyArray<{ w: number; h: number }>): number {
  let ratio = 0
  for (const { w, h } of pages) {
    if (!(w > 0) || !(h > 0)) continue
    ratio = Math.max(ratio, (w >= h ? 1 : PORTRAIT_RATIO) * h / w)
  }
  return ratio > 0 ? ratio : 9 / 16
}

/**
 * REQ-012 AC7: Fit all pages. The largest grid size (whole px, within the slider's limits) at
 * which `count` cards, each at most `ratio` × the size tall, show in the window body with no
 * scrolling; the slider's minimum when even that doesn't fit (the grid then scrolls).
 * Larger sizes give fewer columns and taller cards, so "fits" only ever turns false as the size
 * grows: a binary search finds the edge.
 */
export function fitAllGridSize(bodyWidth: number, bodyHeight: number, count: number, ratio: number, gap = 10): number {
  const innerW = Math.max(1, bodyWidth - 2 * WINDOW_PADDING)
  const innerH = Math.max(1, bodyHeight - 2 * WINDOW_PADDING)
  const n = Math.max(1, Math.floor(count))
  const fits = (size: number) => {
    const { value, columns } = windowCardBox('grid', bodyWidth, bodyHeight, size)
    const rows = Math.ceil(n / columns)
    return rows * (Math.ceil(value * ratio) + ITEM_PADDING) + (rows - 1) * gap <= innerH && value <= innerW
  }
  if (!fits(GRID_SIZE_MIN)) return GRID_SIZE_MIN
  let lo = GRID_SIZE_MIN
  let hi = GRID_SIZE_MAX
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (fits(mid)) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * Build Spec B.4: how the page window sizes its cards, from its body's size.
 * Vertical: the body's inner width less the item padding. Horizontal: the row height (inner
 * height less the item padding). Grid: the card is the slider's size (no wider than one column
 * filling the window), in as many columns as fit; the columns are centred (PdfThumbnails).
 * Matt, 2026-11-18: cards that shared the width only changed when a column dropped, so most
 * slider steps did nothing.
 */
export function windowCardBox(layout: ThumbnailsLayout, bodyWidth: number, bodyHeight: number, size: number): { kind: 'width' | 'height'; value: number; columns: number } {
  const innerW = Math.max(1, bodyWidth - 2 * WINDOW_PADDING)
  const innerH = Math.max(1, bodyHeight - 2 * WINDOW_PADDING)
  if (layout === 'horizontal') return { kind: 'height', value: Math.max(1, innerH - ITEM_PADDING), columns: 1 }
  if (layout === 'vertical') return { kind: 'width', value: Math.max(1, innerW - ITEM_PADDING), columns: 1 }
  const columns = gridColumns(innerW, size)
  return { kind: 'width', value: Math.min(size, gridCardWidth(innerW, 1)), columns }
}
