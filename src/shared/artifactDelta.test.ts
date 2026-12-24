// Artifacts REQ-028 (T-U-057, T-U-058): what counts as a change, the delta the
// agent reads, and what changes are measured against.
import { describe, expect, it } from 'vitest'
import { changesDiscarded, changesSent, dataReported, deepEqual, hasChanges, jsonPatch, versionRendered, type JsonPatchOperation } from './artifactDelta'

const checklist = () => ({ title: 'Launch checklist', tasks: Array.from({ length: 8 }, (_, index) => ({ id: `t${index + 1}`, label: `Task ${index + 1}`, done: index < 2 })) })
const tick = (data: ReturnType<typeof checklist>, index: number, done = true) => ({ ...data, tasks: data.tasks.map((task, at) => at === index ? { ...task, done } : task) })

/** A plain RFC 6902 reader for add, remove and replace, to check a patch really leads from one value to the other. */
function apply(value: unknown, patch: JsonPatchOperation[]): unknown {
  let root = structuredClone(value)
  for (const operation of patch) {
    const keys = operation.path.split('/').slice(1).map(key => key.replaceAll('~1', '/').replaceAll('~0', '~'))
    if (!keys.length) { root = operation.op === 'remove' ? undefined : structuredClone(operation.value); continue }
    let parent = root as Record<string, unknown> | unknown[]
    for (const key of keys.slice(0, -1)) parent = (parent as Record<string, unknown>)[key] as Record<string, unknown> | unknown[]
    const last = keys[keys.length - 1]
    if (Array.isArray(parent)) {
      if (operation.op === 'remove') parent.splice(Number(last), 1)
      else if (operation.op === 'add') parent.splice(Number(last), 0, structuredClone(operation.value))
      else parent[Number(last)] = structuredClone(operation.value)
    } else if (operation.op === 'remove') delete parent[last]
    else parent[last] = structuredClone(operation.value)
  }
  return root
}

describe(deepEqual, () => {
  it('T-U-057 compares by value and ignores key order', () => {
    expect(deepEqual({ a: 1, b: { c: [1, 2], d: null } }, { b: { d: null, c: [1, 2] }, a: 1 })).toBe(true)
    expect(deepEqual(checklist(), JSON.parse(JSON.stringify(checklist())))).toBe(true)
    expect(deepEqual([], [])).toBe(true)
    expect(deepEqual(null, null)).toBe(true)
  })

  it('T-U-057 tells different values, array order, missing keys and look-alike types apart', () => {
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false)
    expect(deepEqual([1, 2], [2, 1])).toBe(false)
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false)
    expect(deepEqual([], {})).toBe(false)
    expect(deepEqual({ 0: 'a' }, ['a'])).toBe(false)
    expect(deepEqual(null, {})).toBe(false)
    expect(deepEqual(0, false)).toBe(false)
    expect(deepEqual('1', 1)).toBe(false)
    expect(deepEqual(null, 0)).toBe(false)
  })
})

describe(jsonPatch, () => {
  it('T-U-057 a tick and an untick of the same item is no change', () => {
    const baseline = checklist()
    const back = tick(tick(baseline, 4), 4, false)
    expect(jsonPatch(baseline, back)).toStrictEqual([])
    expect(hasChanges({ baseline, current: back })).toBe(false)
  })

  it('T-U-057 two ticks give a patch of exactly those two values', () => {
    const baseline = checklist()
    const current = tick(tick(baseline, 4), 6)
    expect(jsonPatch(baseline, current)).toStrictEqual([
      { op: 'replace', path: '/tasks/4/done', value: true },
      { op: 'replace', path: '/tasks/6/done', value: true },
    ])
    expect(hasChanges({ baseline, current })).toBe(true)
  })

  it('T-U-057 data that differs in key order only gives an empty patch', () => {
    expect(jsonPatch({ a: 1, b: [{ x: 1, y: 2 }] }, { b: [{ y: 2, x: 1 }], a: 1 })).toStrictEqual([])
  })

  it('T-U-057 added and removed keys and items, type changes and a replaced root each lead from the baseline to the current data', () => {
    const cases: Array<[unknown, unknown]> = [
      [{ a: 1, b: 2 }, { a: 1, c: 3 }],
      [{ list: [1, 2, 3] }, { list: [1, 2, 3, 4, 5] }],
      [{ list: [1, 2, 3, 4] }, { list: [9] }],
      [{ list: [1, 2] }, { list: { first: 1 } }],
      [{ value: null }, { value: { nested: [true] } }],
      [[1, 2], { now: 'an object' }],
      ['text', 42],
      [{ 'a/b': 1, 'c~d': { e: 1 } }, { 'a/b': 2, 'c~d': { e: 2 } }],
      [{ rows: [{ id: 1, tags: ['a'] }, { id: 2, tags: [] }] }, { rows: [{ id: 1, tags: [] }, { id: 2, tags: ['b', 'c'] }, { id: 3, tags: [] }] }],
    ]
    for (const [baseline, current] of cases) {
      const patch = jsonPatch(baseline, current)
      expect(patch.length, JSON.stringify(baseline)).toBeGreaterThan(0)
      expect(apply(baseline, patch), JSON.stringify(patch)).toStrictEqual(current)
    }
  })

  it('T-U-057 paths escape "/" and "~" in keys, and the root is the empty path', () => {
    expect(jsonPatch({ 'a/b': 1, 'c~d': 1 }, { 'a/b': 2, 'c~d': 2 })).toStrictEqual([
      { op: 'replace', path: '/a~1b', value: 2 }, { op: 'replace', path: '/c~0d', value: 2 },
    ])
    expect(jsonPatch('text', 42)).toStrictEqual([{ op: 'replace', path: '', value: 42 }])
    expect(jsonPatch({ list: [1, 2, 3] }, { list: [1] })).toStrictEqual([{ op: 'remove', path: '/list/2' }, { op: 'remove', path: '/list/1' }])
  })
})

