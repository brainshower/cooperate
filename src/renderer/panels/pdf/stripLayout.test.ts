// PDF Thumbnails Test Plan §4.1 / §4.2 — the pure layout rules (Spec §6.1.2, §6.1.3, §6.1.5, §6.1.6, §6.1.8).
import { describe, expect, it } from 'vitest'
import {
  applyLastChoice, cardSize, cardSizeForHeight, clampStripWidth, gridCardWidth, gridColumns, isStripNarrow,
  lastChoiceFrom, readThumbnailsState, readThumbnailsWidth, stepSelection, stripCardWidth, stripMaxWidth, stripSpacing,
  STRIP_DEFAULT_WIDTH, STRIP_MIN_WIDTH, stepGridSize, clampGridSize, GRID_SIZE_DEFAULT, GRID_SIZE_MAX, GRID_SIZE_MIN, GRID_SIZE_STEP, windowCardBox, readPagesWindow, fitAllGridSize, tallestCardRatio,
} from './stripLayout'

describe('stripLayout — card sizes (REQ-002)', () => {
  it('T-U-001 landscape and square fill the inner width; portrait is 0.62 of it and taller', () => {
    const inner = stripCardWidth(168)
    expect(inner).toBe(136)
    expect(cardSize(1280, 720, inner)).toStrictEqual({ width: 136, height: 77 })
    expect(cardSize(500, 500, inner)).toStrictEqual({ width: 136, height: 136 })
    const portrait = cardSize(612, 792, inner)
    expect(portrait).toStrictEqual({ width: 84, height: 109 })
    expect(portrait.height).toBeGreaterThan(cardSize(1280, 720, inner).height)
    // Page-window layouts use the same rule at their own landscape width, and the row height in horizontal.
    expect(cardSize(612, 792, 223).width).toBe(138)
    expect(cardSizeForHeight(612, 792, 196)).toStrictEqual({ width: 151, height: 196 })
    // Odd sizes: a zero or missing page size falls back to 16:9; nothing is ever 0 px.
    expect(cardSize(0, 0, inner)).toStrictEqual({ width: 136, height: 77 })
    expect(cardSize(1, 10000, 1).width).toBeGreaterThanOrEqual(1)
  })
})

describe('stripLayout — width (REQ-005, REQ-007)', () => {
  it('T-U-002 clamps to 96 and to a page area of at least 320; a non-finite width is the default', () => {
    expect(clampStripWidth(50, 1000)).toBe(STRIP_MIN_WIDTH)
    expect(stripMaxWidth(1000)).toBe(1000 - 1 - 320 - 32)
    expect(clampStripWidth(5000, 1000)).toBe(647)
    expect(clampStripWidth(240, 1000)).toBe(240)
    expect(clampStripWidth(Number.NaN, 1000)).toBe(STRIP_DEFAULT_WIDTH)
    expect(clampStripWidth(Number.POSITIVE_INFINITY, 1000)).toBe(STRIP_DEFAULT_WIDTH)
    expect(clampStripWidth(undefined, 1000)).toBe(STRIP_DEFAULT_WIDTH)
  })
})

describe('stripLayout — narrow panels (REQ-006)', () => {
  it('T-U-003 steps aside just below the limit, not at it; an over-wide saved width shows the maximum and stays saved', () => {
    const limit = 96 + 1 + 320 + 32
    expect(isStripNarrow(limit - 1)).toBe(true)
    expect(isStripNarrow(limit)).toBe(false)
    expect(isStripNarrow(400)).toBe(true)
    const saved = 400
    expect(clampStripWidth(saved, 560)).toBe(stripMaxWidth(560))
    expect(saved).toBe(400)
    expect(clampStripWidth(140, 560)).toBe(140)
  })
})

