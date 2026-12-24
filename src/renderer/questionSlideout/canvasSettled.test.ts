// Test Plan: panel-consistency §4.6.3
import { expect, vi, test } from 'vitest'
import { createCanvasSettled } from './canvasSettled'
import { WORLD_SETTLE_MS } from '../canvas/worldTransform'
test('T-U-070 camera samples settle only after the world interval, never during animation', () => {
  vi.useFakeTimers()
  try {
    const settled = createCanvasSettled()
    expect(settled('first', false, Date.now())).toBe(false)
    vi.advanceTimersByTime(WORLD_SETTLE_MS - 1)
    expect(settled('first', false, Date.now())).toBe(false)
    expect(settled('pan', false, Date.now())).toBe(false)
    vi.advanceTimersByTime(WORLD_SETTLE_MS)
    expect(settled('pan', true, Date.now())).toBe(false)
    vi.advanceTimersByTime(WORLD_SETTLE_MS - 1)
    expect(settled('pan', false, Date.now())).toBe(false)
    vi.advanceTimersByTime(1)
    expect(settled('pan', false, Date.now())).toBe(true)
    expect(settled('zoom', false, Date.now())).toBe(false)
  } finally { vi.useRealTimers() }
})