// Drag and Drop Requirements REQ-005: why a draggable thing is kept under its
// own id. jsonPatch itself is unchanged.
describe('jsonPatch for a moved thing', () => {
  const groups = () => ({
    groups: { g1: { title: 'First', order: 1 }, g2: { title: 'Second', order: 2 }, g3: { title: 'Third', order: 3 } },
    things: {
      t1: { text: 'Thing 1', group: 'g1', order: 1 }, t2: { text: 'Thing 2', group: 'g1', order: 2 }, t3: { text: 'Thing 3', group: 'g1', order: 3 },
      t4: { text: 'Thing 4', group: 'g2', order: 1 }, t5: { text: 'Thing 5', group: 'g2', order: 2 },
    },
  })

  it('Drag and drop T-U-005: moving one thing to another group, keyed by id, gives exactly its group and order', () => {
    const baseline = groups()
    const current = { ...baseline, things: { ...baseline.things, t2: { ...baseline.things.t2, group: 'g2', order: 1.5 } } }
    const patch = jsonPatch(baseline, current)
    expect(patch).toStrictEqual([
      { op: 'replace', path: '/things/t2/group', value: 'g2' },
      { op: 'replace', path: '/things/t2/order', value: 1.5 },
    ])
    expect(apply(baseline, patch)).toStrictEqual(current)
  })

  it('Drag and drop T-U-005: a move inside its group gives one order, and a move into an empty group names no other thing', () => {
    const baseline = groups()
    const above = { ...baseline, things: { ...baseline.things, t2: { ...baseline.things.t2, order: 0.5 } } }
    expect(jsonPatch(baseline, above)).toStrictEqual([{ op: 'replace', path: '/things/t2/order', value: 0.5 }])
    const intoEmpty = { ...baseline, things: { ...baseline.things, t5: { ...baseline.things.t5, group: 'g3', order: 1 } } }
    expect(jsonPatch(baseline, intoEmpty)).toStrictEqual([
      { op: 'replace', path: '/things/t5/group', value: 'g3' },
      { op: 'replace', path: '/things/t5/order', value: 1 },
    ])
    // A drop back where it was is no change at all.
    expect(jsonPatch(baseline, groups())).toStrictEqual([])
  })

  it('Drag and drop T-U-005: a free-form move, keyed by id, gives exactly its x and y', () => {
    const baseline = { things: { a: { text: 'A', x: 40, y: 40 }, b: { text: 'B', x: 220, y: 60 }, c: { text: 'C', x: 120, y: 200 } } }
    const current = { things: { ...baseline.things, a: { ...baseline.things.a, x: 160, y: 120 } } }
    expect(jsonPatch(baseline, current)).toStrictEqual([
      { op: 'replace', path: '/things/a/x', value: 160 },
      { op: 'replace', path: '/things/a/y', value: 120 },
    ])
    // Along one axis only: one value.
    expect(jsonPatch(baseline, { things: { ...baseline.things, c: { ...baseline.things.c, x: 10 } } })).toStrictEqual([{ op: 'replace', path: '/things/c/x', value: 10 }])
  })

  it('Drag and drop T-U-005: the same move with the things in an array rewrites every later index', () => {
    const baseline = { things: ['t1', 't2', 't3', 't4', 't5'].map(id => ({ id, text: `Thing ${id.slice(1)}` })) }
    const [first, ...rest] = baseline.things
    const current = { things: [...rest, first] }
    const patch = jsonPatch(baseline, current)
    // t1 moved to the end: every index holds another thing now.
    expect(patch.map(operation => operation.path)).toStrictEqual(expect.arrayContaining(['/things/0/id', '/things/1/id', '/things/2/id', '/things/3/id', '/things/4/id']))
    expect(patch.length).toBeGreaterThanOrEqual(5)
    expect(apply(baseline, patch)).toStrictEqual(current)
    // A move from the middle: every index from there on.
    const moved = { things: [baseline.things[0], baseline.things[2], baseline.things[3], baseline.things[4], baseline.things[1]] }
    const later = jsonPatch(baseline, moved).map(operation => operation.path)
    expect(later.some(path => path.startsWith('/things/0/'))).toBe(false)
    for (const index of [1, 2, 3, 4]) expect(later, String(index)).toContain(`/things/${index}/id`)
  })
})

