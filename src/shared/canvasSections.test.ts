import { expect, test } from 'vitest'
import { SECTION_NAME_MAX, isSection, limitSectionName, limitSectionNames, loadScene, nextSectionName, recoverScene, restoreSections, sectionRect } from './canvasSections'
import { rectsOverlap, restingRect } from './canvasGeometry'
import type { CanvasNodeState, CanvasSection } from './types'

const section: CanvasSection = {
  id: 'research',
  name: 'Readings',
  appearance: 'tinted',
  colorKey: 'purple',
  bounds: { x: 0, y: 0, w: 400, h: 400 },
  memberNodeIds: ['book'],
}
const book: CanvasNodeState = {
  id: 'book',
  origin: { x: 50, y: 100 },
  size: { width: 300, height: 200 },
  zOrder: 1,
  creationIndex: 1,
  dockLayout: { type: 'tabs', id: 'tabs', panelIds: ['first'], activeIndex: 0 },
}

test('T-I-005 repairs membership and unknown style keys on load without altering window contents', () => {
  const original = structuredClone(book)
  const damaged = {
    ...section,
    memberNodeIds: ['missing', 'book', 'book'],
    colorKey: 'ultraviolet',
    appearance: '',
  }
  expect(isSection(damaged)).toBe(false)
  expect(restoreSections([null, damaged, section, { ...section, bounds: {} }], { book })).toStrictEqual([
    { ...section, appearance: 'outline', colorKey: 'teal' },
  ])
  expect(restoreSections(undefined, { book })).toStrictEqual([])
  expect(restoreSections([section], { book, other: { ...book, id: 'other' } })).toStrictEqual([])
  expect(book).toStrictEqual(original)
})

import { paddedBounds, moveSection, resizeSection, planMembership, fitTarget } from './canvasSections'
const state = { sections: [section], nodes: { book }, selection: ['book'] }

test('pads new sections by 28/80 and fits by 24/68, including pinned members', () => {
  expect(paddedBounds([book], true)).toStrictEqual({ x: 22, y: 20, w: 356, h: 308 })
  expect(paddedBounds([{ ...book, isPinned: true }])).toStrictEqual({ x: 26, y: 32, w: 348, h: 292 })
  expect(fitTarget(state)).toBeUndefined()
  expect(fitTarget({ ...state, selection: [], activeSectionId: section.id })).toBeUndefined()
  expect(fitTarget({ ...state, zoomSectionId: section.id })).toBe(section)
  expect(fitTarget({ ...state, zoomSectionId: section.id, sections: [{ ...section, memberNodeIds: [] }] })).toBeUndefined()
  expect(fitTarget({ ...state, selection: ['loose', 'book'] })).toBeUndefined()
})
test('a heading drag redirects the whole boundary past an obstacle and carries a pinned member with it', () => {
  const obstacle = { ...book, id: 'b', origin: { x: 500, y: 100 } }
  const result = moveSection({ ...state, nodes: { book, b: obstacle } }, section, { x: 300, y: 0 })!
  expect(result.nodes.book.origin.x).toBe(result.sections[0].bounds.x + 50)
  expect(result.sections[0].bounds.x).toBeLessThanOrEqual(100)
  // A pinned member is locked within the section and moves by the section's delta.
  const pinned = moveSection({ ...state, nodes: { book: { ...book, isPinned: true } } }, section, { x: 100, y: 0 })!
  expect(pinned.sections[0].bounds.x).toBe(section.bounds.x + 100)
  expect(pinned.nodes.book).toStrictEqual({ ...book, isPinned: true, origin: { x: book.origin.x + 100, y: book.origin.y } })
  expect(resizeSection(state, section, 'nw', { x: 500, y: 400 })).toStrictEqual({ x: 26, y: 32, w: 374, h: 368 })
})