describe('stripLayout — keyboard (REQ-003)', () => {
  it('T-U-004 steps next, previous, first and last; the edges stop and never wrap', () => {
    expect(stepSelection(3, 'ArrowDown', 10)).toBe(4)
    expect(stepSelection(3, 'ArrowUp', 10)).toBe(2)
    expect(stepSelection(3, 'Home', 10)).toBe(1)
    expect(stepSelection(3, 'End', 10)).toBe(10)
    expect(stepSelection(1, 'ArrowUp', 10)).toBe(1)
    expect(stepSelection(10, 'ArrowDown', 10)).toBe(10)
    // Not the vertical list's keys.
    expect(stepSelection(3, 'ArrowLeft', 10)).toBeNull()
    expect(stepSelection(3, 'a', 10)).toBeNull()
    expect(stepSelection(1, 'ArrowDown', 0)).toBeNull()
  })
})

describe('stripLayout — last choice (REQ-008)', () => {
  it('T-U-010 docked and popped are shown, hidden is not; applying never gives popped; none saved is shown at the default', () => {
    expect(lastChoiceFrom('docked', 200)).toStrictEqual({ shown: true, width: 200 })
    expect(lastChoiceFrom('popped', 200)).toStrictEqual({ shown: true, width: 200 })
    expect(lastChoiceFrom('hidden', 120)).toStrictEqual({ shown: false, width: 120 })
    expect(applyLastChoice({ shown: true, width: 240 })).toStrictEqual({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 240 })
    expect(applyLastChoice({ shown: false, width: 240 })).toStrictEqual({ pdfThumbnails: 'hidden', pdfThumbnailsWidth: 240 })
    expect(applyLastChoice(lastChoiceFrom('popped', 300)).pdfThumbnails).toBe('docked')
    expect(applyLastChoice(undefined)).toStrictEqual({ pdfThumbnails: 'docked', pdfThumbnailsWidth: STRIP_DEFAULT_WIDTH })
    // Saved values that aren't valid read as absent (REQ-007 AC6).
    expect(readThumbnailsState('open')).toBeUndefined()
    expect(readThumbnailsState('popped')).toBe('popped')
    expect(readThumbnailsWidth('168')).toBeUndefined()
    expect(readThumbnailsWidth(Number.NaN)).toBeUndefined()
    expect(readThumbnailsWidth(200)).toBe(200)
  })
})

describe('stripLayout — grid (REQ-011)', () => {
  it('T-U-017 grid columns count the item padding: 4 / 7 / 2 at sizes 200 / 110 / 400 in a 1000 px window', () => {
    const inner = 1000 - 28
    expect(gridColumns(inner, 200)).toBe(4)
    expect(gridColumns(inner, 110)).toBe(7)
    expect(gridColumns(inner, 400)).toBe(2)
    expect(gridCardWidth(inner, 4)).toBe(223)
    expect(gridColumns(50, 400)).toBe(1)
    expect(cardSizeForHeight(1600, 900, 300 - 28 - 12)).toStrictEqual({ width: 462, height: 260 })
  })
})

describe('stripLayout — page window keyboard (REQ-011)', () => {
  it('T-U-018 grid arrows move by one column or one row, edges stop, the last row may be partial; horizontal uses ← / →', () => {
    // 10 pages in 4 columns: rows 1–4, 5–8, 9–10.
    expect(stepSelection(2, 'ArrowRight', 10, 'grid', 4)).toBe(3)
    expect(stepSelection(2, 'ArrowLeft', 10, 'grid', 4)).toBe(1)
    expect(stepSelection(2, 'ArrowDown', 10, 'grid', 4)).toBe(6)
    expect(stepSelection(6, 'ArrowUp', 10, 'grid', 4)).toBe(2)
    expect(stepSelection(2, 'ArrowUp', 10, 'grid', 4)).toBe(2)
    expect(stepSelection(7, 'ArrowDown', 10, 'grid', 4)).toBe(7)
    expect(stepSelection(6, 'ArrowDown', 10, 'grid', 4)).toBe(10)
    expect(stepSelection(10, 'ArrowRight', 10, 'grid', 4)).toBe(10)
    expect(stepSelection(1, 'ArrowLeft', 10, 'grid', 4)).toBe(1)
    expect(stepSelection(5, 'End', 10, 'grid', 4)).toBe(10)
    expect(stepSelection(5, 'Home', 10, 'grid', 4)).toBe(1)
    expect(stepSelection(3, 'ArrowRight', 10, 'horizontal')).toBe(4)
    expect(stepSelection(3, 'ArrowLeft', 10, 'horizontal')).toBe(2)
    expect(stepSelection(3, 'ArrowDown', 10, 'horizontal')).toBeNull()
    expect(stepSelection(3, 'ArrowRight', 10, 'vertical')).toBeNull()
  })
})