describe('the baseline', () => {
  it('T-U-058 the rendered version\'s data block is the baseline, and reports are measured against it', () => {
    const block = checklist()
    let state = versionRendered(block)
    expect(hasChanges(state)).toBe(false)
    state = dataReported(state, tick(block, 4))!
    expect(hasChanges(state)).toBe(true)
    expect(state.baseline).toStrictEqual(block)
    state = dataReported(state, tick(tick(block, 4), 4, false))!
    expect(hasChanges(state)).toBe(false)
  })

  it('T-U-058 after a send the sent data is the baseline, so nothing sent is sent again', () => {
    const block = checklist()
    const sent = tick(tick(block, 4), 6)
    let state = changesSent(dataReported(versionRendered(block), sent), sent)!
    expect(state.baseline).toStrictEqual(sent)
    expect(hasChanges(state)).toBe(false)
    // One more tick: only that one is in the next delta.
    state = dataReported(state, tick(sent, 7))!
    expect(jsonPatch(state.baseline, state.current)).toStrictEqual([{ op: 'replace', path: '/tasks/7/done', value: true }])
    // Unticking something already sent is a change against what was sent.
    state = dataReported(state, tick(sent, 4, false))!
    expect(jsonPatch(state.baseline, state.current)).toStrictEqual([{ op: 'replace', path: '/tasks/4/done', value: false }])
  })

  it('T-U-058 what the user changed while a send was on its way still counts afterwards', () => {
    const block = checklist()
    const sent = tick(block, 4)
    const later = tick(sent, 5)
    const state = changesSent(dataReported(dataReported(versionRendered(block), sent), later), sent)!
    expect(jsonPatch(state.baseline, state.current)).toStrictEqual([{ op: 'replace', path: '/tasks/5/done', value: true }])
  })

  it('T-U-058 a new ready version resets the baseline to its data block and drops what was unsent', () => {
    const block = checklist()
    const unsent = dataReported(versionRendered(block), tick(block, 4))!
    expect(hasChanges(unsent)).toBe(true)
    const next = tick(tick(block, 0, false), 4)
    const state = versionRendered(next)
    expect(state).toStrictEqual({ baseline: next, current: next })
    expect(hasChanges(state)).toBe(false)
  })

  it('T-U-058 a version whose data has another shape starts a new baseline, and changes are measured in the new shape', () => {
    const state = dataReported(changesSent(dataReported(versionRendered(checklist()), tick(checklist(), 1)), tick(checklist(), 1)), tick(checklist(), 3))
    expect(hasChanges(state)).toBe(true)
    const reshaped = { done: ['t1', 't2'], open: ['t3'] }
    let next = versionRendered(reshaped)
    expect(hasChanges(next)).toBe(false)
    next = dataReported(next, { done: ['t1', 't2', 't3'], open: [] })!
    expect(jsonPatch(next.baseline, next.current)).toStrictEqual([{ op: 'add', path: '/done/2', value: 't3' }, { op: 'remove', path: '/open/0' }])
  })

  it('T-U-058 an artifact with no data block never has changes, whatever is reported, sent or discarded', () => {
    expect(dataReported(null, { anything: true })).toBeNull()
    expect(changesSent(null, {})).toBeNull()
    expect(changesDiscarded(null)).toBeNull()
    expect(hasChanges(null)).toBe(false)
  })

  it('T-U-058 discarding gives the changes up without moving the baseline', () => {
    const block = checklist()
    const state = changesDiscarded(dataReported(versionRendered(block), tick(block, 4)))!
    expect(hasChanges(state)).toBe(false)
    expect(state.baseline).toStrictEqual(block)
  })
})