test('T-U-012 every corner stops at the padded members and the opposite corner never moves', () => {
  // book sits at (50,100) 300×200 inside (0,0) 400×400; padded extent is (26,32)–(374,324).
  const right = (b: CanvasSection['bounds']) => b.x + b.w, bottom = (b: CanvasSection['bounds']) => b.y + b.h
  const past = { nw: { x: 500, y: 500 }, ne: { x: -500, y: 500 }, sw: { x: 500, y: -500 }, se: { x: -500, y: -500 } }
  const expected = {
    nw: { x: 26, y: 32, w: 374, h: 368 }, ne: { x: 0, y: 32, w: 374, h: 368 },
    sw: { x: 26, y: 0, w: 374, h: 324 }, se: { x: 0, y: 0, w: 374, h: 324 },
  }
  for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
    const b = resizeSection(state, section, corner, past[corner])
    expect(b, corner).toStrictEqual(expected[corner])
    // The diagonal opposite stays exactly where it was.
    if (corner === 'nw') expect([right(b), bottom(b)]).toStrictEqual([400, 400])
    if (corner === 'ne') expect([b.x, bottom(b)]).toStrictEqual([0, 400])
    if (corner === 'sw') expect([right(b), b.y]).toStrictEqual([400, 0])
    if (corner === 'se') expect([b.x, b.y]).toStrictEqual([0, 0])
  }
  // Without members the 200 × 120 minimum applies.
  const empty = { ...section, memberNodeIds: [] }
  expect(resizeSection({ ...state, nodes: {}, sections: [empty] }, empty, 'se', { x: -1000, y: -1000 })).toStrictEqual({ x: 0, y: 0, w: 200, h: 120 })
  // A growth that would cover a bystander is rejected; member origins never change.
  const neighbor = { ...book, id: 'neighbor', origin: { x: 450, y: 100 } }
  const blocked = { ...state, nodes: { book, neighbor } }
  expect(resizeSection(blocked, section, 'se', { x: 100, y: 0 })).toBe(section.bounds)
  expect(blocked.nodes.book.origin).toStrictEqual({ x: 50, y: 100 })
})
test('a member exits without shrinking its section and a blocked join is refused', () => {
  expect(planMembership(state, ['book'], { x: 600, y: 0 }, null)?.sections[0]).toStrictEqual({
    ...section,
    memberNodeIds: [],
  })
  const wide = { ...book, id: 'wide', origin: { x: 1100, y: 0 }, size: { width: 800, height: 300 } }
  const blocker = { ...book, id: 'blocker', origin: { x: 500, y: 0 } }
  expect(
    planMembership({ ...state, nodes: { book, wide, blocker } }, ['wide'], { x: 30, y: 90 }, section.id),
  ).toBeNull()
})

test('keeps each paper key and appearance stable across reordering and repeated loads',()=>{
 const extra:CanvasSection={...section,id:'extra',memberNodeIds:[],bounds:{...section.bounds,x:800},colorKey:'gold',appearance:'outline'}
 const reversed=restoreSections([extra,section],state.nodes)
 expect(restoreSections(reversed.reverse(),state.nodes)).toStrictEqual([section,extra])
})

// Requirement: REQ-012. A shared section shall fit every member, including unselected pins.
test('T-U-014 two selected members resolve all three siblings including the extreme pin',()=>{
 const nodes={book,left:{...book,id:'left',origin:{x:-600,y:200}},pin:{...book,id:'pin',origin:{x:500,y:-200},isPinned:true}}
 const s={...section,memberNodeIds:Object.keys(nodes)}
 expect(fitTarget({...state,nodes,sections:[s],selection:['book','left']})).toBe(s)
 expect(paddedBounds(Object.values(nodes))).toStrictEqual({x:-624,y:-268,w:1448,h:692})
})

