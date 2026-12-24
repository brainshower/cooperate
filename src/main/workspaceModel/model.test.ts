// T-U-23.2.18 (Always-On Server REQ-019 AC3, AC6): the layout model applies
// intents in order with sequence numbers; per-screen view state (zoom, view
// position, dock zone sizes) is never in an intent, so it never reaches the
// shared model or another screen.
import { describe, expect, it, test } from 'vitest'
import { applyLayoutIntents, diffLayouts, isLayoutIntent, REPAIR_ORIGIN, type LayoutIntent } from '../../shared/layoutIntents'
import type { CanvasNodeState, ProjectWorkspaceFile } from '../../shared/types'
import { limitSectionName, loadScene, restoreSections } from '../../shared/canvasSections'
import { createLayoutModel, type LayoutChange } from './model'

const FOLDER = '/tmp/model-folder'

function node(id: string, panelId: string, x = 0, y = 0, width = 400): CanvasNodeState {
  return { id, origin: { x, y }, size: { width, height: 300 }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs', id: `${id}-tabs`, panelIds: [panelId], activeIndex: 0 } }
}

function layout(): ProjectWorkspaceFile {
  return {
    version: 1, name: 'Work', color: '',
    dockState: { zones: {
      left: { position: 'left', visible: false, size: 260, layout: null },
      right: { position: 'right', visible: false, size: 320, layout: null },
      bottom: { position: 'bottom', visible: false, size: 240, layout: null },
      center: { position: 'center', visible: true, size: 0, layout: { type: 'tabs', id: 'c', panelIds: ['canvas'], activeIndex: 0 } },
    } },
    panels: { canvas: { type: 'canvas', title: 'Canvas' }, term: { type: 'terminal', title: 'Terminal' } },
    canvases: { canvas: { id: 'canvas', zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, canvasNodes: { n1: node('n1', 'term') } } },
  }
}

/** A store that keeps the file in memory, one change at a time. */
function memoryStore(initial: ProjectWorkspaceFile | null) {
  let file = initial ? structuredClone(initial) : null
  let writes = 0
  let queue: Promise<unknown> = Promise.resolve()
  return {
    get file() { return file },
    get writes() { return writes },
    update(_folder: string, change: (current: ProjectWorkspaceFile | null) => ProjectWorkspaceFile | null) {
      const step = queue.then(() => {
        const next = change(file ? structuredClone(file) : null)
        if (next) { file = next; writes += 1 }
      })
      queue = step
      return step
    },
  }
}

describe('T-U-23.2.18 — layout intents and the model', () => {
  it('turns open, move, resize and close into intents keyed by what they change', () => {
    const before = layout()
    const opened = structuredClone(before)
    opened.panels!.ed = { type: 'editor', title: 'notes.md', filePath: 'notes.md' }
    opened.canvases!.canvas.canvasNodes.n2 = node('n2', 'ed', 500)
    expect(diffLayouts(before, opened).map(i => i.op)).toStrictEqual(['panel.put', 'node.put'])

    const moved = structuredClone(opened)
    moved.canvases!.canvas.canvasNodes.n2.origin = { x: 900, y: 40 }
    moved.canvases!.canvas.canvasNodes.n2.size.width = 640
    const move = diffLayouts(opened, moved)
    expect(move).toStrictEqual([{ op: 'node.put', canvasId: 'canvas', node: moved.canvases!.canvas.canvasNodes.n2 }])

    const closed = structuredClone(moved)
    delete closed.panels!.ed
    delete closed.canvases!.canvas.canvasNodes.n2
    expect(diffLayouts(moved, closed)).toStrictEqual([
      { op: 'node.remove', canvasId: 'canvas', nodeId: 'n2' },
      { op: 'panel.remove', panelId: 'ed' },
    ])
    // Applying the intents gives the same shared layout back.
    expect(applyLayoutIntents(before, [...diffLayouts(before, opened), ...move, ...diffLayouts(moved, closed)])).toStrictEqual(closed)
  })

  it('carries a rename as a panel field change', () => {
    const before = layout()
    const renamed = structuredClone(before)
    renamed.panels!.term = { ...renamed.panels!.term, title: 'Build', name: 'build' }
    expect(diffLayouts(before, renamed)).toStrictEqual([{ op: 'panel.put', panelId: 'term', ref: renamed.panels!.term }])
  })

  it('never carries zoom, view position or dock zone sizes (AC3)', () => {
    const before = layout()
    const looked = structuredClone(before)
    looked.canvases!.canvas.zoomLevel = 2.5
    looked.canvases!.canvas.viewportOffset = { x: -800, y: 120 }
    looked.dockState!.zones.left.size = 410
    expect(diffLayouts(before, looked)).toStrictEqual([])

    // Another screen's change applied here keeps this screen's own view.
    const elsewhere = structuredClone(before)
    elsewhere.canvases!.canvas.canvasNodes.n1.origin = { x: 70, y: 70 }
    elsewhere.canvases!.canvas.zoomLevel = 0.4
    const here = applyLayoutIntents(looked, diffLayouts(before, elsewhere))
    expect(here.canvases!.canvas.zoomLevel).toBe(2.5)
    expect(here.canvases!.canvas.viewportOffset).toStrictEqual({ x: -800, y: 120 })
    expect(here.dockState!.zones.left.size).toBe(410)
    expect(here.canvases!.canvas.canvasNodes.n1.origin).toStrictEqual({ x: 70, y: 70 })
  })

  it('ignores the generated ids of a tab stack: the same panels compare equal', () => {
    const before = layout()
    const same = structuredClone(before)
    same.canvases!.canvas.canvasNodes.n1.dockLayout = { type: 'tabs', id: 'other-id', panelIds: ['term'], activeIndex: 0 }
    same.canvases!.canvas.canvasNodes.n1.animationState = 'idle'
    expect(diffLayouts(before, same)).toStrictEqual([])
  })

  it('numbers intents in order and saves them; every view gets each change once (AC6)', async () => {
    const store = memoryStore(layout())
    const model = createLayoutModel(store)
    const seen: LayoutChange[] = []
    model.subscribe(change => seen.push(change))
    const first = model.apply(FOLDER, [{ op: 'panel.put', panelId: 'ed', ref: { type: 'editor', title: 'a' } }], 'screen:1:v')
    const second = model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: node('n2', 'ed', 600) }], 'window:w')
    await expect(Promise.all([first, second])).resolves.toStrictEqual([1, 2])
    expect(seen.map(change => [change.seq, change.origin])).toStrictEqual([[1, 'screen:1:v'], [2, 'window:w']])
    expect(store.file!.panels!.ed.title).toBe('a')
    expect(store.file!.canvases!.canvas.canvasNodes.n2.origin.x).toBe(600)
    await expect(model.snapshot(FOLDER)).resolves.toStrictEqual({ layout: store.file, seq: 2 })
    // Nothing to apply: no number spent, nothing written.
    await expect(model.apply(FOLDER, [], 'window:w')).resolves.toBe(2)
    expect(store.writes).toBe(2)
  })

  it('two screens changing different panels keep both changes (no last save wins, BUG-9)', async () => {
    const start = layout()
    start.panels!.ed = { type: 'editor', title: 'notes' }
    start.canvases!.canvas.canvasNodes.n2 = node('n2', 'ed', 500)
    const store = memoryStore(start)
    const model = createLayoutModel(store)
    // Each screen diffs against the same, now stale, base.
    const laptop = structuredClone(start)
    laptop.canvases!.canvas.canvasNodes.n1.origin = { x: 11, y: 11 }
    const home = structuredClone(start)
    home.panels!.ed.title = 'renamed at home'
    await model.apply(FOLDER, diffLayouts(start, laptop), 'screen:1:a')
    await model.apply(FOLDER, diffLayouts(start, home), 'window:b')
    expect(store.file!.canvases!.canvas.canvasNodes.n1.origin).toStrictEqual({ x: 11, y: 11 })
    expect(store.file!.panels!.ed.title).toBe('renamed at home')
  })

  it('the same node changed by two screens: the later intent wins', async () => {
    const store = memoryStore(layout())
    const model = createLayoutModel(store)
    await model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: node('n1', 'term', 1, 1) }], 'screen:1:a')
    await model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: node('n1', 'term', 2, 2) }], 'window:b')
    expect(store.file!.canvases!.canvas.canvasNodes.n1.origin).toStrictEqual({ x: 2, y: 2 })
  })

  it('main\'s own change goes out as intents with the server as its origin', async () => {
    const store = memoryStore(layout())
    const model = createLayoutModel(store)
    const seen: LayoutChange[] = []
    model.subscribe(change => seen.push(change))
    await model.change(FOLDER, current => {
      const next = structuredClone(current!)
      delete next.panels!.term
      delete next.canvases!.canvas.canvasNodes.n1
      return next
    })
    expect(seen).toStrictEqual([{ folder: FOLDER, seq: 1, origin: 'server', intents: [
      { op: 'node.remove', canvasId: 'canvas', nodeId: 'n1' },
      { op: 'panel.remove', panelId: 'term' },
    ] }])
    // A change that changes nothing spends no number.
    await model.change(FOLDER, current => current)
    expect(seen).toHaveLength(1)
  })

  it('an intent about something already gone does nothing; applying one twice is the same as once', () => {
    const before = layout()
    const twice = applyLayoutIntents(before, [
      { op: 'node.remove', canvasId: 'gone', nodeId: 'x' },
      { op: 'panel.remove', panelId: 'never' },
      { op: 'node.put', canvasId: 'canvas', node: node('n1', 'term', 5, 5) },
      { op: 'node.put', canvasId: 'canvas', node: node('n1', 'term', 5, 5) },
    ])
    expect(twice.canvases!.canvas.canvasNodes.n1.origin).toStrictEqual({ x: 5, y: 5 })
    expect(Object.keys(twice.panels!)).toStrictEqual(['canvas', 'term'])
  })

  it('refuses malformed intents', () => {
    const bad: unknown[] = [
      null, {}, { op: 'panel.put', panelId: 'p' }, { op: 'panel.put', panelId: '', ref: { type: 'editor', title: '' } },
      { op: 'node.put', canvasId: 'c', node: { id: 'n' } }, { op: 'meta.set', name: 1, color: '' }, { op: 'drop.table' },
    ]
    for (const value of bad) expect(isLayoutIntent(value)).toBe(false)
    const good: LayoutIntent[] = [{ op: 'panel.remove', panelId: 'p' }, { op: 'node.put', canvasId: 'c', node: node('n', 'p') }]
    for (const value of good) expect(isLayoutIntent(value)).toBe(true)
  })

  it('a screen\'s first layout is taken only while nothing is saved: two screens giving one together never merge', async () => {
    const store = memoryStore(null)
    const model = createLayoutModel(store)
    const seen: LayoutChange[] = []
    model.subscribe(change => seen.push(change))
    const first = diffLayouts(null, layout())
    const other = { ...layout(), panels: { canvas2: { type: 'canvas' as const, title: 'Other' } } }
    const [a, b] = await Promise.all([
      model.apply(FOLDER, first, 'screen:1:a', { onlyIfEmpty: true }),
      model.apply(FOLDER, diffLayouts(null, other), 'screen:2:b', { onlyIfEmpty: true }),
    ])
    expect(a).toBe(1)
    // The second is refused: it shows the first's instead.
    expect(b).toBeNull()
    expect(Object.keys(store.file!.panels!)).toStrictEqual(['canvas', 'term'])
    expect(seen.map(change => change.origin)).toStrictEqual(['screen:1:a'])
    expect(store.writes).toBe(1)
  })

  it('a new workspace\'s file, its name and no layout, is nothing saved: the first layout is taken and the snapshot has none (GAP-030)', async () => {
    const made: ProjectWorkspaceFile = { version: 1, name: 'Work', color: '' }
    const store = memoryStore(made)
    const model = createLayoutModel(store)
    // A joining screen asking before the server window gave its layout: nothing saved, so it waits.
    expect((await model.snapshot(FOLDER)).layout).toBeNull()
    // The server window's first layout is taken, and its canvas is the model's.
    await expect(model.apply(FOLDER, diffLayouts(null, layout()), 'window:server', { onlyIfEmpty: true })).resolves.toBe(1)
    expect(Object.keys(store.file!.canvases!)).toStrictEqual(['canvas'])
    expect((await model.snapshot(FOLDER)).layout?.canvases?.canvas).toBeDefined()
    // Once a layout is saved, a second first layout is refused as before.
    await expect(model.apply(FOLDER, diffLayouts(null, layout()), 'screen:2:b', { onlyIfEmpty: true })).resolves.toBeNull()
  })
})

