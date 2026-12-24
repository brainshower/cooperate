// Test Plan: map-panel §4.2
import { afterEach, expect, vi, test } from 'vitest'
import * as atomic from '../writeJsonAtomic'
import { mapOps, executeMapOperation } from './mapOps'
import { operationFixture, human } from './operationFixtures'
import type { MapApplyOp } from '../../shared/maps'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); while (cleanups.length) await cleanups.pop()!() })
async function fixture() { const f = await operationFixture(); cleanups.push(f.close); return f }
test('T-U-5B.2.97 all eight batch shapes commit with a real marker', async () => {
  const f = await fixture(); const result = await mapOps.apply(human, f.store, { map: f.map, ops: [ { op: 'add', parent: f.b, title: 'New' }, { op: 'edit', id: f.a, body: 'Edited' }, { op: 'move', id: f.child, parent: f.b }, { op: 'comment', id: f.a, text: 'Comment' }, { op: 'link', a: f.a, b: f.b, note: 'Together' }, { op: 'unlink', a: f.a, b: f.b }, { op: 'archive', id: f.a }, { op: 'restore', id: f.a } ] })
  expect(result).toStrictEqual({ ok: true, applied: 8, marker: expect.any(String), map: { id: f.map, name: 'Research' }, changes: expect.any(Array) }); await expect((f.found.readNode(f.a))).resolves.toMatchObject({ description: 'Edited', comments: [{ text: 'Comment', author: human.actor.id, timestamp: expect.any(String) }], archived_at: null, links: [] }); expect((await f.found.readNode(f.child)).parent).toBe(f.b); expect((await mapOps.search(human, f.store, { map: f.map, query: 'New' })).nodes).toHaveLength(1)
  expect((await mapOps.history(human, f.store, { map: f.map })).events.slice(-9).map(row => row.action)).toStrictEqual(['node-created', 'node-edited', 'node-moved', 'comment-added', 'node-linked', 'node-unlinked', 'node-archived', 'node-restored', 'handoff-applied']); expect((await mapOps.history(human, f.store, { map: f.map })).events.at(-1)).toMatchObject({ action: 'handoff-applied', marker: result.marker, by: human.actor.id, ops: 8 })
})
test('T-U-5B.2.98 invalid ninth in twenty operations applies nothing', async () => {
  const f = await fixture(); const before = await f.bytes(); const history = await mapOps.history(human, f.store, { map: f.map }); const writes = vi.spyOn(atomic, 'writeTextAtomic'); const ops: MapApplyOp[] = Array.from({ length: 20 }, (_, i) => ({ op: 'edit', id: i === 8 ? 'nod_ffffff' : f.a, body: `Body ${i}` }))
  await expect(executeMapOperation(human, f.store, 'apply', { map: f.map, ops })).resolves.toMatchObject({ ok: false, code: 'no-such-node' }); expect(writes).not.toHaveBeenCalled(); await expect(f.bytes()).resolves.toStrictEqual(before); await expect(mapOps.history(human, f.store, { map: f.map })).resolves.toStrictEqual(history)
})
test('T-U-5B.2.99 batch has one history group', async () => { const f = await fixture(); const result = await mapOps.apply(human, f.store, { map: f.map, ops: [{ op: 'edit', id: f.a, title: 'New' }, { op: 'comment', id: f.b, text: 'Note' }] }); const events = (await mapOps.history(human, f.store, { map: f.map })).events.slice(-3); expect(events).toHaveLength(3); expect(events.map(row => row.group)).toStrictEqual([result.marker, result.marker, result.marker]); expect(events.filter(row => row.action === 'handoff-applied')).toHaveLength(1) })
test('T-U-5B.2.109 ambiguous ninth resolves before any disk mutation', async () => { const f = await fixture(); await mapOps.add(human, f.store, { map: f.map, parent: f.b, title: 'Child' }); const before = await f.bytes(); const ops: MapApplyOp[] = Array.from({ length: 9 }, (_, i) => ({ op: 'edit', id: i === 8 ? 'Child' : f.a, body: 'Changed' })); await expect(executeMapOperation(human, f.store, 'apply', { map: f.map, ops })).resolves.toMatchObject({ ok: false, code: 'ambiguous-node', message: expect.stringContaining('Research › Beta › Child') }); await expect(f.bytes()).resolves.toStrictEqual(before) })
test('T-U-5B.2.110 stale version refuses both edit and move, even with frozen clocks', async () => { const f = await fixture(); const version = (await mapOps.read(human, f.store, { id: f.a })).node!.version; await mapOps.edit(human, f.store, { id: f.a, body: 'Human edit' }); const before = await f.bytes(); expect((await mapOps.read(human, f.store, { id: f.a })).node!.version).not.toBe(version); await expect(executeMapOperation(human, f.store, 'edit', { id: f.a, body: 'Stale', ifVersion: version })).resolves.toMatchObject({ ok: false, code: 'version-conflict' }); await expect(executeMapOperation(human, f.store, 'move', { id: f.a, parent: f.b, ifVersion: version })).resolves.toMatchObject({ ok: false, code: 'version-conflict' }); await expect(f.bytes()).resolves.toStrictEqual(before) })
test('T-U-5B.2.111 stale batch version rolls back the entire batch', async () => { const f = await fixture(); const before = await f.bytes(); await expect(executeMapOperation(human, f.store, 'apply', { map: f.map, ops: [{ op: 'edit', id: f.b, body: 'First' }, { op: 'move', id: f.a, parent: f.b, ifVersion: 'stale' }] })).resolves.toMatchObject({ ok: false, code: 'version-conflict' }); await expect(f.bytes()).resolves.toStrictEqual(before) })