describe('stripLayout — grid size (REQ-012)', () => {
  it('T-U-026 every slider step changes the grid card: it is the slider\'s size while it fits, capped at one column filling the window', () => {
    let previous = 0
    for (let size = GRID_SIZE_MIN; size <= GRID_SIZE_MAX; size += GRID_SIZE_STEP) {
      const box = windowCardBox('grid', 1000, 600, size)
      expect(box.value, `size ${size}`).toBe(size)
      expect(box.value, `size ${size}`).toBeGreaterThan(previous)
      expect(box.columns * (box.value + 12) + (box.columns - 1) * 10, `size ${size} fits`).toBeLessThanOrEqual(1000 - 28)
      previous = box.value
    }
    // The 420 px window (its minimum) at the largest size: one column, as wide as the window allows.
    expect(windowCardBox('grid', 420, 600, GRID_SIZE_MAX)).toStrictEqual({ kind: 'width', value: 420 - 28 - 12, columns: 1 })
    expect(windowCardBox('grid', 420, 600, 300)).toStrictEqual({ kind: 'width', value: 300, columns: 1 })
  })

  it('T-U-019 ⌘+ / ⌘− step the size by 40 within 100–420 in grid, and do nothing in the other layouts', () => {
    expect(stepGridSize({ layout: 'grid', size: 200 }, 1)).toBe(240)
    expect(stepGridSize({ layout: 'grid', size: 200 }, -1)).toBe(160)
    expect(stepGridSize({ layout: 'grid', size: 400 }, 1)).toBe(420)
    expect(stepGridSize({ layout: 'grid', size: 120 }, -1)).toBe(100)
    expect(stepGridSize({ layout: 'vertical', size: 200 }, 1)).toBe(200)
    expect(stepGridSize({ layout: 'horizontal', size: 200 }, -1)).toBe(200)
    expect(clampGridSize(203)).toBe(200)
    expect(clampGridSize(9999)).toBe(420)
    expect(clampGridSize(Number.NaN)).toBe(GRID_SIZE_DEFAULT)
    // Columns at the new size: one fewer after ⌘+ in a 1000 px window.
    expect(windowCardBox('grid', 1000, 600, 240).columns).toBe(3)
    expect(windowCardBox('grid', 1000, 600, 200)).toStrictEqual({ kind: 'width', value: 200, columns: 4 })
    expect(windowCardBox('vertical', 380, 600, 200)).toStrictEqual({ kind: 'width', value: 340, columns: 1 })
    expect(windowCardBox('horizontal', 900, 300, 200)).toStrictEqual({ kind: 'height', value: 260, columns: 1 })
  })
})

describe('stripLayout — fit all pages (REQ-012 AC6–AC7)', () => {
  /** Whether `count` cards at most `ratio` × wide tall show in a body this size at `size`, with no scrolling. */
  const fitsAt = (w: number, h: number, count: number, ratio: number, size: number) => {
    const { value, columns } = windowCardBox('grid', w, h, size)
    const rows = Math.ceil(count / columns)
    return rows * (Math.ceil(value * ratio) + 12) + (rows - 1) * 10 <= h - 28
  }

  it('T-U-027 the fitted size is the largest that shows every page with no scrolling, within 100–420', () => {
    const wide = 9 / 16
    for (const [w, h, count] of [[1000, 700, 18], [760, 600, 18], [520, 900, 7], [1400, 500, 40], [430, 260, 3]] as const) {
      const size = fitAllGridSize(w, h, count, wide)
      expect(fitsAt(w, h, count, wide, size), `${w}×${h}, ${count} pages at ${size}`).toBe(true)
      if (size < GRID_SIZE_MAX) expect(fitsAt(w, h, count, wide, size + 1), `${w}×${h}, ${count} pages at ${size + 1}`).toBe(false)
    }
    // A bigger window gives bigger cards.
    expect(fitAllGridSize(1200, 800, 18, wide)).toBeGreaterThan(fitAllGridSize(800, 600, 18, wide))
    // One page in a big window: the slider's maximum.
    expect(fitAllGridSize(1600, 1200, 1, wide)).toBe(GRID_SIZE_MAX)
    // 120 pages can't fit: the slider's minimum, and the grid scrolls.
    expect(fitAllGridSize(760, 600, 120, wide)).toBe(GRID_SIZE_MIN)
    // Portrait pages fit by their taller cards.
    const portrait = tallestCardRatio([{ w: 612, h: 792 }])
    expect(portrait).toBeCloseTo(0.62 * 792 / 612, 5)
    const size = fitAllGridSize(1000, 700, 12, portrait)
    expect(fitsAt(1000, 700, 12, portrait, size)).toBe(true)
    expect(fitsAt(1000, 700, 12, portrait, size + 1)).toBe(false)
    // Mixed shapes: the tallest card decides; no sizes known yet: 16:9.
    expect(tallestCardRatio([{ w: 1280, h: 720 }, { w: 612, h: 792 }])).toBeCloseTo(portrait, 5)
    expect(tallestCardRatio([])).toBeCloseTo(wide, 5)
  })
})

