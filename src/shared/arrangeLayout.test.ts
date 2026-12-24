// Sections and Arranging — five arrangements (REQ-002, Spec §6.2 and §7.2).
// Test Plan: sections-and-arranging-execution §4.2
import { describe, it, expect, test } from 'vitest'
import { resolveScope } from './arrangeScope'
import { planLayout, type Layout, type Proposal } from './arrangeLayout'
import { containsRect, rectsOverlap } from './canvasGeometry'
import { sectionInterior, sectionRect } from './canvasSections'
import type { CanvasNodeState, CanvasSection, Rect, Size } from './types'

type Nodes = Record<string, CanvasNodeState>
const node = (id: string, x: number, y: number, width: number, height: number, extra: Partial<CanvasNodeState> = {}): CanvasNodeState =>
  ({ id, origin: { x, y }, size: { width, height }, creationIndex: Number(id.replace(/\D/g, '')) || 0, zOrder: 0, ...extra }) as CanvasNodeState
const section = (id: string, bounds: CanvasSection['bounds'], memberNodeIds: string[]): CanvasSection =>
  ({ id, name: id, bounds, memberNodeIds, colorKey: 'teal', appearance: 'outline' })
const scene = (nodes: Nodes, sections: CanvasSection[] = [], containerSize: Size = { width: 1600, height: 1000 }) =>
  ({ nodes, sections, selection: [] as string[], containerSize })

/** Unequal windows scattered with generous gaps, every count the plan names. */
function scattered(count: number): Nodes {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => {
    const id = 'n' + i
    return [id, node(id, (i % 4) * 700 + (i % 3) * 37.25, Math.floor(i / 4) * 600 + (i % 2) * 51.5, 180 + (i * 47) % 260, 120 + (i * 31) % 190)]
  }))
}
function rectOf(n: CanvasNodeState): Rect { return { origin: n.origin, size: n.size } }
function area(nodes: CanvasNodeState[]): number {
  const minX = Math.min(...nodes.map(n => n.origin.x)), minY = Math.min(...nodes.map(n => n.origin.y))
  const maxX = Math.max(...nodes.map(n => n.origin.x + n.size.width)), maxY = Math.max(...nodes.map(n => n.origin.y + n.size.height))
  return (maxX - minX) * (maxY - minY)
}
/** Rows as the planner emits them: windows sharing a top edge, read left to right. */
function rows(plan: Proposal, ids: string[]): string[][] {
  const byTop = new Map<number, CanvasNodeState[]>()
  for (const id of ids) {
    const n = plan.nodes[id]
    const key = [...byTop.keys()].find(y => Math.abs(y - n.origin.y) < 1e-6) ?? n.origin.y
    byTop.set(key, [...(byTop.get(key) ?? []), n])
  }
  return [...byTop.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row.sort((a, b) => a.origin.x - b.origin.x).map(n => n.id))
}
function edgeGaps(plan: Proposal, row: string[]): number[] {
  return row.slice(1).map((id, i) => plan.nodes[id].origin.x - (plan.nodes[row[i]].origin.x + plan.nodes[row[i]].size.width))
}
function assertDisjoint(plan: Proposal) {
  const list = Object.values(plan.nodes)
  for (const a of list) for (const b of list) if (a !== b) expect(rectsOverlap(rectOf(a), rectOf(b))).toBe(false)
}

