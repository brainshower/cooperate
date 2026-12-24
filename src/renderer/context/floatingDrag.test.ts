// The floating readout's drag geometry: it never leaves the viewport and never
// rides up under the window's title strip.
import { describe, expect, it } from 'vitest'
import { clampFloatingPosition } from './floatingDrag'

const shell = { width: 440, height: 400 }
const viewport = { width: 1024, height: 768 }
const MIN_TOP = 36

describe(clampFloatingPosition, () => {
  it('leaves a position that is fully on screen alone', () => {
    expect(clampFloatingPosition({ x: 200, y: 284 }, shell, viewport, MIN_TOP)).toStrictEqual({ x: 200, y: 284 })
  })

  it('holds the shell inside the left, top, right and bottom edges', () => {
    expect(clampFloatingPosition({ x: -80, y: -40 }, shell, viewport, MIN_TOP)).toStrictEqual({ x: 0, y: MIN_TOP })
    expect(clampFloatingPosition({ x: 2000, y: 2000 }, shell, viewport, MIN_TOP)).toStrictEqual({ x: 584, y: 368 })
  })

  it('pins a shell larger than the viewport to the minimum edge rather than off the other side', () => {
    const tall = { width: 1200, height: 900 }
    expect(clampFloatingPosition({ x: 300, y: 300 }, tall, viewport, MIN_TOP)).toStrictEqual({ x: 0, y: MIN_TOP })
  })
})
