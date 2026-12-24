// Test Plan: 
import { expect, test } from 'vitest'
import { minimapSize, overlayBounds } from './minimapLayout'

test.each([
  [1280, 800, 220, 160],
  [1440, 800, 280, 204],
  [1920, 1000, 340, 248],
  [2560, 1280, 400, 290],
  [3840, 760, 220, 160],
])('T-U-1.1.01 sizes the open map for %i × %i', (width, height, w, h) => {
  expect(minimapSize({ width, height })).toStrictEqual({ width: w, height: h })
})

test('T-U-1.1.01 leaves room for docking margins in a small pane', () => {
  const size = minimapSize({ width: 210, height: 160 })
  expect(size.width).toBeLessThanOrEqual(178)
  expect(size.height).toBeLessThanOrEqual(128)
})

test('T-U-1.1.02 uses the union of members, falling back to the empty section', () => {
  const frame = { origin: { x: -200, y: -100 }, size: { width: 660, height: 400 } }
  const left = { origin: { x: -100, y: 40 }, size: { width: 110, height: 50 } }
  const right = { origin: { x: 50, y: 10 }, size: { width: 50, height: 120 } }
  expect(overlayBounds(frame, [left, right])).toStrictEqual({ origin: { x: -100, y: 10 }, size: { width: 200, height: 120 } })
  expect(overlayBounds(frame, [])).toStrictEqual(frame)
})
