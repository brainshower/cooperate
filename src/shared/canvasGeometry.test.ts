import { describe, expect, it, test } from 'vitest'
import type { CanvasNodeState, ProjectWorkspaceFile } from './types'
import { acceptsGeometry } from './layoutIntents'
import { clearOrigin, clearTranslation, rectsOverlap, resizeTogether, recoverOverlaps, lockedConflict } from './canvasGeometry'

function node(id: string, x: number, y = 0): CanvasNodeState {
  return {
    id, origin: { x, y }, size: { width: 100, height: 100 }, creationIndex: 0, zOrder: 1,
    dockLayout: { type: 'tabs', id, panelIds: [id], activeIndex: 0 },
  }
}

describe('T-U-004 clear geometry', () => {
  it('keeps edge contact and resolves equal distances independently of obstacle order', () => {
    const a = node('a', 0)
    const b = node('b', 100)
    const preferred = { x: 50, y: 0 }
    expect(clearOrigin({ x: 200, y: 0 }, a.size, [a, b])).toStrictEqual({ x: 200, y: 0 })
    for (const obstacles of [[a, b], [b, a]]) {
      expect(clearOrigin(preferred, a.size, obstacles)).toStrictEqual({ x: 50, y: -112 })
    }
  })

  it('corrects a collision involving only the second member and preserves the space between them', () => {
    const nodes = { a: node('a', 0), b: node('b', 300), c: node('c', 240, 200) }
    const point = clearTranslation(nodes, ['a', 'b'], { x: 0, y: 200 })!
    expect(point).toStrictEqual({ x: 52, y: 200 })
    expect(rectsOverlap({ origin: { x: point.x + 300, y: point.y }, size: nodes.b.size }, nodes.c)).toBe(false)
    expect(clearTranslation(nodes, ['a', 'b'], { x: 100, y: 200 })).toStrictEqual({ x: 100, y: 200 })
  })
})

describe(resizeTogether, () => {
  it('stops at a locked neighbor and leaves the opposite corner stationary', () => {
    const nodes = { a: node('a', 0), b: { ...node('b', 150), isPinned: true } }
    const result = resizeTogether(nodes, [{ id: 'a', size: { width: 200, height: 100 } }])
    expect(result.a.size.width).toBe(150)
    expect(result.a.origin).toStrictEqual(nodes.a.origin)
    expect(result.b).toBe(nodes.b)
    expect(resizeTogether(result, [{ id: 'b', origin: { x: 200, y: 0 } }])).toBe(result)
  })

  it('finds a clear rectangle for a fully covered target on a dense canvas, and an exact clear request is kept', () => {
    // A 5×5 block of touching windows covers the request completely.
    const dense = Array.from({ length: 25 }, (_, i) => node('d' + i, (i % 5) * 100, Math.floor(i / 5) * 100))
    const target = { x: 200, y: 200 }
    const placed = clearOrigin(target, { width: 100, height: 100 }, dense)
    for (const d of dense) expect(rectsOverlap({ origin: placed, size: { width: 100, height: 100 } }, d)).toBe(false)
    expect(clearOrigin(target, { width: 100, height: 100 }, [...dense].reverse())).toStrictEqual(placed)
    // Grid-snapped and fractional clear requests are respected exactly.
    expect(clearOrigin({ x: 520, y: 40 }, { width: 100, height: 100 }, dense)).toStrictEqual({ x: 520, y: 40 })
    expect(clearOrigin({ x: 500.5, y: 0.25 }, { width: 100, height: 100 }, dense)).toStrictEqual({ x: 500.5, y: 0.25 })
    // Inside a visible area the nearest visible clear spot wins over a closer offscreen one.
    const view = { origin: { x: -50, y: -50 }, size: { width: 700, height: 700 } }
    const seen = clearOrigin(target, { width: 100, height: 100 }, dense, view)
    expect(seen.x).toBeGreaterThanOrEqual(view.origin.x)
    expect(seen.y).toBeGreaterThanOrEqual(view.origin.y)
    expect(seen.x + 100).toBeLessThanOrEqual(view.origin.x + view.size.width)
    expect(seen.y + 100).toBeLessThanOrEqual(view.origin.y + view.size.height)
  })

  it('moves the adjoining edge of two participants in a single change', () => {
    const nodes = { a: node('a', 0), b: node('b', 100) }
    const result = resizeTogether(nodes, [
      { id: 'a', size: { width: 140, height: 100 } },
      { id: 'b', origin: { x: 140, y: 0 }, size: { width: 60, height: 100 } },
    ])
    expect(result.a.size.width).toBe(140)
    expect(result.b.origin.x).toBe(140)
    expect(result.b.size.width).toBe(60)
    expect(nodes.a.size.width).toBe(100)
  })
})

