// Sections and Arranging — section commands against a real canvas store
// (REQ-001, REQ-002, REQ-004, REQ-011, REQ-012, Spec §§6.1, 6.2, 6.4, 6.11, 6.12).
// Test Plan: sections-and-arranging-execution §§4.1, 4.2, 4.4, 4.11, 4.12
import { expect, vi, beforeEach, test } from 'vitest'

const warn = vi.hoisted(() => vi.fn())
vi.mock('../lib/logger', () => ({ default: { warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() } }))
const notices = vi.hoisted(() => [] as string[])
const shown = vi.hoisted(() => [] as { lead: string; holdMs?: number; leadName?: string }[])
vi.mock('../ui/transientNoticeStore', async (actual) => ({
  ...(await actual<object>()),
  showTransientNotice: (n: { lead: string }) => { notices.push(n.lead); shown.push(n) },
}))
vi.mock('./smartArrange', () => ({ relatedEdges: () => [] }))
vi.mock('./windowTitles', () => ({ windowTitle: (n: { id: string }) => 'Window ' + n.id }))
const watching = vi.hoisted(() => ({ value: false }))
vi.mock('../lib/workspace/workspaceControl', () => ({ watchingWorkspace: () => watching.value, thisWindowWorkspaceId: () => undefined }))
vi.mock('../stores/shortcutStore', () => ({
  getResolvedShortcuts: () => ({
    tidyUp: { key: 'g', command: true, control: false, option: false, shift: false },
    fitToContents: { key: 'g', command: true, control: true, option: false, shift: false },
    autoLayout: { key: '', command: false, control: false, option: false, shift: false },
  }),
}))

import { createCanvasStore } from '../stores/canvasStore'
import { commitSectionDrag, applySectionEdit, arrange, arrangementItems, canCreate, fitSection, saveName } from './sectionCommands'
import { t } from '../../shared/i18n'
import type { CanvasSection } from '../../shared/types'
import { SECTION_NAME_MAX, limitSectionName, moveSection, planMembership, resizeSection } from '../../shared/canvasSections'

const size = { width: 300, height: 200 }
function canvas() {
  const store = createCanvasStore()
  store.getState().setContainerSize({ width: 1600, height: 1000 })
  return store
}
const label = (key: string) => t(`canvas:section.${key}` as never)
const ink = (s: CanvasSection) => ({ colorKey: s.colorKey, appearance: s.appearance })

beforeEach(() => { warn.mockClear(); notices.length = 0; shown.length = 0; watching.value = false })

