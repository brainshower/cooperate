// Test Plan: optimization-capture §4.5.2
import { expect, test } from 'vitest'
import { flagPlacement } from './flagPlacement'

test('T-U-24.1.47 places the flag to the right, left, over the panel or in the middle', () => {
  const viewport = { width: 1280, height: 560, title: 36 }
  expect(flagPlacement(viewport, { left: 100, right: 550, top: 60 }, 250)).toStrictEqual({ left: 570, top: 60 })
  expect(flagPlacement(viewport, { left: 720, right: 1220, top: 60 }, 250)).toStrictEqual({ left: 240, top: 60 })
  expect(flagPlacement(viewport, { left: 240, right: 900, top: 60 }, 250)).toStrictEqual({ left: 796, top: 96 })
  expect(flagPlacement(viewport, { left: 240, right: 900, top: 500 }, 250)).toStrictEqual({ left: 796, top: 286 })
  expect(flagPlacement({ width: 740, height: 510, title: 28 }, { left: 120, right: 570, top: 0 }, 250)).toStrictEqual({ left: 256, top: 40 })
  expect(flagPlacement(viewport, undefined, 250)).toStrictEqual({ left: 410, top: 155 })
})