describe('stripLayout — page window state (REQ-014)', () => {
  it('T-U-020 a saved page window state is normalized field by field; bad bounds are dropped, not the rest', () => {
    expect(readPagesWindow(undefined)).toStrictEqual({ layout: 'grid', size: 200 })
    expect(readPagesWindow({ layout: 'vertical', size: 330, bounds: { x: 10, y: 20, width: 700, height: 500 }, displayId: 3 }))
      .toStrictEqual({ layout: 'vertical', size: 330, bounds: { x: 10, y: 20, width: 700, height: 500 }, displayId: 3 })
    expect(readPagesWindow({ layout: 'diagonal', size: 'big', bounds: { x: 1, y: 2, width: 0, height: 5 }, displayId: 'one' })).toStrictEqual({ layout: 'grid', size: 200 })
    expect(readPagesWindow({ layout: 'horizontal', size: 5000 })).toStrictEqual({ layout: 'horizontal', size: 420 })
    expect(readPagesWindow({ size: 150, bounds: { x: 1, y: 2, width: 300 } })).toStrictEqual({ layout: 'grid', size: 150 })
  })

  it('T-U-028 Fit all pages is kept when saved on, and anything but true reads as off', () => {
    expect(readPagesWindow({ layout: 'grid', size: 200, auto: true })).toStrictEqual({ layout: 'grid', size: 200, auto: true })
    for (const auto of [false, 'yes', 1, null]) expect(readPagesWindow({ layout: 'grid', size: 200, auto })).toStrictEqual({ layout: 'grid', size: 200 })
  })
})

describe('stripSpacing (Matt, 2026-11-18)', () => {
  it('T-U-024 the docked strip\'s gaps and paddings grow with its width from 96 to 168, then stay; the card fits inside them', () => {
    expect(stripSpacing(96)).toStrictEqual({ gap: 4, item: 3, side: 8, top: 8, bottom: 10, chip: { height: 14, font: 9.5, inset: 3 } })
    expect(stripSpacing(132)).toStrictEqual({ gap: 7, item: 5, side: 9, top: 10, bottom: 13, chip: { height: 15, font: 10, inset: 4 } })
    expect(stripSpacing(168)).toStrictEqual({ gap: 10, item: 6, side: 10, top: 12, bottom: 16, chip: { height: 16, font: 10.5, inset: 5 } })
    // Wider than the default: today's spacing, not more.
    expect(stripSpacing(400)).toStrictEqual(stripSpacing(168))
    // Exception cases: below the minimum is the minimum; a non-finite width is the default.
    expect(stripSpacing(40)).toStrictEqual(stripSpacing(96))
    expect(stripSpacing(Number.NaN)).toStrictEqual(stripSpacing(168))
    expect(stripSpacing(Number.POSITIVE_INFINITY)).toStrictEqual(stripSpacing(168))
    expect([stripCardWidth(96), stripCardWidth(132), stripCardWidth(168), stripCardWidth(400)]).toStrictEqual([74, 104, 136, 368])
  })
})

