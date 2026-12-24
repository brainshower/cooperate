// PPTX Presentations REQ-005: a deck's structure for the agent, in inches.
// Runs in the deck worker; reads a loaded pptx-ts Presentation.
import type { Presentation } from 'pptx-ts/read'

export type Inches = number

export interface OutlineShape {
  id: number
  name: string
  kind: 'text' | 'picture' | 'table' | 'chart' | 'group' | 'connector' | 'other'
  placeholder: { type: string; idx: string } | null
  text: string | null
  x: Inches; y: Inches; w: Inches; h: Inches
  children?: OutlineShape[]
}

export interface OutlineLayout {
  name: string
  master: number
  index: number
  placeholders: Array<{ type: string; idx: string; x: Inches; y: Inches; w: Inches; h: Inches }>
}

export interface OutlineSlide {
  slide: number
  layout: string
  hidden: boolean
  notes: string | null
  shapes: OutlineShape[]
}

export interface DeckOutline {
  deck: string
  slideSize: { width: Inches; height: Inches }
  theme: { colors: Record<string, string>; fonts: { major: string; minor: string } }
  layouts: OutlineLayout[]
  slides: OutlineSlide[]
  slideCount: number
  nextCursor?: string
  pdf?: { path: string; pages: Array<{ page: number; slide: number }> }
}

export const OUTLINE_PAGE_SIZE = 20
const EMU_PER_INCH = 914400

export function inches(emu: number | null | undefined): Inches {
  return typeof emu === 'number' && Number.isFinite(emu) ? Math.round((emu / EMU_PER_INCH) * 100) / 100 : 0
}

// pptx-ts proxies are typed per class; the outline reads a common subset.
type AnyShape = {
  id: number
  name: string
  shapeType: string
  placeholder: { type: string; idx: string } | null
  hasTextFrame?: boolean
  text?: string | null
  left: number | null; top: number | null; width: number | null; height: number | null
  resolvedFrame?: { left: number; top: number; width: number; height: number } | null
  shapes?: AnyShape[]
  table?: { rows: Array<{ cells: Array<{ text?: string | null }> }> } | null
  chart?: unknown
  chartEx?: unknown
}

function shapeKind(shape: AnyShape): OutlineShape['kind'] {
  switch (shape.shapeType) {
    case 'autoShape': return shape.hasTextFrame ? 'text' : 'other'
    case 'picture': return 'picture'
    case 'connector': return 'connector'
    case 'group': return 'group'
    case 'graphicFrame': return safe(() => shape.table) ? 'table' : (safe(() => shape.chart) || safe(() => shape.chartEx)) ? 'chart' : 'other'
    default: return 'other'
  }
}

function safe<T>(read: () => T): T | null {
  try { return read() ?? null } catch { return null }
}

function shapeText(shape: AnyShape, kind: OutlineShape['kind']): string | null {
  if (kind === 'table') {
    const table = safe(() => shape.table)
    if (!table) return null
    return table.rows.map(row => row.cells.map(cell => cell.text ?? '').join('\t')).join('\n')
  }
  if (!shape.hasTextFrame) return null
  const text = safe(() => shape.text)
  return typeof text === 'string' ? text : null
}

function outlineShape(shape: AnyShape): OutlineShape {
  const kind = shapeKind(shape)
  const frame = safe(() => shape.resolvedFrame)
  const out: OutlineShape = {
    id: shape.id,
    name: shape.name,
    kind,
    placeholder: shape.placeholder ? { type: shape.placeholder.type, idx: shape.placeholder.idx } : null,
    text: shapeText(shape, kind),
    x: inches(frame?.left ?? shape.left),
    y: inches(frame?.top ?? shape.top),
    w: inches(frame?.width ?? shape.width),
    h: inches(frame?.height ?? shape.height),
  }
  if (kind === 'group') out.children = (shape.shapes ?? []).map(outlineShape)
  return out
}

function layoutsOf(deck: Presentation): OutlineLayout[] {
  const out: OutlineLayout[] = []
  deck.masters().forEach((master, masterIndex) => {
    master.layouts.forEach((layout, layoutIndex) => {
      const placeholders = (layout.placeholders ?? []).map(ph => {
        const p = ph as unknown as { type: string | null; idx: string | null; left: number | null; top: number | null; width: number | null; height: number | null }
        return { type: p.type ?? 'body', idx: p.idx ?? '0', x: inches(p.left), y: inches(p.top), w: inches(p.width), h: inches(p.height) }
      })
      out.push({ name: layout.name ?? '', master: masterIndex, index: layoutIndex, placeholders })
    })
  })
  return out
}

function themeOf(deck: Presentation): DeckOutline['theme'] {
  const theme = safe(() => deck.masters()[0]?.theme)
  const scheme = (safe(() => theme?.colorScheme) ?? {}) as Record<string, string | null>
  const colors: Record<string, string> = {}
  for (const [key, value] of Object.entries(scheme)) if (typeof value === 'string') colors[key] = value
  const fonts = safe(() => theme?.fontScheme) as { major?: { latin?: string | null }; minor?: { latin?: string | null } } | null
  return { colors, fonts: { major: fonts?.major?.latin ?? '', minor: fonts?.minor?.latin ?? '' } }
}

/** Decode a cursor: the 0-based index of the first slide on the page. */
function cursorStart(cursor: string | undefined): number {
  if (!cursor) return 0
  const n = Number.parseInt(cursor, 10)
  return Number.isInteger(n) && n > 0 ? n : 0
}

export function buildOutline(deck: Presentation, deckPath: string, cursor?: string): DeckOutline {
  const size = deck.slideSize
  const slides = deck.slides
  const start = cursorStart(cursor)
  const end = Math.min(slides.length, start + OUTLINE_PAGE_SIZE)
  const page: OutlineSlide[] = []
  for (let i = start; i < end; i++) {
    const slide = slides[i]!
    page.push({
      slide: i + 1,
      layout: safe(() => slide.layout?.name) ?? '',
      hidden: slide.hidden,
      notes: safe(() => slide.notesText),
      shapes: (slide.shapes as unknown as AnyShape[]).map(outlineShape),
    })
  }
  return {
    deck: deckPath,
    slideSize: { width: inches(size?.widthEmu), height: inches(size?.heightEmu) },
    theme: themeOf(deck),
    layouts: layoutsOf(deck),
    slides: page,
    slideCount: slides.length,
    ...(end < slides.length ? { nextCursor: String(end) } : {}),
  }
}