test('T-U-004 a group move leaves its locked windows in place and moves the rest', () => {
  const a = node('a', 0)
  const b = { ...node('b', 200), isPinned: true }
  const c = node('c', 400)
  const nodes = { a, b, c }
  // The locked window is an obstacle, not a member: the free pair clears it.
  const p = clearTranslation(nodes, ['a', 'b', 'c'], { x: 150, y: 0 })!
  expect(p).toStrictEqual(clearTranslation(nodes, ['a', 'c'], { x: 150, y: 0 }))
  expect(rectsOverlap({ origin: p, size: a.size }, b)).toBe(false)
  expect(rectsOverlap({ origin: { x: p.x + 400, y: p.y }, size: c.size }, b)).toBe(false)
  // A drag that starts on the locked window itself moves nothing.
  expect(clearTranslation(nodes, ['b', 'a'], { x: 600, y: 0 })).toBeNull()
})

test('T-U-018 preserves coincident pins, keeps clear neighbors fixed and repairs once in stable order', () => {
  const a = { ...node('a', 0), isPinned: true }
  const b = { ...node('b', 0), isPinned: true }
  const c = node('c', 0)
  const d = node('d', 0, -112)
  const first = recoverOverlaps({ a, b, c, d })
  expect(first).toStrictEqual(recoverOverlaps({ d, c, b, a }))
  expect(first.d).toBe(d)
  expect(lockedConflict(first)).toStrictEqual([a, b])
  expect(rectsOverlap(first.c, a)).toBe(false)
  expect(rectsOverlap(first.c, d)).toBe(false)
  expect(recoverOverlaps(first)).toBe(first)
  const unlocked = recoverOverlaps({ ...first, b: { ...b, isPinned: false } })
  expect(lockedConflict(unlocked)).toBeNull()
  expect(rectsOverlap(unlocked.b, a)).toBe(false)
})

test('T-U-018 repairing overlapping windows keeps a valid section: loose windows move out of it, members stay inside', () => {
  // Two coincident loose windows below a valid one-member section (the review's reproducer).
  const a = node('a', 0)
  const b = node('b', 0)
  const m = node('m', 24, -300)
  const section = { id: 's', name: 'S', memberNodeIds: ['m'], bounds: { x: 0, y: -368, w: 300, h: 360 }, colorKey: 'blue' as const, appearance: 'outline' as const }
  const box = { origin: { x: 0, y: -368 }, size: { width: 300, height: 360 } }
  const fixed = recoverOverlaps({ a, b, m }, [section])
  expect(fixed.a).toBe(a)
  expect(fixed.m).toBe(m)
  expect(rectsOverlap(fixed.b, a)).toBe(false)
  expect(rectsOverlap(fixed.b, box)).toBe(false)
  expect(recoverOverlaps(fixed, [section])).toBe(fixed)
  // Two coincident members are separated inside their own section's interior.
  const wide = { ...section, memberNodeIds: ['m', 'n'], bounds: { x: 0, y: -368, w: 400, h: 600 } }
  const inner = recoverOverlaps({ m, n: node('n', 24, -300) }, [wide])
  expect(inner.m).toBe(m)
  expect(rectsOverlap(inner.n, m)).toBe(false)
  expect(inner.n.origin.x).toBeGreaterThanOrEqual(24)
  expect(inner.n.origin.y).toBeGreaterThanOrEqual(-300)
  expect(inner.n.origin.x + 100).toBeLessThanOrEqual(376)
  expect(inner.n.origin.y + 100).toBeLessThanOrEqual(208)
})