test('T-U-018 a repair that cannot grow a section keeps it as it was and lets go only of the member it had to move out', () => {
  const at = (id: string, x: number, y: number, width: number, height: number): CanvasNodeState =>
    ({ id, origin: { x, y }, size: { width, height }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs', id: 't-' + id, panelIds: [id], activeIndex: 0 } }) as CanvasNodeState
  // A one-window section walled in on every side.
  const nodes = {
    a: at('a', 24, 68, 100, 300), b: at('b', 24, 68, 100, 300),
    left: at('left', -200, -100, 190, 500), right: at('right', 160, -100, 190, 500), below: at('below', -200, 420, 550, 100), top: at('top', -200, -260, 550, 150),
  }
  const s: CanvasSection = { id: 's', name: 'Walled', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 148, h: 392 }, memberNodeIds: ['a', 'b'] }
  const { nodes: after, sections } = recoverScene(nodes, [s])
  expect(sections).toStrictEqual([{ ...s, memberNodeIds: ['a'] }])
  expect(restoreSections(sections, after)).toStrictEqual(sections)
  const ids = Object.keys(after)
  ids.forEach((p, i) => ids.slice(i + 1).forEach((q) => {
    const [m, n] = [after[p], after[q]]
    expect(m.origin.x + m.size.width <= n.origin.x || n.origin.x + n.size.width <= m.origin.x || m.origin.y + m.size.height <= n.origin.y || n.origin.y + n.size.height <= m.origin.y).toBe(true)
  }))
})

test('T-U-018 the verifier\'s reproducer: two overlapping members with free space below keep their section, grown to hold both', () => {
  const at = (id: string, x: number, y: number, width: number, height: number): CanvasNodeState =>
    ({ id, origin: { x, y }, size: { width, height }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs', id: 't-' + id, panelIds: [id], activeIndex: 0 } }) as CanvasNodeState
  const nodes = { a: at('a', 24, 68, 300, 200), b: at('b', 24, 68, 300, 200), l: at('l', 348, 0, 300, 300) }
  const s: CanvasSection = { id: 's', name: 'Full', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 348, h: 292 }, memberNodeIds: ['a', 'b'] }
  const { nodes: after, sections } = recoverScene(nodes, [s])
  expect(sections).toHaveLength(1)
  expect(sections[0].memberNodeIds).toStrictEqual(['a', 'b'])
  expect(restoreSections(sections, after)).toStrictEqual(sections)
  expect(after.l).toStrictEqual(nodes.l)
  const [a, b] = [after.a, after.b]
  expect(a.origin.y + 200 <= b.origin.y || b.origin.y + 200 <= a.origin.y || a.origin.x + 300 <= b.origin.x || b.origin.x + 300 <= a.origin.x).toBe(true)
})

test('T-U-018 a window a section that cannot grow lets go of lands clear of its frame, so the section stays valid', () => {
  const at = (id: string, x: number, y: number, width: number, height: number, isPinned = false): CanvasNodeState =>
    ({ id, origin: { x, y }, size: { width, height }, zOrder: 0, creationIndex: 0, isPinned, dockLayout: { type: 'tabs', id: 't-' + id, panelIds: [id], activeIndex: 0 } }) as CanvasNodeState
  // The verifier's reproducer, unlocked: `b` has no room inside, and the section is walled in on the right and below.
  const nodes = { a: at('a', 24, 68, 150, 200, true), b: at('b', 24, 68, 300, 200), right: at('right', 500, -100, 200, 500), below: at('below', -100, 300, 550, 100) }
  const s: CanvasSection = { id: 's', name: 'Walled', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 348, h: 292 }, memberNodeIds: ['a', 'b'] }
  const { nodes: after, sections } = recoverScene(nodes, [s])
  expect(sections).toStrictEqual([{ ...s, memberNodeIds: ['a'] }])
  expect(restoreSections(sections, after)).toStrictEqual(sections)
  expect(rectsOverlap(restingRect(after.b), sectionRect(s))).toBe(false)
})

test('T-U-018 over many seeded scenes, a repair returns only sections a load keeps as they are, drops none, and leaves no loose window overlapping another', () => {
  let seed = 7
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const ri = (a: number, b: number) => Math.floor(a + rnd() * (b - a))
  const at = (id: string, x: number, y: number, width: number, height: number, isPinned: boolean): CanvasNodeState =>
    ({ id, origin: { x, y }, size: { width, height }, zOrder: 0, creationIndex: 0, isPinned, dockLayout: { type: 'tabs', id: 't-' + id, panelIds: [id], activeIndex: 0 } }) as CanvasNodeState
  let repaired = 0
  let released = 0
  for (let iter = 0; iter < 4000; iter++) {
    const nodes: Record<string, CanvasNodeState> = {}
    const sections: CanvasSection[] = []
    let n = 0
    for (let k = ri(1, 4); k > 0; k--) {
      const x = ri(-300, 1200), y = ri(-300, 1200), w = ri(200, 600), h = ri(180, 500)
      const s: CanvasSection = { id: 's' + k, name: 's' + k, colorKey: 'teal', appearance: 'outline', bounds: { x, y, w, h }, memberNodeIds: [] }
      for (let j = ri(1, 4); j > 0; j--) {
        const mw = ri(60, w - 47), mh = ri(60, h - 91), id = 'n' + n++
        nodes[id] = at(id, x + 24 + ri(0, w - 48 - mw + 1), y + 68 + ri(0, h - 92 - mh + 1), mw, mh, rnd() < 0.3)
        s.memberNodeIds.push(id)
      }
      sections.push(s)
    }
    for (let j = ri(0, 5); j > 0; j--) {
      const id = 'l' + j, r = at(id, ri(-500, 1700), ri(-500, 1700), ri(80, 500), ri(80, 400), rnd() < 0.3)
      if (!sections.some((s) => rectsOverlap(sectionRect(s), restingRect(r)))) nodes[id] = r
    }
    if (restoreSections(sections, nodes).length !== sections.length) continue
    const result = recoverScene(nodes, sections)
    if (result.nodes === nodes) continue
    repaired++
    if (result.sections.some((s, i) => s.memberNodeIds.length < sections[i].memberNodeIds.length)) released++
    expect(result.sections.map((s) => s.id)).toStrictEqual(sections.map((s) => s.id))
    expect(restoreSections(result.sections, result.nodes)).toStrictEqual(result.sections)
    const all = Object.values(result.nodes)
    all.forEach((p, i) => all.slice(i + 1).forEach((q) => {
      if (!(p.isPinned && q.isPinned)) expect(rectsOverlap(restingRect(p), restingRect(q))).toBe(false)
    }))
  }
  // The scenes reach both outcomes: grown sections and sections that had to let a window go.
  expect(repaired).toBeGreaterThan(1000)
  expect(released).toBeGreaterThan(20)
})

test('T-I-005 a bad record listed before a valid section never takes its window, its space or its id', () => {
  const at = (id: string, x: number, y: number, width: number, height: number): CanvasNodeState =>
    ({ id, origin: { x, y }, size: { width, height }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs', id: 't-' + id, panelIds: [id], activeIndex: 0 } }) as CanvasNodeState
  const nodes = { m: at('m', 24, 68, 300, 200) }
  const valid: CanvasSection = { id: 'b', name: 'Valid', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 348, h: 292 }, memberNodeIds: ['m'] }
  // A stale record claiming the window from far away, and one lying over the section.
  const claim = { id: 'a', name: 'Stale', colorKey: 'teal', appearance: 'outline', bounds: { x: 2000, y: 0, w: 300, h: 300 }, memberNodeIds: ['m'] }
  const cover = { ...claim, bounds: { x: 100, y: 100, w: 300, h: 300 }, memberNodeIds: [] }
  for (const list of [[claim, valid], [cover, valid]]) {
    const scene = loadScene(nodes, list)
    expect(scene.sections).toStrictEqual([valid])
    expect(scene.nodes.m).toBe(nodes.m)
  }
  // With an overlap to repair elsewhere, the valid section still keeps its window and place.
  const busy = { ...nodes, x: at('x', 3000, 0, 100, 100), y: at('y', 3000, 0, 100, 100) }
  const repaired = loadScene(busy, [claim, valid])
  expect(repaired.moved).toBe(true)
  expect(repaired.sections).toStrictEqual([valid])
  expect(repaired.nodes.m).toBe(busy.m)
})

test('T-I-005 over many seeded files with bad records mixed in, a load keeps every section a plain load keeps, and exactly those when no window has to move', () => {
  let seed = 3
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const ri = (a: number, b: number) => Math.floor(a + rnd() * (b - a))
  const at = (id: string, x: number, y: number, width: number, height: number): CanvasNodeState =>
    ({ id, origin: { x, y }, size: { width, height }, zOrder: 0, creationIndex: 0, isPinned: rnd() < 0.15, dockLayout: { type: 'tabs', id: 't-' + id, panelIds: [id], activeIndex: 0 } }) as CanvasNodeState
  let quiet = 0
  let busy = 0
  for (let iter = 0; iter < 3000; iter++) {
    const nodes: Record<string, CanvasNodeState> = {}
    for (let i = ri(2, 9); i > 0; i--) nodes['n' + i] = at('n' + i, ri(0, 2000), ri(0, 1500), ri(80, 400), ri(80, 300))
    const records: unknown[] = []
    for (let k = ri(1, 5); k > 0; k--) {
      const ids = Object.keys(nodes).filter(() => rnd() < 0.35)
      let bounds
      if (ids.length && rnd() < 0.7) {
        const rs = ids.map((id) => restingRect(nodes[id]))
        const x = Math.min(...rs.map((r) => r.origin.x)) - 24, y = Math.min(...rs.map((r) => r.origin.y)) - 68
        bounds = { x, y, w: Math.max(...rs.map((r) => r.origin.x + r.size.width)) + 24 - x, h: Math.max(...rs.map((r) => r.origin.y + r.size.height)) + 24 - y }
      } else bounds = { x: ri(0, 2000), y: ri(0, 1500), w: ri(200, 800), h: ri(150, 600) }
      records.push(rnd() < 0.1 ? null : { id: rnd() < 0.1 ? 's0' : 's' + k, name: 'S' + k, colorKey: rnd() < 0.1 ? 'magenta' : 'teal', appearance: 'outline', bounds, memberNodeIds: ids })
    }
    const plain = restoreSections(records, nodes)
    const scene = loadScene(nodes, records)
    if (!scene.moved) {
      quiet++
      expect(scene.sections).toStrictEqual(plain)
    } else {
      busy++
      expect(scene.sections.map((s) => s.id)).toStrictEqual(expect.arrayContaining(plain.map((s) => s.id)))
      expect(restoreSections(scene.sections, scene.nodes)).toStrictEqual(scene.sections)
      // A window moves only for an overlap or for a section that is kept: when the plain
      // sections alone need no repair, the load kept a section the plain load would not.
      if (recoverScene(nodes, plain).nodes === nodes) expect(scene.sections.length).toBeGreaterThan(plain.length)
    }
  }
  expect(quiet).toBeGreaterThan(300)
  expect(busy).toBeGreaterThan(300)
})

test('T-I-005 a stale record that no repair can make valid moves no window: it is discarded and the windows stay where they are', () => {
  const at = (id: string, x: number, y: number, isPinned = false): CanvasNodeState =>
    ({ id, origin: { x, y }, size: { width: 100, height: 100 }, zOrder: 0, creationIndex: 0, isPinned, dockLayout: { type: 'tabs', id: 't-' + id, panelIds: [id], activeIndex: 0 } }) as CanvasNodeState
  // The verifier's reproducer: a locked window and a loose one under an empty stale record.
  // The locked window can never leave it, so the record can never be valid.
  const nodes = { p: at('p', 100, 100, true), w: at('w', 300, 100) }
  const stale = { id: 's', name: 'Stale', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 500, h: 300 }, memberNodeIds: [] }
  expect(loadScene(nodes, [stale])).toStrictEqual({ nodes, sections: [], moved: false })
  // With a real overlap elsewhere, only that is repaired: the loose window under the record stays.
  const busy = { ...nodes, x: at('x', 3000, 0), y: at('y', 3000, 0) }
  const scene = loadScene(busy, [stale])
  expect(scene.moved).toBe(true)
  expect(scene.sections).toStrictEqual([])
  expect(scene.nodes.w).toBe(busy.w)
  expect(scene.nodes.p).toBe(busy.p)
})

test('T-U-012 either section can close a fractional gap until their edges touch', () => {
  const lower = { ...section, bounds: { ...section.bounds, x: 0.25, y: 2061.5 } }
  const upper = { ...section, id: 'upper', bounds: { ...section.bounds, y: -400.25 }, memberNodeIds: [] }
  const scene = { sections: [upper, lower], nodes: { book: { ...book, origin: { x: 50.25, y: 2161.5 } } } }
  const up = moveSection(scene, lower, { x: -10 / 0.3, y: -2061.75 })!
  expect(up.sections[1].bounds.y).toBe(-0.25)
  expect(up.nodes.book.origin.y).toBe(99.75)
  expect(up.nodes.book.origin.x).toBeCloseTo(50.25 - 10 / 0.3)
  expect(restoreSections(up.sections, up.nodes)).toStrictEqual(up.sections)
  const down = moveSection(scene, upper, { x: 0, y: 2061.75 })!
  expect(down.sections[0].bounds.y).toBe(1661.5)
  expect(restoreSections(down.sections, down.nodes)).toStrictEqual(down.sections)
})

test('T-U-020 a name is cut to 60 characters as a person counts them, never splitting one', () => {
  expect(SECTION_NAME_MAX).toBe(60)
  const sixty = 'a'.repeat(60)
  expect(limitSectionName(sixty)).toBe(sixty)
  expect(limitSectionName(sixty + 'b')).toBe(sixty)
  expect(limitSectionName('Short')).toBe('Short')
  expect(limitSectionName('')).toBe('')
  // A family emoji is seven code units long but one character: 60 of them stay whole.
  const family = '👨‍👩‍👧'
  expect(limitSectionName(family.repeat(61))).toBe(family.repeat(60))
  // An accented letter written as a letter plus a combining mark is one character.
  const accent = 'e\u0301'
  expect(limitSectionName(accent.repeat(70))).toBe(accent.repeat(60))
  // A cut that ends on a space drops it, so the title never ends in a blank.
  expect(limitSectionName('a'.repeat(59) + ' bcd')).toBe('a'.repeat(59))
})

test('T-U-020 a load cuts a saved name longer than 60 characters and leaves every other name and record alone', () => {
  const long = { ...section, name: 'Quarterly planning, research notes and everything else we found useful' }
  const [restored] = restoreSections([long], { book })
  expect(restored.name).toBe(limitSectionName(long.name))
  expect([...restored.name]).toHaveLength(60)
  expect(restored).toMatchObject({ id: 'research', bounds: section.bounds, memberNodeIds: ['book'] })
  expect(restoreSections([section], { book })[0]).toStrictEqual(section)
  // Records too damaged to read are still skipped, not thrown on.
  expect(restoreSections([null, 7, { ...long, name: 5 }], { book })).toStrictEqual([])
  const kept = [section]
  expect(limitSectionNames(kept)[0]).toBe(section)
})

test('T-U-020 in the name field, typing into a full name adds nothing wherever the caret is, and a paste is cut to 60', () => {
  const full = 'b'.repeat(60)
  // A character typed at the start, the middle or the end of a full name is refused whole.
  expect(nextSectionName(full, 'x' + full)).toBe(full)
  expect(nextSectionName(full, 'b'.repeat(30) + 'x' + 'b'.repeat(30))).toBe(full)
  expect(nextSectionName(full, full + 'x')).toBe(full)
  // Deleting from a full name works as usual.
  expect(nextSectionName(full, full.slice(1))).toBe(full.slice(1))
  // A paste into a shorter name keeps the first 60 characters.
  expect(nextSectionName('Plan', 'Plan' + 'c'.repeat(80))).toBe('Plan' + 'c'.repeat(56))
  // Within the limit nothing changes.
  expect(nextSectionName('Pla', 'Plan')).toBe('Plan')
})

test('T-U-022 carries a tightly fitted window through fractional drags without changing padding or sizes', () => {
  const fitted = { ...book, origin: { x: 400, y: 225 / 7 } }
  const bounds = paddedBounds([fitted])
  let scene = { nodes: { book: fitted }, sections: [{ ...section, bounds }] }
  const shifts = [{ x: 0, y: -77 / 0.3 }, { x: -32 / 0.7, y: 0 }, { x: 32 / 0.7, y: 0 }, { x: 0, y: 77 / 0.3 }]
  for (let round = 0; round < 20; round++) {
    for (const delta of shifts) {
      const next = moveSection(scene, scene.sections[0], delta)!
      const moved = next.nodes.book
      const frame = next.sections[0].bounds
      expect(restoreSections(next.sections, next.nodes)).toStrictEqual(next.sections)
      expect(moved.origin.x - frame.x).toBeCloseTo(24, 10)
      expect(moved.origin.y - frame.y).toBeCloseTo(68, 10)
      expect(moved.size).toStrictEqual(book.size)
      expect(frame).toMatchObject({ w: bounds.w, h: bounds.h })
      scene = { nodes: { book: moved }, sections: next.sections }
    }
  }
  expect(scene.nodes.book.origin.y).toBeCloseTo(fitted.origin.y, 10)
})

test.each([[1, 0], [-1, 0], [0, 1], [0, -1]])('T-U-022 distinguishes rounding from a real padding violation along %i,%i', (dx, dy) => {
  const frame = { ...section, bounds: paddedBounds([book]) }
  const check = (d: number) => restoreSections([frame], {
    book: { ...book, origin: { x: 50 + dx * d, y: 100 + dy * d } },
  })
  expect(check(1e-12)).toStrictEqual([frame])
  expect(check(1e-6)).toStrictEqual([])
  const other = { ...book, id: 'other', origin: { x: 374 - 1e-9, y: 100 } }
  expect(restoreSections([frame], { book, other })).toStrictEqual([])
})