test('removes the addressed map comment, journals it, rejects shifted positions and shifts unread marks', async () => {
  const f = await fixture()
  const { markRead, readMarks, firstUnreadIndex } = await import('../nodes/readMark')
  await mapOps.comment(human, f.store, { id: f.a, text: 'First' })
  await mapOps.comment(human, f.store, { id: f.a, text: 'Second' })
  // Distinct authors and timestamps make the concurrency identity explicit even with a frozen fixture clock.
  await f.found.transaction(draft => {
    const comments = draft.nodes.get(f.a)!.comments
    comments[0].author = 'system:cate'; comments[0].timestamp = '2026-09-16T12:00:00.001Z'
    comments[1].author = 'agent:pi:reader'; comments[1].timestamp = '2026-09-16T12:00:00.002Z'
  })
  await markRead(f.found.folder, human.actor.id, f.a, 0)
  await mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: '2026-09-16T12:00:00.001Z' })
  expect((await f.found.readNode(f.a)).comments).toStrictEqual([{ author: 'agent:pi:reader', text: 'Second', timestamp: '2026-09-16T12:00:00.002Z' }])
  expect((await mapOps.history(human, f.store, { map: f.map })).events.at(-1)).toMatchObject({ action: 'comment-removed', node: f.a, index: 0 })
  expect(firstUnreadIndex(await readMarks(f.found.folder, human.actor.id), f.a, 1)).toBe(0)
  await expect(mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: '2026-09-16T12:00:00.001Z' })).rejects.toMatchObject({ code: 'stale-comment' })
  await expect(mapOps.uncomment(human, f.store, { id: f.a, index: 0 })).rejects.toMatchObject({ code: 'stale-comment' })
  expect((await f.found.readNode(f.a)).comments[0].text).toBe('Second')
  await markRead(f.found.folder, human.actor.id, f.a, 0)
  await mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: '2026-09-16T12:00:00.002Z' })
  await mapOps.comment(human, f.store, { id: f.a, text: 'New unread' })
  expect(firstUnreadIndex(await readMarks(f.found.folder, human.actor.id), f.a, 1)).toBe(0)
})