test('T-U-005 creation encloses only its windows, refuses bystanders and blank names, and dissolve keeps every window', () => {
  const store = canvas(), s = store.getState()
  const a = s.addNode('a', 'editor', { x: 0, y: 0 }, size, true)
  const b = s.addNode('b', 'editor', { x: 800, y: 0 }, size, true)
  const bystander = s.addNode('c', 'editor', { x: 400, y: 0 }, size, true)
  const loose = s.addNode('d', 'editor', { x: 0, y: 900 }, size, true)
  const nodes = store.getState().nodes
  const history = store.getState().history.length

  // A loose window between the two selected ones blocks the enclosure as a unit.
  store.setState({ sectionPrompt: { ids: [a, b] } })
  expect(saveName(store, 'Launch')).toBe(false)
  expect(store.getState().sections).toStrictEqual([])
  expect(store.getState().history).toHaveLength(history)
  // The refusal names the window in the way.
  expect(notices).toStrictEqual([t('canvas:section.blockedBy' as never, { name: 'Window ' + bystander } as never)])
  // Held 3.2 s (C-02), and a long window name gives way before "Clear some space and try again."
  expect(shown[0]).toMatchObject({ holdMs: 3200, leadName: 'Window ' + bystander })

  // Whitespace never creates or renames.
  store.setState({ sectionPrompt: { ids: [a] } })
  expect(saveName(store, '   ')).toBe(false)
  expect(store.getState().sections).toStrictEqual([])

  // A clear creation trims the name, uses 28/80 clearance and records one step.
  expect(saveName(store, '  Launch  ')).toBe(true)
  const [created] = store.getState().sections
  expect(created).toMatchObject({ name: 'Launch', appearance: 'outline', memberNodeIds: [a], bounds: { x: -28, y: -80, w: 356, h: 308 } })
  expect(store.getState().history).toHaveLength(history + 1)
  expect(store.getState().activeSectionId).toBe(created.id)

  // Rename: blank rejected, Unicode accepted, ID kept.
  store.setState({ sectionPrompt: { section: created, ids: [] } })
  expect(saveName(store, ' \t ')).toBe(false)
  expect(saveName(store, 'Preço 世界')).toBe(true)
  expect(store.getState().sections[0]).toMatchObject({ id: created.id, name: 'Preço 世界' })

  // A window already owned cannot start a second section.
  store.setState({ sectionPrompt: { ids: [a, loose] } })
  expect(saveName(store, 'Again')).toBe(false)
  expect(store.getState().sections).toHaveLength(1)

  // Dissolve removes only the container and clears the active ID.
  const renamed = store.getState().sections[0]
  expect(applySectionEdit(store, [], store.getState().nodes, null)).toBe(true)
  expect(store.getState().sections).toStrictEqual([])
  expect(store.getState().activeSectionId).toBeNull()
  expect(store.getState().nodes).toStrictEqual({ ...nodes, [bystander]: nodes[bystander] })
  store.getState().undo()
  expect(store.getState().sections).toStrictEqual([renamed])

  // Shrinking past members clamps at the padded members and 200 × 120 minimum.
  const scene = { nodes: store.getState().nodes, sections: [renamed] }
  expect(resizeSection(scene, renamed, 'se', { x: -5000, y: -5000 })).toStrictEqual({ x: -28, y: -80, w: 352, h: 304 })
  // The last member leaves: the section stays, empty, with its bounds unchanged.
  const exit = planMembership(scene, [a], { x: -2000, y: 0 }, null)!
  expect(exit.sections[0]).toStrictEqual({ ...renamed, memberNodeIds: [] })
  // Re-entry into the empty section joins it without growth.
  const back = planMembership({ nodes: { ...scene.nodes, [a]: { ...scene.nodes[a], origin: exit.origin } }, sections: exit.sections }, [a], { x: 0, y: 0 }, renamed.id)!
  expect(back.sections[0]).toStrictEqual(renamed)
  // A section with a pinned member moves whole; the pin keeps its offset and stays pinned.
  const pinned = { ...scene, nodes: { ...scene.nodes, [a]: { ...scene.nodes[a], isPinned: true } } }
  const carried = moveSection(pinned, renamed, { x: 500, y: 0 })!
  const dx = carried.sections[0].bounds.x - renamed.bounds.x
  const dy = carried.sections[0].bounds.y - renamed.bounds.y
  expect(dx).toBeGreaterThan(0)
  expect(carried.nodes[a]).toMatchObject({ isPinned: true, origin: { x: scene.nodes[a].origin.x + dx, y: scene.nodes[a].origin.y + dy } })
  // The pinned member still cannot be dragged out of its section on its own.
  expect(planMembership(pinned, [a], { x: -2000, y: 0 }, null)).toBeNull()
})

test('T-U-013 reapplying the current color or style records nothing, and a real color change undoes alone', () => {
  const store = canvas(), s = store.getState()
  const a = s.addNode('a', 'editor', { x: 0, y: 0 }, size, true)
  const b = s.addNode('b', 'editor', { x: 1200, y: 0 }, size, true)
  store.setState({ sectionPrompt: { ids: [a] } })
  saveName(store, 'One')
  store.setState({ sectionPrompt: { ids: [b] } })
  saveName(store, 'Two')
  const [one, two] = store.getState().sections
  expect(one.colorKey).not.toBe(two.colorKey)
  const length = store.getState().history.length

  const restyle = (section: CanvasSection, change: Partial<CanvasSection>) =>
    applySectionEdit(store, store.getState().sections.map(x => (x.id === section.id ? { ...x, ...change } : x)))
  expect(restyle(one, { colorKey: one.colorKey })).toBe(true)
  expect(restyle(one, { appearance: one.appearance })).toBe(true)
  expect(store.getState().history).toHaveLength(length)

  expect(restyle(one, { colorKey: 'red' })).toBe(true)
  expect(restyle(one, { appearance: 'tinted' })).toBe(true)
  expect(ink(store.getState().sections[0])).toStrictEqual({ colorKey: 'red', appearance: 'tinted' })
  expect(ink(store.getState().sections[1])).toStrictEqual(ink(two))
  // The style switch kept the color; undo reverts the style, then the color.
  store.getState().undo()
  expect(ink(store.getState().sections[0])).toStrictEqual({ colorKey: 'red', appearance: 'outline' })
  store.getState().undo()
  expect(ink(store.getState().sections[0])).toStrictEqual(ink(one))
  expect(store.getState().history).toHaveLength(length)
})

