import { expect, test } from 'vitest'
import { fitTitleControls } from './titleStripFit'

test('T-U-005 folds at the minimum title width after reserving marks and window buttons, then unfolds with hysteresis', () => {
  const available = (stripWidth: number) => stripWidth - 70
  expect(fitTitleControls(available(249), 60, 60, 'full')).toBe('folded')
  expect(fitTitleControls(available(250), 60, 60, 'full')).toBe('full')
  expect(fitTitleControls(available(273), 60, 60, 'folded')).toBe('folded')
  expect(fitTitleControls(available(274), 60, 60, 'folded')).toBe('full')
})

test('T-U-006 short labels get the space freed before controls fold', () => {
  expect(fitTitleControls(220, 100, 68, 'full')).toBe('full')
  expect(fitTitleControls(188, 100, 68, 'full')).toBe('short')
  expect(fitTitleControls(187, 100, 68, 'short')).toBe('folded')
  expect(fitTitleControls(212, 100, 68, 'folded')).toBe('short')
})
