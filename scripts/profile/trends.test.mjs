import { it, expect } from 'vitest'
import { lifecycleTrend, lifecycleTrends } from './stats.mjs'
it('flags historical positive trends per cycle, not per elapsed second', () => {
  expect(lifecycleTrend([378, 380, 382, 384, 386])).toMatchObject({ slopePerCycle: 2, r2: 1, monotonicGrowth: true, flagged: true, rangeLastFive: 8 })
  expect(lifecycleTrend([5, 6, 7, 8, 10])).toMatchObject({ slopePerCycle: 1.2, r2: expect.closeTo(0.97297297297), flagged: true })
  expect(lifecycleTrend([1, 3, 2, 5, 6])).toMatchObject({ monotonicGrowth: false, flagged: true })
})
it('does not flag flat or decreasing metrics and allows increasing plateaus', () => {
  expect(lifecycleTrend([4, 4, 4, 4, 4])).toMatchObject({ flagged: false, monotonicGrowth: false })
  expect(lifecycleTrend([5, 4, 3, 2, 1])).toMatchObject({ flagged: false, monotonicGrowth: false })
  expect(lifecycleTrend([1, 1, 2, 2, 3])).toMatchObject({ flagged: true, monotonicGrowth: true })
})
it('retains missing cycles and rejects insufficient or incomplete evidence', () => {
  expect(lifecycleTrend([1, 2, 3, 4])).toMatchObject({ flagged: null, evidence: 'insufficient' })
  expect(lifecycleTrend([1, 2, null, 4, 5])).toMatchObject({ flagged: null, monotonicGrowth: null, slopePerCycle: 1, evidence: 'incomplete' })
  const sample = (listeners, reason) => ({ reason, elapsedMs: 1, electron: [], descendants: [], pages: [{ dom: { jsEventListeners: listeners } }] })
  expect(lifecycleTrends([sample(1, 'cycle-1'), sample(3, 'cycle-3'), sample(4, 'cycle-4'), sample(5, 'cycle-5'), sample(6, 'cycle-6')]).listeners.flagged).toBeNull()
})

it('does not flag finite samples when a post-GC cycle is invalid', () => {
  const samples = [1, 2, 3, 4, 5].map((n) => ({ reason: `cycle-${n}`, cycleValidity: { gcComplete: n !== 3 }, pages: [{ dom: { jsEventListeners: n } }] }))
  expect(lifecycleTrends(samples).listeners).toMatchObject({ evidence: 'incomplete', flagged: null })
})