test('T-U-015 fit does nothing without a single owner, on empty or already fitted sections, and never arranges or zooms', () => {
  const store = canvas(), s = store.getState()
  const a = s.addNode('a', 'editor', { x: 0, y: 0 }, size, true)
  const loose = s.addNode('b', 'editor', { x: 2000, y: 0 }, size, true)
  const roomy: CanvasSection = { id: 's', name: 'S', colorKey: 'teal', appearance: 'outline', bounds: { x: -100, y: -200, w: 900, h: 1200 }, memberNodeIds: [a] }
  const empty: CanvasSection = { ...roomy, id: 'e', bounds: { x: 3000, y: 0, w: 400, h: 300 }, memberNodeIds: [] }
  store.setState({ sections: [roomy, empty] })
  const camera = () => ({ zoom: store.getState().zoomLevel, offset: store.getState().viewportOffset })
  const before = { sections: store.getState().sections, nodes: store.getState().nodes, history: store.getState().history, camera: camera() }
  const unchanged = () => {
    expect(store.getState().sections).toBe(before.sections)
    expect(store.getState().nodes).toBe(before.nodes)
    expect(store.getState().history).toBe(before.history)
    expect(camera()).toStrictEqual(before.camera)
  }

  store.setState({ selection: [], activeSectionId: null }); fitSection(store); unchanged()             // no active target
  store.setState({ selection: [], activeSectionId: 'e' }); fitSection(store); unchanged()              // empty section
  store.setState({ selection: [a], activeSectionId: 's' }); fitSection(store); unchanged()
  store.setState({ selection: [], activeSectionId: 's' }); fitSection(store); unchanged()
  fitSection(store, 'e'); unchanged()                                                                   // explicit empty heading
  store.setState({ selection: [a, loose], activeSectionId: 's' }); fitSection(store); unchanged()     // mixed owners
  store.setState({ selection: [loose], activeSectionId: 's' }); fitSection(store); unchanged()        // loose selection

  // A fitted section is unchanged and adds no history. (Fit uses the same 24/68 padding as
  // the interior, so it can only shrink a section and cannot be obstructed by a neighbor.)
  store.setState({ selection: [], activeSectionId: 's', sections: [{ ...roomy, bounds: { x: -24, y: -68, w: 348, h: 292 } }] })
  const fitted = store.getState().sections
  const history = store.getState().history
  fitSection(store, 's')
  expect(store.getState().sections).toBe(fitted) // already fitted: unchanged, no entry
  expect(store.getState().history).toBe(history)
})

test('T-U-015 a fit never grows into a neighbor', () => {
  // Neighbors touch the section on all four sides; wherever the member sits in the interior,
  // the fitted section stays within its old bounds and overlaps no neighbor.
  const roomy = { x: 0, y: 0, w: 1400, h: 1000 }
  const ring: CanvasSection[] = [
    { x: -600, y: 0, w: 600, h: 1000 }, { x: 1400, y: 0, w: 600, h: 1000 },
    { x: 0, y: -500, w: 1400, h: 500 }, { x: 0, y: 1000, w: 1400, h: 500 },
  ].map((bounds, i) => ({ id: 'n' + i, name: 'N' + i, colorKey: 'gray', appearance: 'outline', bounds, memberNodeIds: [] }))
  for (const at of [{ x: 24, y: 68 }, { x: 1376 - size.width, y: 976 - size.height }, { x: 500, y: 400 }]) {
    const store = canvas()
    const a = store.getState().addNode('a', 'editor', at, size, true)
    store.setState({ sections: [{ id: 's', name: 'S', colorKey: 'teal', appearance: 'outline', bounds: roomy, memberNodeIds: [a] }, ...ring], selection: [], activeSectionId: 's' })
    fitSection(store, 's')
    const fitted = store.getState().sections.find(x => x.id === 's')!.bounds
    expect(fitted).not.toStrictEqual(roomy)
    expect(fitted.x).toBeGreaterThanOrEqual(roomy.x)
    expect(fitted.y).toBeGreaterThanOrEqual(roomy.y)
    expect(fitted.x + fitted.w).toBeLessThanOrEqual(roomy.x + roomy.w)
    expect(fitted.y + fitted.h).toBeLessThanOrEqual(roomy.y + roomy.h)
    expect(store.getState().sections.filter(x => x.id !== 's').map(x => x.bounds)).toStrictEqual(ring.map(x => x.bounds))
  }
})

