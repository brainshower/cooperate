import { expect, vi, test } from 'vitest'
import { registerBrowserZoom, zoomBrowser } from './browserZoom'

test('routes content zoom only to the addressed browser and removes closed panels', () => {
  const first = vi.fn(), second = vi.fn()
  const closeFirst = registerBrowserZoom('first', first)
  const closeSecond = registerBrowserZoom('second', second)
  expect(zoomBrowser('second', 'zoomIn')).toBe(true)
  expect(second).toHaveBeenCalledWith('zoomIn')
  expect(first).not.toHaveBeenCalled()
  closeSecond()
  expect(zoomBrowser('second', 'zoomReset')).toBe(false)
  closeFirst()
})