test('map can distinguish comments sharing a timestamp by expected author and text', async () => {
  const f = await fixture()
  const first = (await mapOps.comment(human, f.store, { id: f.a, text: 'First' })).node!.comments[0]
  await mapOps.comment(human, f.store, { id: f.a, text: 'Second' })
  await expect(mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: first.timestamp })).rejects.toMatchObject({ code: 'stale-comment' })
  await mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: first.timestamp, author: first.author, text: first.text })
  expect((await f.found.readNode(f.a)).comments).toStrictEqual([{ ...first, text: 'Second' }])
  await expect(mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: first.timestamp, author: first.author, text: first.text })).rejects.toMatchObject({ code: 'stale-comment' })
})
test('map publishes the committed deletion when a read-mark write fails', async () => {
  const f = await fixture()
  const marks = await import('../nodes/readMark')
  const added = await mapOps.comment(human, f.store, { id: f.a, text: 'First' })
  await marks.markRead(f.found.folder, human.actor.id, f.a, 0)
  const original = atomic.writeTextAtomic
  vi.spyOn(atomic, 'writeTextAtomic').mockImplementation(async (file, text) => {
    if (String(file).includes('.seen')) throw new Error('sidecar failure')
    return original(file, text)
  })
  await expect(mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: added.node!.comments[0].timestamp })).rejects.toThrow('sidecar failure')
  expect(f.found.read().nodes.find(node => node.id === f.a)!.comment_count).toBe(0)
  expect((await f.found.readNode(f.a)).comments).toStrictEqual([])
  expect((await mapOps.history(human, f.store, { map: f.map })).events.at(-1)!.action).toBe('comment-removed')
})

test('map_apply reports map and one change per op with breadcrumbs', async () => {
  const f = await fixture()
  const result = await mapOps.apply(human, f.store, { map: f.map, ops: [
    { op: 'add', parent: f.child, title: 'Grandchild', body: 'G' },
    { op: 'add', parent: null, title: 'Top' },
    { op: 'edit', id: f.b, title: 'Beta2', body: '' },
    { op: 'move', id: f.child, parent: f.b },
    { op: 'move', id: f.child, parent: null },
    { op: 'move', ids: [f.a, f.b], position: 'top' },
    { op: 'comment', id: f.a, text: 'Hi' },
    { op: 'link', a: f.a, b: f.b, note: 'Pair' },
    { op: 'unlink', a: f.a, b: f.b },
    { op: 'archive', id: f.child },
    { op: 'restore', id: f.child },
  ] })
  const ref = (id: string, title: string, path: string[] = []) => ({ id, title, path })
  const alpha = ref(f.a, 'Alpha'); const beta = ref(f.b, 'Beta2')
  expect(result.map).toStrictEqual({ id: f.map, name: 'Research' })
  expect(result.changes).toStrictEqual([
    { op: 'add', node: ref(expect.any(String) as unknown as string, 'Grandchild', ['Alpha', 'Child']), parent: ref(f.child, 'Child', ['Alpha']) },
    { op: 'add', node: ref(expect.any(String) as unknown as string, 'Top'), parent: null },
    { op: 'edit', node: beta, previous: { title: 'Beta' }, title: 'Beta2' },
    { op: 'move', node: ref(f.child, 'Child', ['Beta2']), from: alpha, to: beta, sameParent: false },
    { op: 'move', node: ref(f.child, 'Child'), from: beta, to: null, sameParent: false },
    { op: 'move', node: alpha, from: null, to: null, sameParent: true },
    { op: 'move', node: beta, from: null, to: null, sameParent: true },
    { op: 'comment', node: alpha, text: 'Hi' },
    { op: 'link', node: alpha, other: beta, note: 'Pair' },
    { op: 'unlink', node: alpha, other: beta },
    { op: 'archive', node: ref(f.child, 'Child'), parent: null },
    { op: 'restore', node: ref(f.child, 'Child'), parent: null },
  ])
})
test('map_apply edit previous carries only changed fields, and search/changes name the map', async () => {
  const f = await fixture()
  const result = await mapOps.apply(human, f.store, { map: f.map, ops: [{ op: 'edit', id: f.a, title: 'Alpha', body: 'New body' }] })
  expect(result.changes).toStrictEqual([{ op: 'edit', node: { id: f.a, title: 'Alpha', path: [] }, previous: { body: '' }, body: 'New body' }])
  expect((await mapOps.search(human, f.store, { map: f.map, query: 'Alpha' })).map).toStrictEqual({ id: f.map, name: 'Research' })
  expect((await mapOps.changes(human, f.store, { map: f.map })).map).toStrictEqual({ id: f.map, name: 'Research' })
})
