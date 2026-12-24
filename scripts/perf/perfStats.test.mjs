// Test Plan: ui-performance §4.2.1, ui-performance §4.8.1
import { describe, it, expect } from 'vitest'
import { percentile, mean, median, iqr, mad, bootstrapDiffCI, spearmanTrend, refreshPeriods, withinRefreshPeriods } from './perfStats.mjs'
const ten = [1,2,3,4,5,6,7,8,9,10]
describe('performance statistics', () => {
  it('T-U-016 interpolates ranks and computes dispersion', () => {
    expect(percentile(ten, 50)).toBe(5.5)
    expect(percentile(ten, 95)).toBeCloseTo(9.55, 12)
    expect(mean(ten)).toBe(5.5)
    expect(iqr(ten)).toBe(4.5)
    expect(mad(ten)).toBe(2.5)
  })
  it('T-U-017 gives reproducible uncertainty for identical distributions', () => {
    const a = bootstrapDiffCI(ten, ten, { seed: 42 })
    expect(a[0]).toBeLessThanOrEqual(0)
    expect(a[1]).toBeGreaterThanOrEqual(0)
    expect(bootstrapDiffCI(ten, ten, { seed: 42 })).toStrictEqual(a)
  })
  it('T-U-018 detects a known shift', () => {
    const a = Array.from({length: 20}, (_, i) => i / 10)
    const ci = bootstrapDiffCI(a, a.map(v => v + 10))
    expect(ci[0]).toBeGreaterThan(9)
    expect(ci[1]).toBeLessThan(11)
  })
  it('T-U-019 ranks ties and detects a monotonic trend', () => {
    expect(spearmanTrend(ten)).toBe(1)
    expect(spearmanTrend([...ten].reverse())).toBe(-1)
    expect(spearmanTrend([4,4,4])).toBe(0)
    expect(Math.abs(spearmanTrend([8,2,6,4,10,1,9,3,7,5]))).toBeLessThan(0.5)
  })
  it('T-U-020 rejects empty samples with the function name', () => {
    for (const fn of [percentile, mean, median, iqr, mad, spearmanTrend, bootstrapDiffCI]) {
      expect(() => fn([], [])).toThrow(new RegExp(fn.name))
      expect(() => fn([], [])).toThrow(RangeError)
    }
  })
})

it('T-U-102 the frame-interval assertion helper takes a multiple of refreshPeriodMs, never a millisecond or fps constant', () => {
  expect(refreshPeriods(33.4, 16.7)).toBeCloseTo(2, 6)
  expect(withinRefreshPeriods(18.3, 16.7, 1.1)).toBe(true)   // frames.p50 ≤ 1.1 × period
  expect(withinRefreshPeriods(18.5, 16.7, 1.1)).toBe(false)
  expect(withinRefreshPeriods(16.6, 8.33, 2)).toBe(true)     // a 120 Hz display: the same rule, tighter ms
  expect(withinRefreshPeriods(16.7, 8.33, 2)).toBe(false)
  expect(() => refreshPeriods(10, 0)).toThrow(RangeError)
})