describe('five arrangements on unequal windows', () => {
  it('T-U-002 identical inputs give identical coordinates and Compact keeps sizes while saving space', () => {
    const modes: Layout[] = ['tidy', 'compact', 'distribute', 'grid', 'related']
    const views: Size[] = [{ width: 2400, height: 900 }, { width: 800, height: 1400 }]
    for (const count of [2, 3, 6, 12]) {
      const nodes = scattered(count)
      for (const view of views) {
        for (const mode of modes) {
          const state = scene(nodes, [], view)
          const plan = planLayout(state, resolveScope(state), mode)!
          expect(plan, `${mode} ${count} ${view.width}`).not.toBeNull()
          expect(planLayout(structuredClone(state), resolveScope(state), mode)).toStrictEqual(plan)
          for (const n of Object.values(plan.nodes)) expect(n.size).toStrictEqual(nodes[n.id].size)
          assertDisjoint(plan)
        }
      }
      const compact = planLayout(scene(nodes), resolveScope(scene(nodes)), 'compact')!
      expect(area(Object.values(compact.nodes))).toBeLessThan(area(Object.values(nodes)))
    }
    // Tied origins and fractional coordinates still order by creation, then ID.
    const tied = { b2: node('b2', 10.5, 10.5, 200, 100), a1: node('a1', 600.25, 10.5, 200, 100) }
    const t = scene(tied)
    expect(planLayout(t, resolveScope(t), 'compact')).toStrictEqual(planLayout(structuredClone(t), resolveScope(t), 'compact'))
  })

  it('T-U-003 Distribute equalizes gaps inside a large section, fits exact bounds and expands only for the 30 minimum', () => {
    // Large section: three members across a wide interior.
    const members = { n1: node('n1', 60, 100, 200, 120), n2: node('n2', 300, 100, 260, 160), n3: node('n3', 600, 100, 180, 140) }
    const big = section('big', { x: 0, y: 0, w: 1600, h: 600 }, ['n1', 'n2', 'n3'])
    const state = { ...scene(members, [big]), activeSectionId: 'big' }
    const plan = planLayout(state, resolveScope(state), 'distribute')!
    const interior = sectionInterior(big)
    expect(plan.sections).toStrictEqual([big]) // the boundary does not grow
    for (const id of Object.keys(members)) expect(containsRect(interior, rectOf(plan.nodes[id]))).toBe(true)
    // One band: equal edge gaps, spanning the interior, centred vertically.
    expect(rows(plan, Object.keys(members))).toStrictEqual([['n1', 'n2', 'n3']])
    const gaps = edgeGaps(plan, ['n1', 'n2', 'n3'])
    expect(Math.abs(gaps[1] - gaps[0])).toBeLessThanOrEqual(1)
    expect(gaps[0]).toBeGreaterThanOrEqual(30)
    expect(plan.nodes.n1.origin.x).toBeCloseTo(interior.origin.x, 6)
    expect(plan.nodes.n3.origin.x + plan.nodes.n3.size.width).toBeCloseTo(interior.origin.x + interior.size.width, 6)
    const band = 160
    expect(plan.nodes.n1.origin.y).toBeCloseTo(interior.origin.y + (interior.size.height - band) / 2, 6)

    // Exact fit: the movable bounds already equal the 30-gap shape.
    const exact = { a1: node('a1', 0, 0, 200, 100), a2: node('a2', 230, 0, 200, 100) }
    const e = scene(exact)
    const fit = planLayout(e, resolveScope(e), 'distribute')!
    expect(fit.windows).toBe(0)
    expect(fit.nodes).toStrictEqual(exact)

    // Insufficient bounds: overlapping windows expand to the 30 minimum, never less.
    const tight = { a1: node('a1', 0, 0, 200, 100), a2: node('a2', 150, 0, 200, 100) }
    const ti = scene(tight)
    const grown = planLayout(ti, resolveScope(ti), 'distribute')!
    assertDisjoint(grown)
    expect(rows(grown, ['a1', 'a2'])).toStrictEqual([['a1', 'a2']])
    expect(edgeGaps(grown, ['a1', 'a2'])[0]).toBeCloseTo(30, 6)
  })

  it('T-U-010 Tidy keeps Compact rows, leaves air without filling a section, Grid ignores focus order and Related pairs linked windows', () => {
    const six = scattered(6)
    const s = scene(six)
    const compact = planLayout(s, resolveScope(s), 'compact')!
    const tidy = planLayout(s, resolveScope(s), 'tidy')!
    expect(rows(tidy, Object.keys(six))).toStrictEqual(rows(compact, Object.keys(six)))
    for (const row of rows(compact, Object.keys(six))) for (const g of edgeGaps(compact, row)) expect(g).toBeCloseTo(18, 6)
    for (const row of rows(tidy, Object.keys(six))) for (const g of edgeGaps(tidy, row)) expect(g).toBeGreaterThanOrEqual(30 - 1e-6)

    // Oversized section: Tidy uses the smallest rectangle, not the interior.
    const members = { n1: node('n1', 100, 120, 200, 120), n2: node('n2', 700, 400, 240, 160), n3: node('n3', 1500, 900, 180, 140) }
    const huge = section('huge', { x: 0, y: 0, w: 3000, h: 2000 }, ['n1', 'n2', 'n3'])
    const hs = { ...scene(members, [huge]), activeSectionId: 'huge' }
    const tidied = planLayout(hs, resolveScope(hs), 'tidy')!
    const interior = sectionInterior(huge)
    expect(tidied.rect.size.width).toBeLessThan(interior.size.width / 2)
    expect(tidied.rect.size.height).toBeLessThan(interior.size.height / 2)
    expect(tidied.sections).toStrictEqual([huge])

    // Grid follows creation order even when reading order is reversed.
    const reversed = {
      n1: node('n1', 2000, 0, 200, 100), n2: node('n2', 1000, 0, 200, 100), n3: node('n3', 0, 0, 200, 100),
    }
    const g = scene(reversed, [], { width: 3000, height: 400 })
    const grid = planLayout(g, resolveScope(g), 'grid')!
    const order = Object.values(grid.nodes).sort((a, b) => a.origin.y - b.origin.y || a.origin.x - b.origin.x).map(n => n.id)
    expect(order).toStrictEqual(['n1', 'n2', 'n3'])

    // Related: two linked pairs and one disconnected window. Each pair is adjacent in reading order.
    const linked = {
      n1: node('n1', 0, 0, 200, 100), n2: node('n2', 900, 700, 200, 100), n3: node('n3', 450, 0, 200, 100),
      n4: node('n4', 0, 700, 200, 100), n5: node('n5', 900, 0, 200, 100),
    }
    const r = scene(linked, [], { width: 3000, height: 400 })
    const related = planLayout(r, resolveScope(r), 'related', [['n1', 'n2'], ['n3', 'n4']])!
    const reading = Object.values(related.nodes).sort((a, b) => a.origin.y - b.origin.y || a.origin.x - b.origin.x).map(n => n.id)
    const at = (id: string) => reading.indexOf(id)
    expect(Math.abs(at('n1') - at('n2'))).toBe(1)
    expect(Math.abs(at('n3') - at('n4'))).toBe(1)
    expect(at('n5')).toBe(reading.length - 1)
  })

  it('T-U-011 a pinned interior walled in by immovable sections refuses every candidate and changes nothing', () => {
    // The section is exactly as wide as its padded members, one member is pinned,
    // and foreign sections touch it on every side, so no row shape or growth fits.
    const nodes: Nodes = {
      n1: node('n1', 24, 68, 300, 200, { isPinned: true }),
      n2: node('n2', 324, 68, 300, 200),
      n3: node('n3', 24, 268, 300, 200),
      f1: node('f1', -476, 68, 300, 200), f2: node('f2', 672, 68, 300, 200),
      f3: node('f3', 24, -432, 300, 200), f4: node('f4', 24, 560, 300, 200),
    }
    const home = section('home', { x: 0, y: 0, w: 648, h: 492 }, ['n1', 'n2', 'n3'])
    const walls = [
      section('west', { x: -500, y: 0, w: 500, h: 492 }, ['f1']),
      section('east', { x: 648, y: 0, w: 500, h: 492 }, ['f2']),
      section('north', { x: 0, y: -500, w: 648, h: 500 }, ['f3']),
      section('south', { x: 0, y: 492, w: 648, h: 500 }, ['f4']),
    ]
    const state = { ...scene(nodes, [home, ...walls]), activeSectionId: 'home' }
    const before = structuredClone(state)
    for (const mode of ['tidy', 'compact', 'distribute', 'grid', 'related'] as const) {
      const scope = resolveScope(state)
      expect(scope.units.map(u => u.key)).toStrictEqual(['n2', 'n3']) // the pin stays an obstacle
      expect(planLayout(state, scope, mode), mode).toBeNull()
      expect(state).toStrictEqual(before)
    }
    // Fixture sanity: the walls touch the home section without overlapping it.
    for (const s of walls) expect(rectsOverlap(sectionRect(s), sectionRect(home))).toBe(false)
  })

  it('T-U-010 Related preserves the offsets of windows moved as a group', () => {
    const group = { smartGroup: 'manual-move' }
    const nodes = {
      n1: node('n1', 500, 400, 200, 100, group),
      n2: node('n2', 885, 480, 200, 100, group),
      n3: node('n3', 100, 50, 200, 100),
    }
    const state = scene(nodes, [], { width: 3000, height: 400 })
    const plan = planLayout(state, resolveScope(state), 'related')!
    const { n1, n2 } = plan.nodes
    expect(n1.origin).not.toStrictEqual(nodes.n1.origin)
    expect(n2.origin.x - n1.origin.x).toBe(385)
    expect(n2.origin.y - n1.origin.y).toBe(80)
    assertDisjoint(plan)
  })
})