test('T-U-001 menu, shortcut and palette resolve the same scope and agree on availability', () => {
  const store = canvas(), s = store.getState()
  const a = s.addNode('a', 'editor', { x: 0, y: 0 }, size, true)
  const b = s.addNode('b', 'editor', { x: 900, y: 500 }, size, true)
  const c = s.addNode('c', 'editor', { x: 3000, y: 0 }, size, true)
  // Menu for a two-window selection: Tidy Up first with its binding, three Arrange modes.
  store.setState({ selection: [a, b] })
  const [menu] = arrangementItems(store.getState(), { pointer: null })
  const submenu = menu.submenu!
  expect(menu.label).toBe(label('arrange'))
  expect(submenu[0]).toMatchObject({ label: label('selection'), enabled: false })
  const modes = submenu.filter(i => i.id)
  expect(modes.map(i => i.id)).toStrictEqual(['arrange-tidy', 'arrange-compact', 'arrange-distribute'])
  expect(modes[0].accelerator).toBe('CmdOrCtrl+G')
  expect(modes.every(i => i.enabled)).toBe(true)
  // The shortcut and palette path (arrange with no context) moves exactly the selection.
  const fixed = store.getState().nodes[c]
  arrange(store, 'tidy')
  expect(store.getState().nodes[c]).toBe(fixed)
  expect(store.getState().nodes[b].origin).not.toStrictEqual({ x: 900, y: 500 })
  // Mixed owners: the menu shows the reason and disables every mode; the shortcut path refuses.
  store.setState({ sections: [{ id: 's', name: 'S', colorKey: 'teal', appearance: 'outline', bounds: { x: -28, y: -80, w: 356, h: 308 }, memberNodeIds: [a] }] })
  store.setState({ selection: [a, c] })
  const [blocked] = arrangementItems(store.getState(), { pointer: null })
  expect(blocked.submenu!.some(i => i.label === label('mixed'))).toBe(true)
  expect(blocked.submenu!.filter(i => i.id).every(i => i.enabled === false)).toBe(true)
  const nodes = store.getState().nodes
  arrange(store, 'compact')
  expect(store.getState().nodes).toBe(nodes)
  expect(notices.at(-1)).toBe(label('mixed'))
  // Global scope on a canvas with sections: the menu offers Arrange Entire Canvas… with all
  // five layouts; the shortcut path is refused with the explicit-menu hint.
  store.setState({ selection: [] , activeSectionId: null })
  const [entire] = arrangementItems(store.getState(), { pointer: null })
  expect(entire.label).toBe(label('entire'))
  expect(entire.submenu!.filter(i => i.id).map(i => i.id)).toStrictEqual(['entire-tidy', 'entire-compact', 'entire-distribute', 'entire-grid', 'entire-related'])
  arrange(store, 'tidy')
  expect(store.getState().nodes).toBe(nodes)
  expect(store.getState().arrangePrompt ?? null).toBeNull()
  expect(notices.at(-1)).toBe(label('protected'))
})

test('T-U-011 a blocked arrangement explains itself and commits nothing', () => {
  const store = canvas(), s = store.getState()
  const pin = s.addNode('p', 'editor', { x: 24, y: 68 }, size, true)
  const m1 = s.addNode('m1', 'editor', { x: 324, y: 68 }, size, true)
  const m2 = s.addNode('m2', 'editor', { x: 24, y: 268 }, size, true)
  const walls = ['w', 'e', 'n', 's'].map((k, i) => s.addNode(k, 'editor', [{ x: -476, y: 68 }, { x: 672, y: 68 }, { x: 24, y: -432 }, { x: 24, y: 560 }][i], size, true))
  store.setState({ nodes: { ...store.getState().nodes, [pin]: { ...store.getState().nodes[pin], isPinned: true } } })
  const sec = (id: string, bounds: CanvasSection['bounds'], memberNodeIds: string[]): CanvasSection => ({ id, name: id, colorKey: 'teal', appearance: 'outline', bounds, memberNodeIds })
  store.setState({
    activeSectionId: 'home',
    sections: [
      sec('home', { x: 0, y: 0, w: 648, h: 492 }, [pin, m1, m2]),
      sec('west', { x: -500, y: 0, w: 500, h: 492 }, [walls[0]]), sec('east', { x: 648, y: 0, w: 500, h: 492 }, [walls[1]]),
      sec('north', { x: 0, y: -500, w: 648, h: 500 }, [walls[2]]), sec('south', { x: 0, y: 492, w: 648, h: 500 }, [walls[3]]),
    ],
  })
  const before = { nodes: store.getState().nodes, sections: store.getState().sections, history: store.getState().history }
  for (const mode of ['tidy', 'compact', 'distribute'] as const) arrange(store, mode)
  expect(store.getState().nodes).toBe(before.nodes)
  expect(store.getState().sections).toBe(before.sections)
  expect(store.getState().history).toBe(before.history)
  expect(notices).toStrictEqual([label('arrangeBlocked'), label('arrangeBlocked'), label('arrangeBlocked')])
  for (const n of shown) expect(n.holdMs).toBe(3200) // C-02: canvas warnings hold 3.2 s
})

