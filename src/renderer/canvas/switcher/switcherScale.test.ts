// Phase 13 REQ-023 — the scale formula, its clamps, and the scale-1 sizes.
// Test Plan: canvas-keyboard-navigation §4.7.2
import { describe, expect, it } from 'vitest'
import { SWITCHER_LIST_WIDTH, SWITCHER_MAP_WIDTH, SWITCHER_ROW_HEIGHT, switcherRowsFit, switcherScale } from './switcherScale'

describe(switcherScale, () => {
  it('T-U-076 1200×760 → 1.00; 2300×1300 → 1.71; 800×500 → 0.85 (clamped); 4000×2400 → 2.0 (clamped); row/list/map are 32/380/300 × scale', () => {
    expect(switcherScale({ width: 1200, height: 760 })).toBeCloseTo(1, 6)
    expect(switcherScale({ width: 2300, height: 1300 })).toBeCloseTo(1.71, 2)
    expect(switcherScale({ width: 800, height: 500 })).toBe(0.85)
    expect(switcherScale({ width: 4000, height: 2400 })).toBe(2)
    // The limiting side governs: a wide-but-short area scales by height.
    expect(switcherScale({ width: 2400, height: 760 })).toBeCloseTo(1, 6)
    expect(switcherScale({ width: 0, height: 0 })).toBe(1)
    const s = switcherScale({ width: 2300, height: 1300 })
    expect(SWITCHER_ROW_HEIGHT * s).toBeCloseTo(32 * 1.71, 1)
    expect(SWITCHER_LIST_WIDTH * s).toBeCloseTo(380 * 1.71, 0)
    expect(SWITCHER_MAP_WIDTH * s).toBeCloseTo(300 * 1.71, 0)
    // 11 rows fit at both reference sizes (Build Spec C-3).
    expect(switcherRowsFit(760, 1)).toBe(11)
    expect(switcherRowsFit(1300, s)).toBe(11)
    expect(switcherRowsFit(100, 1)).toBe(1)
  })
})
