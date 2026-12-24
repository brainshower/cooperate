// Test Plan: narrow-panels §4.1
import { expect, test } from 'vitest'
import { clampPaneWidth, isPaneNarrow } from './pane'

test('T-U-001 a panel is narrow under 612', () => {
  for (const width of [1, 119, 358, 611]) expect(isPaneNarrow(width), String(width)).toBe(true)
  for (const width of [612, 613, 1008]) expect(isPaneNarrow(width), String(width)).toBe(false)
})
test('T-U-002 a panel that is not laid out counts as wide', () => {
  for (const width of [0, -1, NaN, Infinity]) expect(isPaneNarrow(width), String(width)).toBe(false)
})
test('T-U-003 the drawn pane leaves 272 for the content and is never under 340', () => {
  expect(clampPaneWidth(340, 612)).toBe(340)
  expect(clampPaneWidth(700, 612)).toBe(340)
  expect(clampPaneWidth(700, 800)).toBe(528)
  expect(clampPaneWidth(700, 1008)).toBe(700)
  expect(clampPaneWidth(200, 1008)).toBe(340)
  expect(clampPaneWidth(NaN, 1008)).toBe(340)
  expect(clampPaneWidth(700, 0)).toBe(700)
})
