import { describe, expect, it } from 'vitest'
import { chooseRoute, edgePoint, labelPositionOnRoute, pointOnRoute, pulseRoute, rectCentre, relationUnit } from './relationGeometry'
const rect = (x: number, y: number, width: number, height: number) => ({ origin: { x, y }, size: { width, height } })
describe('relation geometry', () => {
  it('T-U-045 all lengths use display scale divided by zoom and respond to resize', () => {
    for (const zoom of [0.3, 0.45, 1, 1.5, 3]) {
      for (const length of [2.5, 6, 8, 6, 12, 2, 10.5, 8, 6, 11, 10, 12, 22, 10, 1, 999, 20, 4, 28]) {
        expect(length * relationUnit({ width: 1200, height: 760 }, zoom) * zoom).toBeCloseTo(length)
        expect(length * relationUnit({ width: 4000, height: 2400 }, zoom) * zoom).toBeCloseTo(length * 2)
      }
    }
    expect(relationUnit({ width: 800, height: 500 }, 1)).toBe(0.85)
  })
  it('T-U-055 / A-U-20 (A1 REQ-016 c2) pulseRoute between edge points: no end trimming; bows left of travel at 0.2 d, capped at 80 × unit; reversed bows the other way', () => {
    const a = { x: 0, y: 0 }, b = { x: 300, y: 0 }
    const route = pulseRoute(a, b, 0, 1)
    expect(route.p1).toStrictEqual({ x: 150, y: -60 })
    expect(pulseRoute(b, a, 0, 1).p1).toStrictEqual({ x: 150, y: 60 })
    expect(pulseRoute(a, { x: 1000, y: 0 }, 0, 1).p1.y).toBe(-80)
    expect(pulseRoute(a, { x: 1000, y: 0 }, 0, 0.5).p1.y).toBe(-40)
    expect(pulseRoute(a, b, 1, 1).p1.y).toBe(60)
    expect(pulseRoute(a, { x: 1000, y: 0 }, 2, 1).p1.y).toBe(-160)
    expect(pulseRoute(a, { x: 1000, y: 0 }, 3, 1).p1.y).toBe(160)
    // The route meets both edge points exactly.
    expect(pointOnRoute(route, 0)).toStrictEqual(a)
    expect(pointOnRoute(route, 1)).toStrictEqual(b)
    expect(pointOnRoute(route, 0.5).x).toBeCloseTo(150, 5)
    expect(pointOnRoute(route, 0.5).y).toBeCloseTo(-30, 5)
  })
  it('T-U-056 / A-U-21 (A1 REQ-022 c3, c4) chooseRoute takes the first candidate clear of every live page, else 0 masked; labels search along the route', () => {
    const a = { x: 0, y: 0 }, b = { x: 400, y: 0 }
    expect(chooseRoute(a, b, [], 1)).toMatchObject({ candidate: 0, masked: false })
    const above = rect(150, -60, 100, 50) // the up-bowing first candidate passes through it
    expect(chooseRoute(a, b, [above], 1)).toMatchObject({ candidate: 1, masked: false })
    const below = rect(150, 10, 100, 50)
    expect(chooseRoute(a, b, [above, below], 1)).toMatchObject({ candidate: 2, masked: false })
    expect(chooseRoute(a, b, [rect(150, -200, 100, 400)], 1)).toMatchObject({ candidate: 0, masked: true })
    // A route starting on a live browser's own edge: with that page counted the start point "crosses" it;
    // left out, as the caller does, the route clears.
    const ownPage = rect(-300, -100, 300, 200)
    const start = edgePoint(ownPage, rectCentre(rect(400, -50, 100, 100)))
    expect(start).toStrictEqual({ x: 0, y: 0 })
    expect(chooseRoute(start, b, [ownPage], 1)).toMatchObject({ candidate: 0, masked: true })
    expect(chooseRoute(start, b, [], 1)).toMatchObject({ candidate: 0, masked: false })
    const route = pulseRoute(a, b, 0, 1), view = rect(-1000, -1000, 3000, 3000), size = { width: 40, height: 20 }
    expect(labelPositionOnRoute(route, view, size, 28)).toStrictEqual(pointOnRoute(route, 0.5))
    const moved = labelPositionOnRoute(route, view, size, 28, [rect(170, -60, 60, 60)])!
    expect(moved.x < 150 || moved.x > 250).toBe(true)
    const far = pulseRoute(a, { x: 30000, y: 0 }, 0, 1), small = rect(-100, -300, 800, 600)
    const clamped = labelPositionOnRoute(far, small, size, 28)!
    expect(clamped.x + size.width / 2).toBeLessThanOrEqual(700 - 28)
    expect(labelPositionOnRoute(route, view, size, 28, [rect(-2000, -2000, 5000, 5000)])).toBeNull()
  })
  it('A-U-22 edgePoint meets the right, left, top and bottom edges by direction, and a corner on the diagonal', () => {
    const r = rect(0, 0, 200, 100) // centre (100, 50)
    expect(edgePoint(r, { x: 1000, y: 50 })).toStrictEqual({ x: 200, y: 50 })
    expect(edgePoint(r, { x: -1000, y: 50 })).toStrictEqual({ x: 0, y: 50 })
    expect(edgePoint(r, { x: 100, y: -1000 })).toStrictEqual({ x: 100, y: 0 })
    expect(edgePoint(r, { x: 100, y: 1000 })).toStrictEqual({ x: 100, y: 100 })
    expect(edgePoint(r, { x: 300, y: 150 })).toStrictEqual({ x: 200, y: 100 })
    // A shallow direction meets the right side, a steep one the bottom.
    const shallow = edgePoint(r, { x: 500, y: 150 })
    expect(shallow.x).toBe(200); expect(shallow.y).toBeCloseTo(75)
    const steep = edgePoint(r, { x: 150, y: 550 })
    expect(steep.y).toBe(100); expect(steep.x).toBeCloseTo(105)
  })
  it('A-U-23 edgePoint toward the rect\'s own centre returns the centre; overlapping rects give points on each rect\'s edge without throwing', () => {
    const r = rect(0, 0, 200, 100)
    expect(edgePoint(r, { x: 100, y: 50 })).toStrictEqual({ x: 100, y: 50 })
    const s = rect(50, 20, 200, 100) // overlaps r; centre (150, 70)
    const onR = edgePoint(r, rectCentre(s)), onS = edgePoint(s, rectCentre(r))
    const onBorder = (p: { x: number; y: number }, q: ReturnType<typeof rect>) =>
      (Math.abs(p.x - q.origin.x) < 1e-9 || Math.abs(p.x - q.origin.x - q.size.width) < 1e-9 || Math.abs(p.y - q.origin.y) < 1e-9 || Math.abs(p.y - q.origin.y - q.size.height) < 1e-9)
    expect(onBorder(onR, r)).toBe(true)
    expect(onBorder(onS, s)).toBe(true)
    expect([onR.x, onR.y, onS.x, onS.y].every(Number.isFinite)).toBe(true)
  })
  it('A-U-24 chooseRoute with a third window\'s live page across candidate 0 still bends to candidate 1 when the end windows\' own pages are left out', () => {
    const from = rect(-200, -50, 200, 100), to = rect(400, -50, 200, 100)
    const a = edgePoint(from, rectCentre(to)), b = edgePoint(to, rectCentre(from))
    const third = rect(150, -60, 100, 50)
    expect(chooseRoute(a, b, [third], 1)).toMatchObject({ candidate: 1, masked: false })
  })
})