describe('shared section geometry', () => {
  const section = {
    id: 'research', name: 'Research', memberNodeIds: ['n1'],
    bounds: { x: -24, y: -68, w: 448, h: 392 },
    appearance: 'outline' as const, colorKey: 'purple' as const,
  }

  it('T-I-007 publishes related node and section changes once and retains local cameras', async () => {
    const initial = layout()
    const model = createLayoutModel(memoryStore(initial))
    const changes: LayoutChange[] = []
    model.subscribe(c => changes.push(c))
    const next = structuredClone(initial)
    next.canvases!.canvas.canvasNodes.n1.origin.x = 100
    next.canvases!.canvas.sections = [{ ...section, bounds: { ...section.bounds, x: 76 } }]
    const intents = diffLayouts(initial, next)
    expect(intents.map(i => i.op)).toStrictEqual(['sections.set', 'node.put'])
    await expect(model.apply(FOLDER, intents, 'screen:a', { baseSeq: 0 })).resolves.toBe(1)
    expect(changes).toHaveLength(1)
    const peer = structuredClone(initial)
    peer.canvases!.canvas.zoomLevel = 1.75
    const applied = applyLayoutIntents(peer, changes[0].intents)
    expect(applied.canvases!.canvas.sections).toStrictEqual(next.canvases!.canvas.sections)
    expect(applied.canvases!.canvas.zoomLevel).toBe(1.75)
    expect(diffLayouts(applied, next)).toStrictEqual([])
    await expect(model.apply(FOLDER, [{ op: 'sections.set', canvasId: 'canvas', sections: [] }], 'screen:b', { baseSeq: 1 })).resolves.toBe(2)
    expect((await model.snapshot(FOLDER)).layout?.canvases?.canvas.sections).toStrictEqual([])
  })

  it('T-I-014 a section name over 60 characters from another screen is saved, passed on and applied cut to 60 on every screen', async () => {
    const initial = layout()
    initial.canvases!.canvas.sections = [section]
    const store = memoryStore(initial)
    const model = createLayoutModel(store)
    const changes: LayoutChange[] = []
    model.subscribe(c => changes.push(c))
    const long = 'Research '.repeat(9) + 'and the notes that came after it'
    const renamed = { ...section, name: long }
    await expect(model.apply(FOLDER, [{ op: 'sections.set', canvasId: 'canvas', sections: [renamed] }], 'screen:b', { baseSeq: 0 })).resolves.toBe(1)
    const cut = limitSectionName(long)
    expect([...cut]).toHaveLength(60)
    // Saved cut, so a later load reads the same name.
    expect((await model.snapshot(FOLDER)).layout?.canvases?.canvas.sections).toStrictEqual([{ ...section, name: cut }])
    expect(store.writes).toBe(1)
    // Each other screen applies the change it is sent and shows the same, cut name.
    const peer = applyLayoutIntents(structuredClone(initial), changes[0].intents)
    expect(peer.canvases!.canvas.sections).toStrictEqual([{ ...section, name: cut }])
    // A name already within the limit passes through untouched.
    await expect(model.apply(FOLDER, [{ op: 'sections.set', canvasId: 'canvas', sections: [{ ...section, name: 'Field notes' }] }], 'screen:b', { baseSeq: 1 })).resolves.toBe(2)
    expect((await model.snapshot(FOLDER)).layout?.canvases?.canvas.sections?.[0].name).toBe('Field notes')
  })

  it('T-I-006 rejects malformed, stale and incompatible writes without spending a sequence', async () => {
    const initial = layout()
    initial.canvases!.canvas.sections = [section]
    const store = memoryStore(initial)
    const model = createLayoutModel(store)
    const apply = (sections: typeof section[], baseSeq?: number) => model.apply(FOLDER,
      [{ op: 'sections.set', canvasId: 'canvas', sections }], 'screen:b', { baseSeq })
    await expect(apply([])).resolves.toBeNull()
    await expect(apply([], 2)).resolves.toBeNull()
    await expect(apply([{ ...section, memberNodeIds: ['missing'] }], 0)).resolves.toBeNull()
    await expect(apply([{ ...section, name: ' ' }], 0)).resolves.toBeNull()
    await expect(apply([section, section], 0)).resolves.toBeNull()
    await expect(model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: node('n1', 'term', 1) }], 'old')).resolves.toBeNull()
    expect(store.writes).toBe(0)
    await expect(model.snapshot(FOLDER)).resolves.toStrictEqual({ layout: initial, seq: 0 })
  })

  it('T-I-006 accepts a section translation that carries a locked member and refuses a locked window moved on its own', async () => {
    const initial = layout()
    initial.canvases!.canvas.canvasNodes.n1.isPinned = true
    initial.canvases!.canvas.sections = [section]
    const store = memoryStore(initial)
    const model = createLayoutModel(store)
    const move = (dx: number, sectionDx: number, baseSeq: number) => model.apply(FOLDER, [
      { op: 'node.put', canvasId: 'canvas', node: { ...node('n1', 'term', dx), isPinned: true } },
      { op: 'sections.set', canvasId: 'canvas', sections: [{ ...section, bounds: { ...section.bounds, x: section.bounds.x + sectionDx } }] },
    ], 'screen:b', { baseSeq })
    // Alone, or by a different delta than its section: refused, no sequence spent.
    await expect(model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: { ...node('n1', 'term', 50), isPinned: true } }], 'screen:b', { baseSeq: 0 })).resolves.toBeNull()
    await expect(move(600, 500, 0)).resolves.toBeNull()
    expect(store.writes).toBe(0)
    // With its whole section, by the section's own delta: accepted, still locked.
    await expect(move(600, 600, 0)).resolves.toBe(1)
    expect(store.file?.canvases?.canvas.canvasNodes.n1).toMatchObject({ isPinned: true, origin: { x: 600, y: 0 } })
    expect(store.file?.canvases?.canvas.sections?.[0].bounds.x).toBe(section.bounds.x + 600)
  })

  it('T-I-006 allows fractional translation of a pin only with its section and only by the same distance', async () => {
    const initial = layout()
    const x = 1 / 7
    const pin = { ...node('n1', 'term', x + 100), isPinned: true }
    const bounds = { ...section.bounds, x, w: 600 }
    initial.canvases!.canvas.canvasNodes.n1 = pin
    initial.canvases!.canvas.sections = [{ ...section, bounds }]
    const store = memoryStore(initial)
    const model = createLayoutModel(store)
    const move = (frameX: number, memberX: number) => model.apply(FOLDER, [
      { op: 'node.put', canvasId: 'canvas', node: { ...pin, origin: { x: memberX, y: 0 } } },
      { op: 'sections.set', canvasId: 'canvas', sections: [{ ...section, bounds: { ...bounds, x: frameX } }] },
    ], 'screen:b', { baseSeq: 0 })
    const target = x + 77 / 0.3
    const carried = pin.origin.x + (target - x)
    expect(carried - pin.origin.x).not.toBe(target - x)
    await expect(move(x, pin.origin.x + 1e-12)).resolves.toBeNull()
    await expect(move(target, carried + 1e-6)).resolves.toBeNull()
    await expect(move(target, carried)).resolves.toBe(1)
    expect(store.writes).toBe(1)
  })

  it('T-U-007 the server repairs overlapping windows without dropping a valid section', async () => {
    const initial = layout()
    const canvas = initial.canvases!.canvas
    // The review's reproducer: two coincident loose windows directly below a valid
    // one-member section; the nearest clear spot for the second is inside the section.
    const small = (id: string, x: number, y: number) => ({ ...node(id, 'term', x, y, 100), size: { width: 100, height: 100 } })
    canvas.canvasNodes.n1 = small('n1', 24, -300)
    canvas.canvasNodes.a = small('a', 0, 0)
    canvas.canvasNodes.b = small('b', 0, 0)
    const above = { ...section, bounds: { x: 0, y: -368, w: 300, h: 360 } }
    canvas.sections = [above]
    const model = createLayoutModel(memoryStore(initial))
    const repaired = (await model.snapshot(FOLDER)).layout!.canvases!.canvas
    expect(repaired.sections).toStrictEqual([above])
    expect(repaired.canvasNodes.n1).toStrictEqual(canvas.canvasNodes.n1)
    const moved = [repaired.canvasNodes.a, repaired.canvasNodes.b].find(n => n.origin.x !== 0 || n.origin.y !== 0)!
    // The moved window is clear of the section's 300 × 360 box at (0,-368).
    expect(moved.origin.x >= 300 || moved.origin.y >= -8 || moved.origin.x + 100 <= 0 || moved.origin.y + 100 <= -368).toBe(true)
  })

  it('T-U-018 the server grows a full section to hold a member its repair moved, and saves it', async () => {
    const initial = layout()
    const canvas = initial.canvases!.canvas
    // Two coincident members fill a one-window section: the second has no room
    // inside, so the repair moves it down and the section must grow with it.
    const tall = (id: string) => ({ ...node(id, 'term', 24, 68, 100) })
    delete canvas.canvasNodes.n1
    canvas.canvasNodes.a = tall('a')
    canvas.canvasNodes.b = tall('b')
    const full = { ...section, memberNodeIds: ['a', 'b'], bounds: { x: 0, y: 0, w: 148, h: 392 } }
    canvas.sections = [full]
    const store = memoryStore(initial)
    const model = createLayoutModel(store)
    const seen: LayoutChange[] = []
    model.subscribe(change => seen.push(change))
    const repaired = (await model.snapshot(FOLDER)).layout!.canvases!.canvas
    // Published as the server's repair, so every screen says so.
    expect(seen.map(c => c.origin)).toStrictEqual([REPAIR_ORIGIN])
    const [grown] = repaired.sections!
    expect(grown.memberNodeIds).toStrictEqual(['a', 'b'])
    expect(grown.bounds.h).toBeGreaterThan(392)
    // Still a valid section around both members, and that is what was saved.
    expect(restoreSections(repaired.sections, repaired.canvasNodes)).toStrictEqual(repaired.sections)
    expect(store.file?.canvases?.canvas.sections).toStrictEqual(repaired.sections)
    const [a, b] = [repaired.canvasNodes.a, repaired.canvasNodes.b]
    expect(a.origin.y + 300 <= b.origin.y || b.origin.y + 300 <= a.origin.y).toBe(true)
  })

  it('T-U-018 a section the server cannot grow is saved valid, the window it lets go of is clear of it, and later edits are accepted', async () => {
    const initial = layout()
    const canvas = initial.canvases!.canvas
    const at = (id: string, x: number, y: number, width: number, height: number) => ({ ...node(id, 'term', x, y, width), size: { width, height } })
    delete canvas.canvasNodes.n1
    // The verifier's reproducer: `b` has no room inside, and the section is walled in on the right and below.
    canvas.canvasNodes = { a: { ...at('a', 24, 68, 150, 200), isPinned: true }, b: at('b', 24, 68, 300, 200), right: at('right', 500, -100, 200, 500), below: at('below', -100, 300, 550, 100), far: at('far', 3000, 3000, 200, 200) }
    const walled = { ...section, memberNodeIds: ['a', 'b'], bounds: { x: 0, y: 0, w: 348, h: 292 } }
    canvas.sections = [walled]
    const store = memoryStore(initial)
    const model = createLayoutModel(store)
    const snap = await model.snapshot(FOLDER)
    expect(snap.repaired).toBe(true)
    const saved = store.file!.canvases!.canvas
    expect(saved.sections).toStrictEqual([{ ...walled, memberNodeIds: ['a'] }])
    expect(restoreSections(saved.sections, saved.canvasNodes)).toStrictEqual(saved.sections)
    const b = saved.canvasNodes.b
    expect(b.origin.x >= 348 || b.origin.y >= 292 || b.origin.x + 300 <= 0 || b.origin.y + 200 <= 0).toBe(true)
    // An unrelated move afterwards is accepted: the saved layout passes the model's own check.
    await expect(model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: { ...saved.canvasNodes.far, origin: { x: 3400, y: 3000 } } }], 'screen:b', { baseSeq: snap.seq })).resolves.toBe(snap.seq + 1)
    // Asked again, nothing more is repaired.
    expect((await model.snapshot(FOLDER)).repaired).toBeUndefined()
  })

  it('T-I-005 damaged section records never stop the server\'s repair: the windows are repaired and saved with the sections a load shows, and later edits are accepted', async () => {
    const initial = layout()
    const canvas = initial.canvases!.canvas
    canvas.canvasNodes = { n1: node('n1', 'term', 0), n2: node('n2', 'term', 0), n3: node('n3', 'term', 2000) }
    const kept = { ...section, memberNodeIds: ['n3'], bounds: { x: 1976, y: -68, w: 448, h: 392 } }
    const damaged = [null, { id: 'y' }, { id: 'z', memberNodeIds: ['n1'] }]
    canvas.sections = [kept, ...damaged] as never
    const store = memoryStore(initial)
    const snap = await createLayoutModel(store).snapshot(FOLDER)
    expect(snap.repaired).toBe(true)
    const saved = store.file!.canvases!.canvas
    expect(saved.canvasNodes.n1.origin).not.toStrictEqual(saved.canvasNodes.n2.origin)
    // What a load shows: the valid section kept, the damaged records discarded.
    expect(saved.sections).toStrictEqual([kept])
    // Nothing overlapping: damaged records change nothing and the snapshot still answers.
    const clean = layout()
    clean.canvases!.canvas.sections = damaged as never
    const quiet = memoryStore(clean)
    const quietModel = createLayoutModel(quiet)
    await expect(quietModel.snapshot(FOLDER)).resolves.toMatchObject({ seq: 0 })
    expect(quiet.writes).toBe(0)
    // A damaged record left in the file never freezes the canvas: an unrelated move
    // is accepted, while a change that adds a bad record of its own is still refused.
    await expect(quietModel.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: node('n1', 'term', 900) }], 'screen:b', { baseSeq: 0 })).resolves.toBe(1)
    await expect(quietModel.apply(FOLDER, [{ op: 'sections.set', canvasId: 'canvas', sections: [...damaged, { ...section, name: ' ' }] as never }], 'screen:b', { baseSeq: 1 })).resolves.toBeNull()
  })

  it('T-I-005 a section with a color or appearance this version does not know survives a repair elsewhere on the canvas, on the server and on a load alike', async () => {
    const initial = layout()
    const canvas = initial.canvases!.canvas
    canvas.canvasNodes = { n1: node('n1', 'term', 0), a: node('a', 'term', 3000), b: node('b', 'term', 3000) }
    const future = { ...section, colorKey: 'magenta', appearance: 'striped' } as never as typeof section
    canvas.sections = [future]
    const store = memoryStore(initial)
    const model = createLayoutModel(store)
    const snap = await model.snapshot(FOLDER)
    expect(snap.repaired).toBe(true)
    const saved = store.file!.canvases!.canvas
    // Kept, read as a load reads it, and no repaired window is put inside it.
    expect(saved.sections).toStrictEqual([{ ...section, colorKey: 'teal', appearance: 'outline' }])
    expect(restoreSections(saved.sections, saved.canvasNodes)).toStrictEqual(saved.sections)
    // The same raw file loads to the same scene on a screen.
    expect(loadScene(canvas.canvasNodes, canvas.sections)).toMatchObject({ nodes: saved.canvasNodes, sections: saved.sections, moved: true })
    await expect(model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: { ...saved.canvasNodes.n1, origin: { x: 0, y: 2000 } } }], 'screen:b', { baseSeq: snap.seq })).resolves.toBeNull()
    await expect(model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: { ...saved.canvasNodes.a, origin: { x: 6000, y: 6000 } } }], 'screen:b', { baseSeq: snap.seq })).resolves.toBe(snap.seq + 1)
  })

  it('T-I-005 over many seeded damaged files, the snapshot answers, saves what a load shows, accepts an unrelated edit, and writes nothing the second time', async () => {
    let seed = 11
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const ri = (a: number, b: number) => Math.floor(a + rnd() * (b - a))
    const pick = <T,>(xs: T[]) => xs[ri(0, xs.length)]
    let repairs = 0
    for (let iter = 0; iter < 300; iter++) {
      const initial = layout()
      const canvas = initial.canvases!.canvas
      const nodes: Record<string, CanvasNodeState> = {}
      for (let k = ri(2, 7); k > 0; k--) {
        const id = 'w' + k
        nodes[id] = { ...node(id, 'term', ri(0, 6) * 150, ri(0, 4) * 150, ri(1, 4) * 100), isPinned: rnd() < 0.2 }
      }
      nodes.far = node('far', 'term', 9000, 9000, 100)
      canvas.canvasNodes = nodes
      const records: unknown[] = []
      for (let k = ri(0, 4); k > 0; k--) {
        const x = ri(-2, 8) * 150, y = ri(-2, 6) * 150
        const members = Object.keys(nodes).filter(() => rnd() < 0.3)
        records.push(pick<unknown>([
          { id: 's' + k, name: 'S' + k, colorKey: pick(['teal', 'gold', 'magenta']), appearance: pick(['outline', 'tinted', 'striped']), bounds: { x, y, w: ri(2, 8) * 150, h: ri(2, 6) * 150 }, memberNodeIds: members },
          { id: 's' + k, name: 'S' + k, colorKey: 'teal', appearance: 'outline', bounds: { x, y, w: 600, h: 500 }, memberNodeIds: members },
          null, { id: 'p' + k }, { id: 'q' + k, memberNodeIds: members }, { id: 's1', name: 'Dup', colorKey: 'teal', appearance: 'outline', bounds: { x: 4000, y: 4000, w: 300, h: 300 }, memberNodeIds: [] },
        ]))
      }
      canvas.sections = records as never
      const store = memoryStore(initial)
      const model = createLayoutModel(store)
      const snap = await model.snapshot(FOLDER)
      const saved = store.file!.canvases!.canvas
      if (snap.repaired) {
        repairs++
        expect(restoreSections(saved.sections, saved.canvasNodes)).toStrictEqual(saved.sections)
        expect(loadScene(canvas.canvasNodes, canvas.sections)).toMatchObject({ nodes: saved.canvasNodes, sections: saved.sections })
      } else {
        expect(store.writes).toBe(0)
      }
      const writes = store.writes
      expect((await model.snapshot(FOLDER)).repaired).toBeUndefined()
      expect(store.writes).toBe(writes)
      await expect(model.apply(FOLDER, [{ op: 'node.put', canvasId: 'canvas', node: { ...saved.canvasNodes.far, origin: { x: 9500, y: 9000 } } }], 'screen:b', { baseSeq: snap.seq })).resolves.toBe(snap.seq + 1)
    }
    expect(repairs).toBeGreaterThan(100)
  })

  it('T-U-008 serializes competing placements and rejects a collision even on a fresh revision', async () => {
    const store = memoryStore(layout())
    const model = createLayoutModel(store)
    const put = (id: string, baseSeq: number) => model.apply(FOLDER, [
      { op: 'panel.put', panelId: id, ref: { type: 'editor', title: id } },
      { op: 'node.put', canvasId: 'canvas', node: node(id, id, 500) },
    ], id, { baseSeq })
    await expect(Promise.all([put('a', 0), put('b', 0)])).resolves.toStrictEqual([1, null])
    await expect(put('b', 1)).resolves.toBeNull()
    expect(store.writes).toBe(1)
    expect(store.file?.panels?.b).toBeUndefined()
    expect(store.file?.canvases?.canvas.canvasNodes.b).toBeUndefined()
  })
})

test('T-I-006 excludes legacy screens and section writes in either order without blocking unrelated edits', async () => {
  const model=createLayoutModel(memoryStore(layout()))
  const release=await model.admitLegacyScreen(FOLDER)
  const another=await model.admitLegacyScreen(FOLDER)
  const create=()=>model.apply(FOLDER,[{op:'sections.set',canvasId:'canvas',sections:[{
    id:'s',name:'Study',memberNodeIds:['n1'],colorKey:'red',appearance:'outline',bounds:{x:-30,y:-80,w:460,h:410},
  }]}],'screen:new',{baseSeq:0})
  await expect(create()).resolves.toBeNull()
  release!()
  await expect(create()).resolves.toBeNull()
  another!()
  await expect(create()).resolves.toBe(1)
  await expect(model.admitLegacyScreen(FOLDER)).resolves.toBeNull()
  expect((await model.snapshot(FOLDER)).seq).toBe(1)
})