test('T-U-010 an arranged selection that cannot stay where it is keeps 12 units from the windows it moves beside', () => {
  // The reproducer from the manual pass (T-M-002): the group used to land flush against the map.
  const at = (id: string, i: number, x: number, y: number, w: number, h: number) => node(id, x, y, w, h, { creationIndex: i })
  const nodes: Nodes = {
    map: at('map', 0, 0, 0, 820, 560), guide: at('guide', 1, 1000, 40, 300, 260), c: at('c', 2, 1000, 380, 360, 240),
    d: at('d', 3, 1500, 300, 300, 420), e: at('e', 4, 100, 760, 480, 280), f: at('f', 5, 760, 820, 300, 260),
  }
  const state = { ...scene(nodes), selection: ['guide', 'c', 'd', 'f'] }
  const plan = planLayout(state, resolveScope(state), 'tidy')!
  expect(plan).not.toBeNull()
  const gap = (a: Rect, b: Rect) => Math.max(b.origin.x - (a.origin.x + a.size.width), a.origin.x - (b.origin.x + b.size.width), b.origin.y - (a.origin.y + a.size.height), a.origin.y - (b.origin.y + b.size.height))
  for (const id of ['guide', 'c', 'd', 'f']) {
    expect(plan.nodes[id].origin).not.toStrictEqual(nodes[id].origin)
    for (const still of ['map', 'e']) expect(gap(rectOf(plan.nodes[id]), rectOf(nodes[still]))).toBeGreaterThanOrEqual(12)
  }
})

