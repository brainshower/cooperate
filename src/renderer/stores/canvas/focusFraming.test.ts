// Phase 13 REQ-013 — the framing rule, as a table.
// Test Plan: canvas-keyboard-navigation §4.4.1
import { describe, expect, it } from 'vitest'
import { ZOOM_MAX, ZOOM_MIN } from '../../../shared/types'
import { FOCUS_ZOOM_MARGIN, boundsOf, focusFraming } from './focusFraming'

const rect = (x: number, y: number, w: number, h: number) => ({ origin: { x, y }, size: { width: w, height: h } })

describe(focusFraming, () => {
  it('T-U-039 width-limited and height-limited targets get a 5% margin on the limiting side and are centred', () => {
    expect(FOCUS_ZOOM_MARGIN).toBe(0.05)
    const area = { width: 1200, height: 760 }
    const cases = [
      // wide window: width limits → 5% left and right
      { target: rect(100, 100, 1000, 200), limiting: 'width' as const },
      // tall window: height limits → 5% top and bottom
      { target: rect(100, 100, 200, 1000), limiting: 'height' as const },
      // offset origin, square-ish
      { target: rect(-400, 300, 500, 400), limiting: 'height' as const },
    ]
    for (const { target, limiting } of cases) {
      const { zoom, offset } = focusFraming(target, area)
      const expectedZoom = Math.min(area.width * 0.9 / target.size.width, area.height * 0.9 / target.size.height)
      expect(zoom).toBeCloseTo(expectedZoom, 6)
      // The rect's view-space box.
      const left = target.origin.x * zoom + offset.x
      const top = target.origin.y * zoom + offset.y
      const right = left + target.size.width * zoom
      const bottom = top + target.size.height * zoom
      if (limiting === 'width') {
        expect(left).toBeCloseTo(area.width * 0.05, 6)
        expect(area.width - right).toBeCloseTo(area.width * 0.05, 6)
      } else {
        expect(top).toBeCloseTo(area.height * 0.05, 6)
        expect(area.height - bottom).toBeCloseTo(area.height * 0.05, 6)
      }
      // Centred on both axes.
      expect((left + right) / 2).toBeCloseTo(area.width / 2, 6)
      expect((top + bottom) / 2).toBeCloseTo(area.height / 2, 6)
    }
    // The margin is a parameter, so it can be tuned.
    const tuned = focusFraming(rect(0, 0, 1000, 200), area, 0.1)
    expect(tuned.zoom).toBeCloseTo(area.width * 0.8 / 1000, 6)
  })

  it('T-U-040 a 400×300 window in a 2400×1300 area gives zoom 3.0: no 1.5 cap, clamped by ZOOM_MAX', () => {
    const { zoom } = focusFraming(rect(0, 0, 400, 300), { width: 2400, height: 1300 })
    expect(Math.min(2160 / 400, 1170 / 300)).toBeCloseTo(3.9, 6)
    expect(zoom).toBe(ZOOM_MAX)
    expect(zoom).toBe(3.0)
    expect(zoom).toBeGreaterThan(1.5)
  })

  it('T-U-041 a target larger than the area clamps to ZOOM_MIN', () => {
    const { zoom, offset } = focusFraming(rect(0, 0, 20000, 20000), { width: 1200, height: 760 })
    expect(zoom).toBe(ZOOM_MIN)
    // Still centred at the clamped zoom.
    expect(10000 * zoom + offset.x).toBeCloseTo(600, 6)
    expect(10000 * zoom + offset.y).toBeCloseTo(380, 6)
  })

  it('boundsOf unions rects and returns null for none', () => {
    expect(boundsOf([])).toBeNull()
    expect(boundsOf([rect(0, 0, 10, 10), rect(50, -20, 10, 10)])).toStrictEqual(rect(0, -20, 60, 30))
  })
})
