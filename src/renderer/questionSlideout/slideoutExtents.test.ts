import { afterEach, expect, test } from 'vitest'
import { setSlideoutExtent, useSlideoutExtents, withSlideout } from './slideoutExtents'

const rect = { origin: { x: 100, y: 50 }, size: { width: 200, height: 120 } }
afterEach(() => useSlideoutExtents.setState({ byNode: {} }))

test('a window with no open request panel keeps its own rect', () => {
  expect(withSlideout('a', rect)).toBe(rect)
  expect(withSlideout('a', undefined)).toBeUndefined()
})

test('a window with a panel beside it reaches to the panel\'s outer edge, same top and height', () => {
  const remove = setSlideoutExtent('a', 156)
  expect(withSlideout('a', rect)).toStrictEqual({ origin: { x: 100, y: 50 }, size: { width: 356, height: 120 } })
  expect(withSlideout('b', rect)).toBe(rect)
  remove()
  expect(withSlideout('a', rect)).toBe(rect)
  expect(useSlideoutExtents.getState().byNode).toStrictEqual({})
})

test('takes the widest of several panels on one window, and removing one leaves the other', () => {
  const narrow = setSlideoutExtent('a', 100), wide = setSlideoutExtent('a', 300)
  expect(withSlideout('a', rect)?.size.width).toBe(500)
  wide()
  expect(withSlideout('a', rect)?.size.width).toBe(300)
  narrow()
})