test('T-U-018 a locked conflict allows unrelated edits and unlocking, but no new or worse overlap', () => {
  const a = { ...node('a', 0), isPinned: true }
  const b = { ...node('b', 50), isPinned: true }
  const c = node('c', 400)
  const file = (nodes: CanvasNodeState[]): ProjectWorkspaceFile =>
    ({ canvases: { k: { id: 'k', zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, canvasNodes: Object.fromEntries(nodes.map(n => [n.id, n])) } } }) as unknown as ProjectWorkspaceFile
  const before = file([a, b, c])
  const put = (n: CanvasNodeState) => [{ op: 'node.put' as const, canvasId: 'k', node: n }]
  // An unrelated legal move is accepted while the locked pair still overlaps.
  expect(acceptsGeometry(before, file([a, b, { ...c, origin: { x: 600, y: 0 } }]), put({ ...c, origin: { x: 600, y: 0 } }), true)).toBe(true)
  // Moving a still-locked window is refused, even to resolve the conflict.
  expect(acceptsGeometry(before, file([a, { ...b, origin: { x: 200, y: 0 } }, c]), put({ ...b, origin: { x: 200, y: 0 } }), true)).toBe(false)
  // Unlocking and moving clear in one edit resolves it.
  const freed = { ...b, isPinned: false, origin: { x: 200, y: 0 } }
  expect(acceptsGeometry(before, file([a, freed, c]), put(freed), true)).toBe(true)
  // A new overlap on another window is refused.
  expect(acceptsGeometry(before, file([a, b, { ...c, origin: { x: 20, y: 0 } }]), put({ ...c, origin: { x: 20, y: 0 } }), true)).toBe(false)
})

test('T-U-007 a section record that was already bad may stay as often as it was there, and never more', () => {
  const c = node('c', 400)
  const d = node('d', 900)
  // Bad: window c, not a member, lies inside it. It stays bad through every change below.
  const bad = { id: 'old', name: 'Stale', colorKey: 'teal', appearance: 'outline', bounds: { x: 380, y: -10, w: 200, h: 200 }, memberNodeIds: [] }
  const good = { id: 'new', name: 'Kept', colorKey: 'teal', appearance: 'outline', bounds: { x: 2000, y: 0, w: 300, h: 300 }, memberNodeIds: [] }
  const file = (sections: unknown[], moved = d): ProjectWorkspaceFile =>
    ({ canvases: { k: { id: 'k', zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, canvasNodes: { c, d: moved }, sections } } }) as unknown as ProjectWorkspaceFile
  const moved = { ...d, origin: { x: 1200, y: 0 } }
  const put = [{ op: 'node.put' as const, canvasId: 'k', node: moved }]
  // Once in the file: an unrelated move keeps it, once.
  expect(acceptsGeometry(file([bad, good]), file([bad, good], moved), put, true)).toBe(true)
  // A second copy of it is not let in.
  expect(acceptsGeometry(file([bad, good]), file([bad, bad, good], moved), put, true)).toBe(false)
  // Twice in the file: both copies may stay.
  expect(acceptsGeometry(file([bad, bad, good]), file([bad, bad, good], moved), put, true)).toBe(true)
  // Edited, it is a new record and must be valid: still over window c it is refused, clear of it accepted.
  expect(acceptsGeometry(file([bad, good]), file([{ ...bad, name: 'Edited' }, good], moved), put, true)).toBe(false)
  expect(acceptsGeometry(file([bad, good]), file([{ ...bad, name: 'Edited', bounds: { ...bad.bounds, x: 1500 } }, good], moved), put, true)).toBe(true)
})
