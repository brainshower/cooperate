// PDF Thumbnails REQ-005 AC7: the viewer's Fit (Test Plan T-U-025).
import { describe, expect, it } from 'vitest'
import { fitScale, PAGE_AREA_INSET } from './pdfFit'

const slide = { width: 960, height: 540 }
const letter = { width: 612, height: 792 }

describe(fitScale, () => {
  it('T-U-025 fits the whole page inside the page area less its padding, by the tighter side; no room or no page keeps the scale', () => {
    // A wide area: the height decides.
    expect(fitScale(slide, { width: 1317, height: 753 }, 1)).toBeCloseTo((753 - PAGE_AREA_INSET) / 540)
    // A tall area: the width decides.
    expect(fitScale(slide, { width: 600, height: 900 }, 1)).toBeCloseTo((600 - PAGE_AREA_INSET) / 960)
    // A portrait page in a wide area.
    expect(fitScale(letter, { width: 1000, height: 600 }, 1)).toBeCloseTo((600 - PAGE_AREA_INSET) / 792)
    // The fitted page is never larger than the area inside its padding, also for fractional areas.
    for (const box of [{ width: 1000.4, height: 600.7 }, { width: 643.4, height: 374.45 }, { width: 1317, height: 753 }]) {
      const s = fitScale(slide, box, 1)
      expect(slide.width * s).toBeLessThanOrEqual(box.width - PAGE_AREA_INSET + 1e-9)
      expect(slide.height * s).toBeLessThanOrEqual(box.height - PAGE_AREA_INSET + 1e-9)
    }
    // Exception cases: no room inside the padding, or a page with no size, keeps the scale.
    expect(fitScale(slide, { width: 32, height: 500 }, 1.5)).toBe(1.5)
    expect(fitScale(slide, { width: 0, height: 0 }, 1.25)).toBe(1.25)
    expect(fitScale({ width: 0, height: 540 }, { width: 800, height: 600 }, 2)).toBe(2)
    expect(fitScale(slide, { width: Number.NaN, height: 600 }, 1)).toBe(1)
  })
})