test('T-I-009 a section edit with a duplicate owner or an overlapping section is refused and names the section in the way', () => {
  const store = canvas(), s = store.getState()
  const a = s.addNode('a', 'editor', { x: 24, y: 68 }, size, true)
  const b = s.addNode('b', 'editor', { x: 1024, y: 68 }, size, true)
  const sec = (id: string, x: number, memberNodeIds: string[]): CanvasSection =>
    ({ id, name: id === 'one' ? 'Research' : 'Launch', colorKey: 'teal', appearance: 'outline', bounds: { x, y: 0, w: 348, h: 292 }, memberNodeIds })
  const valid = [sec('one', 0, [a]), sec('two', 1000, [b])]
  expect(applySectionEdit(store, valid)).toBe(true)
  const before = { sections: store.getState().sections, history: store.getState().history.length }

  // A window owned twice: the count of sections is unchanged, yet it is refused.
  expect(applySectionEdit(store, [sec('one', 0, [a]), sec('two', 1000, [b, a])])).toBe(false)
  expect(store.getState().sections).toBe(before.sections)
  expect(store.getState().history).toHaveLength(before.history)

  // A section moved onto another one names that section.
  notices.length = 0
  expect(applySectionEdit(store, [sec('one', 0, [a]), { ...sec('two', 1000, [b]), bounds: { x: 330, y: 0, w: 1018, h: 292 } }])).toBe(false)
  expect(notices).toStrictEqual([t('canvas:section.blockedBy' as never, { name: 'Research' } as never)])
  expect(store.getState().sections).toBe(before.sections)
})

test('T-U-019 a view-only window cannot create, rename, edit, fit or arrange sections, and its arrange entries are disabled', () => {
  const store = canvas(), s = store.getState()
  const a = s.addNode('a', 'editor', { x: 24, y: 68 }, size, true)
  const b = s.addNode('b', 'editor', { x: 348, y: 68 }, size, true)
  const loose = s.addNode('c', 'editor', { x: 2000, y: 2000 }, size, true)
  const section: CanvasSection = { id: 's', name: 'Research', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 696, h: 392 }, memberNodeIds: [a, b] }
  store.setState({ sections: [section], activeSectionId: 's', selection: [a] })
  watching.value = true
  const before = { nodes: store.getState().nodes, sections: store.getState().sections, history: store.getState().history }
  const unchanged = () => {
    expect(store.getState().nodes).toBe(before.nodes)
    expect(store.getState().sections).toBe(before.sections)
    expect(store.getState().history).toBe(before.history)
  }

  expect(canCreate(store.getState(), [loose])).toBe(false)
  store.setState({ sectionPrompt: { ids: [loose] } })
  expect(saveName(store, 'Launch')).toBe(false)
  store.setState({ sectionPrompt: { section, ids: [] } })
  expect(saveName(store, 'Renamed')).toBe(false)
  store.setState({ sectionPrompt: undefined })
  expect(applySectionEdit(store, [{ ...section, colorKey: 'purple' }])).toBe(false)
  fitSection(store, 's')
  for (const mode of ['tidy', 'compact', 'distribute'] as const) arrange(store, mode)
  arrange(store, 'grid', { entire: true })
  unchanged()
  const entries = arrangementItems(store.getState(), { heading: 's' })[0].submenu!.filter((i) => i.id)
  expect(entries.length).toBeGreaterThan(0)
  expect(entries.every((i) => i.enabled === false)).toBe(true)

  // The same window, no longer view-only, can arrange.
  watching.value = false
  expect(arrangementItems(store.getState(), { heading: 's' })[0].submenu!.filter((i) => i.id).every((i) => i.enabled)).toBe(true)
})