test('T-U-010 a compacted selection around a locked window keeps 12 units from it and from the windows outside', () => {
  // The second reproducer from the manual pass (T-M-002): Compact on S1, locked S2 and S3.
  const at = (id: string, i: number, x: number, y: number, w: number, h: number, extra: Partial<CanvasNodeState> = {}) => node(id, x, y, w, h, { creationIndex: i, ...extra })
  const nodes: Nodes = {
    s1: at('s1', 0, 0, 0, 420, 280), s2: at('s2', 1, 560, 90, 300, 220, { isPinned: true }), s3: at('s3', 2, 1000, 10, 360, 420),
    s4: at('s4', 3, 120, 520, 480, 300), s5: at('s5', 4, 760, 620, 260, 200), s6: at('s6', 5, 1200, 560, 380, 260),
  }
  const state = { ...scene(nodes, [], { width: 1440, height: 900 }), selection: ['s1', 's2', 's3'] }
  const plan = planLayout(state, resolveScope(state), 'compact')!
  expect(plan).not.toBeNull()
  expect(plan.nodes.s2.origin).toStrictEqual(nodes.s2.origin)
  const gap = (a: Rect, b: Rect) => Math.max(b.origin.x - (a.origin.x + a.size.width), a.origin.x - (b.origin.x + b.size.width), b.origin.y - (a.origin.y + a.size.height), a.origin.y - (b.origin.y + b.size.height))
  for (const id of ['s1', 's3']) {
    expect(plan.nodes[id].origin).not.toStrictEqual(nodes[id].origin)
    for (const still of ['s2', 's4', 's5', 's6']) expect(gap(rectOf(plan.nodes[id]), rectOf(plan.nodes[still] ?? nodes[still]))).toBeGreaterThanOrEqual(12)
  }
})

test('T-U-002 windows side by side at slightly different heights keep their left-to-right order', () => {
  // The scattered row from the manual pass (T-M-001): S3 sits a little higher than S2 but further right.
  const nodes: Nodes = {
    s1: node('s1', 0, 20, 400, 300), s2: node('s2', 500, 30, 400, 300), s3: node('s3', 1000, 0, 400, 300), s4: node('s4', 200, 500, 400, 300),
  }
  for (const mode of ['tidy', 'compact', 'distribute'] as const) {
    const state = scene(nodes)
    const plan = planLayout(state, resolveScope(state), mode)!
    expect(rows(plan, ['s1', 's2', 's3', 's4']).flat(), mode).toStrictEqual(['s1', 's2', 's3', 's4'])
  }
})

test('T-U-002 a row takes windows whose tops are within half a window of its first, and no further', () => {
  // c is 40 below a and 100 tall: within half its own height, so it joins a's row and reads first.
  // b is 160 below a: more than half of either window's 300, so it starts the next row although it is further left.
  const nodes: Nodes = { a: node('a', 600, 0, 400, 300), c: node('c', 0, 40, 300, 100), b: node('b', 0, 160, 400, 300) }
  const state = scene(nodes)
  const plan = planLayout(state, resolveScope(state), 'compact')!
  expect(rows(plan, ['a', 'b', 'c']).flat()).toStrictEqual(['c', 'a', 'b'])
})

test('T-U-002 the row tolerance is half the smaller window, measured from the row\'s first window', () => {
  // Smaller, not larger: q is 120 below p. Half of q's 100 is 50, so q starts a new row; half of p's 400 would join it.
  const tall: Nodes = { p: node('p', 600, 0, 400, 400), q: node('q', 0, 120, 400, 100) }
  const one = planLayout(scene(tall), resolveScope(scene(tall)), 'compact')!
  expect(rows(one, ['p', 'q']).flat()).toStrictEqual(['p', 'q'])
  // First, not last: b joins a's row (40 below); c is 170 below a, beyond half of 300, though only 130 below b.
  const chain: Nodes = { a: node('a', 600, 0, 400, 300), b: node('b', 1100, 40, 300, 300), c: node('c', 0, 170, 400, 300) }
  const two = planLayout(scene(chain), resolveScope(scene(chain)), 'compact')!
  expect(rows(two, ['a', 'b', 'c']).flat()).toStrictEqual(['a', 'b', 'c'])
})
