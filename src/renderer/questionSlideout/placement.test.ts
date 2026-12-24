// Test Plan: external-tools §4.4.9, external-tools §4.4.10
import { expect, test } from 'vitest'
import { slideoutPlacement, slideoutWidth } from './placement'

const rect = { left: 100, top: 50, width: 500, height: 200 }
const viewport = { left: 0, top: 0, width: 1000, height: 800 }

test('T-U-21a.4.06 the outside frame has a 6px gap and remains the same height as a short window', () => {
  expect(slideoutPlacement(rect, viewport, 380, 'canvas')).toMatchObject({ form: 'outside', left: 606, top: 50, height: 200 })
})
test('T-U-21a.4.07 the overlay is flush below the header, against the right and bottom edges', () => {
  expect(slideoutPlacement(rect, viewport, 381, 'canvas', 35, 'review')).toMatchObject({ form: 'outside' })
  expect(slideoutPlacement(rect, viewport, undefined, 'canvas', 35, 'review')).toMatchObject({ form: 'overlay', left: 200, top: 85, height: 165 })
  for (const kind of ['docked', 'maximized', 'sidebar-chat'] as const) {
    expect(slideoutPlacement(rect, viewport, 330, kind).form).toBe('overlay')
  }
})
test('T-U-21a.4.08 starts at 330 or 400, shrinks to the opening width before overlay, and has no fixed maximum', () => {
  expect(slideoutWidth()).toBe(330)
  expect(slideoutWidth(undefined, 'review')).toBe(400)
  expect(slideoutWidth(20)).toBe(300)
  expect(slideoutWidth(900)).toBe(900)
  expect(slideoutPlacement(rect, { ...viewport, width: 1550 }, 900, 'canvas').width).toBe(900)
  expect(slideoutPlacement(rect, { ...viewport, width: 1006 }, 900, 'canvas', 35, 'review')).toMatchObject({ width: 400, form: 'outside' })
  expect(slideoutPlacement(rect, { ...viewport, width: 1005 }, 900, 'canvas', 35, 'review').form).toBe('overlay')
})