function sectionDrag() {
  const store = canvas()
  const id = store.getState().addNode('a', 'editor', { x: 200.25, y: 500.75 }, size, true)
  store.setState({ sectionPrompt: { ids: [id] } })
  saveName(store, 'Research')
  const start = store.getState()
  const section = start.sections[0]
  const preview = moveSection(start, section, { x: -100 / 0.3, y: -400 })!
  return { store, id, start, section, preview }
}

test('T-I-011 a focus change during a drag keeps the new stacking order and commits the preview once', () => {
  const { store, id, start, section, preview } = sectionDrag()
  start.focusNode(id)
  const focused = store.getState().nodes[id]
  expect(focused.zOrder).not.toBe(start.nodes[id].zOrder)
  expect(commitSectionDrag(store, start, preview, section)).toBe(true)
  expect(store.getState().sections).toStrictEqual(preview.sections)
  expect(store.getState().nodes[id]).toStrictEqual({ ...focused, origin: preview.nodes[id].origin })
  expect(store.getState().history).toHaveLength(start.history.length + 1)
  store.getState().undo()
  expect(store.getState().nodes[id]).toStrictEqual(focused)
  expect(store.getState().sections).toStrictEqual(start.sections)
  store.getState().redo()
  expect(store.getState().sections).toStrictEqual(preview.sections)
})

test('T-I-011 a changed member or a newer shared revision cancels a stale preview without overwriting edits', () => {
  const { store, id, start, section, preview } = sectionDrag()
  const resized = { ...start.nodes[id], size: { width: 250, height: 150 } }
  store.setState({ nodes: { [id]: resized } })
  expect(commitSectionDrag(store, start, preview, section)).toBe(false)
  expect(store.getState().nodes[id]).toStrictEqual(resized)
  store.setState({ nodes: start.nodes, sharedRevision: start.sharedRevision + 1 })
  expect(commitSectionDrag(store, start, preview, section)).toBe(false)
  expect(store.getState().history).toStrictEqual(start.history)
  expect(notices).toStrictEqual([t('canvas:layoutConflict'), t('canvas:layoutConflict')])
  expect(warn).toHaveBeenCalledTimes(2)
  expect(JSON.parse(warn.mock.calls[1][1])).toMatchObject({ reason: 'layout-changed', startRevision: start.sharedRevision })
})

test('T-U-020 creating or renaming with a name over 60 characters saves the first 60, in one undo step each', () => {
  const store = canvas(), s = store.getState()
  const a = s.addNode('a', 'editor', { x: 0, y: 0 }, size, true)
  const long = '  ' + 'Research '.repeat(10) + ' '
  const history = store.getState().history.length
  store.setState({ sectionPrompt: { ids: [a] } })
  expect(saveName(store, long)).toBe(true)
  const [created] = store.getState().sections
  expect(created.name).toBe(limitSectionName(long.trim()))
  expect([...created.name]).toHaveLength(SECTION_NAME_MAX)
  expect(store.getState().history).toHaveLength(history + 1)

  store.setState({ sectionPrompt: { section: created, ids: [] } })
  expect(saveName(store, 'Ω'.repeat(75))).toBe(true)
  expect(store.getState().sections[0]).toMatchObject({ id: created.id, name: 'Ω'.repeat(60) })
  expect(store.getState().history).toHaveLength(history + 2)
})

test('T-I-016 a rejected padding violation reports the actual excess once, without window contents or a partial edit', () => {
  const { store, section, start, id } = sectionDrag()
  const proposed = { ...section.bounds, y: start.nodes[id].origin.y - 67 }
  expect(applySectionEdit(store, [{ ...section, bounds: proposed }])).toBe(false)
  expect(notices).toStrictEqual([label('padding')])
  expect(store.getState()).toBe(start)
  expect(warn).toHaveBeenCalledTimes(1)
  const data = JSON.parse(warn.mock.calls[0][1])
  expect(data).toMatchObject({
    reason: 'padding', overflow: 1, conflictId: id, sectionId: section.id,
    original: section.bounds, proposed, zoom: start.zoomLevel, revision: start.sharedRevision,
  })
  expect(data.conflict).toStrictEqual({ origin: start.nodes[id].origin, size: start.nodes[id].size })
  expect(warn.mock.calls[0][1]).not.toContain(section.name)
})
