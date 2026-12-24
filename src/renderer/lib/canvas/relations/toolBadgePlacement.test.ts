// Test Plan: external-tools §4.6.1
import { expect, test } from 'vitest'
import { toolBadgePlacement } from './toolBadgePlacement'
import type { Rect } from '../../../../shared/types'

const rect = (x: number, y: number, width: number, height: number): Rect => ({ origin: { x, y }, size: { width, height } })

test('T-U-21b.2.01 tries each side, stacks at 26 screen pixels and floats when boxed in', () => {
  const owner = rect(440, 320, 200, 140)
  const viewport = rect(0, 0, 1_200, 900)
  const sizes = [{ width: 120, height: 48 }, { width: 130, height: 48 }]
  const right = rect(700, 220, 400, 350)
  const left = rect(50, 220, 350, 350)
  const below = rect(400, 560, 300, 300)
  const above = rect(400, 30, 300, 200)
  const place = (obstacles: Rect[]) => toolBadgePlacement(owner, sizes, viewport, obstacles, 1)
  expect(place([]).side).toBe('right')
  expect(place([right]).side).toBe('left')
  expect(place([right, left]).side).toBe('below')
  expect(place([right, left, below]).side).toBe('above')
  expect(place([right, left, below, above]).side).toBe('floating')
  expect(place([]).badges[1].origin.y - place([]).badges[0].origin.y - sizes[0].height).toBe(26)
  for (const zoom of [0.3, 1, 3]) {
    const [badge] = toolBadgePlacement(owner, [{ width: 120 / zoom, height: 48 / zoom }],
      rect(-2_000, -2_000, 4_000, 4_000), [], zoom).badges
    expect((badge.origin.x - owner.origin.x - owner.size.width) * zoom).toBeCloseTo(120)
  }
})
