// Sections and Arranging — resolve the target once (REQ-001, Spec §6.1 and §7.2).
// Test Plan: sections-and-arranging-execution §4.1
// Menu, shortcut and palette agreement is exercised through sectionCommands.test.ts.
import { expect, test } from 'vitest'
import { resolveScope } from './arrangeScope'
import type { CanvasNodeState, CanvasSection } from './types'

const nodes = Object.fromEntries(
  ['a', 'b', 'c', 'd', 'e'].map((id, i) => [
    id,
    { id, origin: { x: i * 200, y: 100 }, size: { width: 120, height: 100 }, creationIndex: i, isPinned: id === 'b' } as CanvasNodeState,
  ]),
)
// Section s owns a (movable) and b (pinned). c, d and e are loose.
const section: CanvasSection = {
  id: 's', name: 'S', memberNodeIds: ['a', 'b'], bounds: { x: -24, y: 32, w: 400, h: 300 }, colorKey: 'blue', appearance: 'outline',
}
const base = { nodes, sections: [section], selection: [] as string[], activeSectionId: null as string | null }
const keys = (s: ReturnType<typeof resolveScope>) => s.units.map(u => u.key).sort()

test('T-U-001 zero, one, two, all and mixed selections resolve one scope and never broaden an invalid selection', () => {
  // Zero selected, nothing active: the canvas, with whole sections as units.
  // A pinned member is locked within its section, which still moves whole (INV-03).
  const none = resolveScope(base)
  expect(none.global).toBe(true)
  expect(keys(none)).toStrictEqual(['c', 'd', 'e', 'section:s'])
  // One selected: the selection is ignored; the active section is the target.
  const one = resolveScope({ ...base, selection: ['c'], activeSectionId: 's' })
  expect(one.parent).toBe(section)
  expect(one.reason).toBe('few') // a is the only movable member
  // Pointer context wins over the active section; a null pointer means blank canvas.
  expect(resolveScope({ ...base, activeSectionId: 's' }, { pointer: null }).global).toBe(true)
  expect(resolveScope(base, { pointer: 's' }).parent).toBe(section)
  // Two loose windows: exactly those windows.
  const two = resolveScope({ ...base, selection: ['c', 'd'] })
  expect(two).toMatchObject({ global: false, selection: true, reason: undefined })
  expect(keys(two)).toStrictEqual(['c', 'd'])
  // Mixed partial owners: rejected with no units, not widened to the canvas.
  const mixed = resolveScope({ ...base, selection: ['a', 'c'] })
  expect(mixed).toMatchObject({ reason: 'mixed', global: false, units: [] })
  // An explicit heading targets its own section even when windows are selected.
  expect(resolveScope({ ...base, selection: ['c', 'd'] }, { heading: 's' }).parent).toBe(section)
  // A heading for a section that no longer exists offers nothing.
  expect(resolveScope(base, { heading: 'gone' })).toMatchObject({ reason: 'few', units: [] })
})

test('T-U-009 mixed ownership is rejected before pins are filtered, and selecting every owner yields global units', () => {
  // One loose window plus the two owned nodes, one of them pinned. Removing the pin
  // first would leave a and c, still mixed; removing it after would hide the mix.
  expect(resolveScope({ ...base, selection: ['c', 'a', 'b'] }).reason).toBe('mixed')
  // The pinned member alone with a loose window is still mixed, not "too few".
  expect(resolveScope({ ...base, selection: ['b', 'c'] }).reason).toBe('mixed')
  // Select All: loose windows and whole sections are units. The section carries
  // its pinned member, which is locked within the section (INV-03).
  const all = resolveScope({ ...base, selection: Object.keys(nodes) })
  expect(all.global).toBe(true)
  expect(keys(all)).toStrictEqual(['c', 'd', 'e', 'section:s'])
  expect(all.units.find(u => u.section)?.ids).toStrictEqual(['a', 'b'])
  // A pinned loose window is never a unit at global scope.
  const loosePin = { ...base, nodes: { ...nodes, d: { ...nodes.d, isPinned: true } } }
  expect(keys(resolveScope({ ...loosePin, selection: Object.keys(nodes) }))).toStrictEqual(['c', 'e', 'section:s'])
})
