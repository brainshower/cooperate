// Map operations — lifecycle, permissions and node changes
// Test Plans: map-panel §4.2, map-board-nav-open §2
// NO-TRACE: Legacy cases exercise the map operations contract.
import { movePlacementCases, invalidMovePositions } from '../nodes/moveTestCases'
import fs from 'fs/promises'
import { readFileSync } from 'fs'
import path from 'path'
import { afterEach, expect, vi, test } from 'vitest'
import * as atomic from '../writeJsonAtomic'
import { mapOps, executeMapOperation, acceptJoin } from './mapOps'
import { operationFixture, human, agent } from './operationFixtures'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); while (cleanups.length) await cleanups.pop()!() })
async function fixture() { const f = await operationFixture(); cleanups.push(f.close); return f }
test('add insertion anchors persist first, middle, and last sibling order', async () => {
  const f = await fixture()
  const first = (await mapOps.add(human, f.store, { map: f.map, parent: f.a, title: 'First', after: null })).node!
  await mapOps.add(human, f.store, { map: f.map, parent: f.a, title: 'Middle', after: first.id })
  await mapOps.add(human, f.store, { map: f.map, parent: f.a, title: 'Last', after: f.child })
  await f.found.reload()
  const shown = await mapOps.show(human, f.store, { map: f.map, depth: 3 })
  expect(shown.nodes.filter(node => node.parent === f.a).map(node => node.title)).toStrictEqual(['First', 'Middle', 'Child', 'Last'])
})
async function agentMapFixture() {
  const f = await fixture()
  const { map } = await mapOps.create(agent, f.store, { name: 'Agent research' })
  const found = f.store.resolveMap(map.id)
  return { ...f, map: map.id, found }
}
test('T-U-5B.2.124 create seeds an agent owner before any write', async () => {
  const f = await agentMapFixture()
  expect(f.found.read().map).toMatchObject({ owner: agent.actor.id, participants: [agent.actor.id] })
  await f.found.reload()
  expect(f.found.read().map.participants).toStrictEqual([agent.actor.id])
  expect((await mapOps.history(agent, f.store, { map: f.map })).events.map(event => event.action)).toStrictEqual(['map-created'])
})
test('T-U-5B.2.125 remove refuses the map owner and preserves membership', async () => {
  const f = await agentMapFixture()
  await expect(executeMapOperation(agent, f.store, 'remove', { map: f.map, actor: agent.actor.id })).resolves.toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('Cannot remove the map owner') })
  await f.found.reload()
  expect(f.found.read().map.participants).toStrictEqual([agent.actor.id])
  expect((await mapOps.history(agent, f.store, { map: f.map })).events.filter(event => event.action === 'participant-removed')).toStrictEqual([])
})
test('T-U-5B.2.126 first human write joins exactly once and a second write emits no membership event', async () => {
  const f = await agentMapFixture()
  const { node } = await mapOps.add(agent, f.store, { map: f.map, parent: null, title: 'Evidence' })
  expect(f.found.read().map.participants).not.toContain(human.actor.id)
  await expect(mapOps.comment(human, f.store, { id: node!.id, text: 'First contribution' })).resolves.toMatchObject({ ok: true })
  await f.found.reload()
  expect(f.found.read().map.participants).toStrictEqual([agent.actor.id, human.actor.id])
  const first = (await mapOps.history(agent, f.store, { map: f.map })).events.filter(event => event.action === 'participant-added')
  expect(first).toStrictEqual([expect.objectContaining({ actor: human.actor.id, participant: human.actor.id })])
  await expect(mapOps.comment(human, f.store, { id: node!.id, text: 'Second contribution' })).resolves.toMatchObject({ ok: true })
  await f.found.reload()
  expect(f.found.read().map.participants).toStrictEqual([agent.actor.id, human.actor.id])
  expect((await mapOps.history(agent, f.store, { map: f.map })).events.filter(event => event.action === 'participant-added')).toStrictEqual(first)
  expect((await f.found.readNode(node!.id)).comments).toHaveLength(2)
})
test('T-U-5B.2.127 read search show and export grant no membership and emit no event', async () => {
  const f = await agentMapFixture()
  await mapOps.add(agent, f.store, { map: f.map, parent: null, title: 'Evidence' })
  const before = (await mapOps.history(agent, f.store, { map: f.map })).events
  for (const verb of ['read', 'search', 'show', 'export'] as const) {
    await expect(executeMapOperation(human, f.store, verb, verb === 'search' ? { map: f.map, query: 'Evidence' } : { map: f.map })).resolves.toMatchObject({ ok: true })
    await f.found.reload()
    expect(f.found.read().map.participants).toStrictEqual([agent.actor.id])
    expect((await mapOps.history(agent, f.store, { map: f.map })).events).toStrictEqual(before)
  }
})
test('T-U-5B.2.128 refused human write rolls back membership events and map bytes', async () => {
  const f = await agentMapFixture()
  const { node } = await mapOps.add(agent, f.store, { map: f.map, parent: null, title: 'Evidence' })
  const file = path.join(f.found.folder, 'map.yaml')
  const before = await fs.readFile(file)
  // Self-link is refused inside applyOne, after joinOnWrite has changed the draft.
  await expect(executeMapOperation(human, f.store, 'link', { map: f.map, a: node!.id, b: node!.id })).resolves.toMatchObject({ ok: false, code: 'link-self' })
  expect(f.found.read().map.participants).not.toContain(human.actor.id)
  await f.found.reload()
  expect(f.found.read().map.participants).toStrictEqual([agent.actor.id])
  expect((await mapOps.history(agent, f.store, { map: f.map })).events.filter(event => event.action === 'participant-added')).toHaveLength(0)
  await expect(fs.readFile(file)).resolves.toStrictEqual(before)
})
async function forty(f: Awaited<ReturnType<typeof fixture>>) { await mapOps.apply(human, f.store, { map: f.map, ops: Array.from({ length: 40 }, (_, i) => ({ op: 'add', parent: f.child, title: `Descendant ${i}` })) }) }
test('T-U-5B.2.16 archive writes only the named node file, never moves descendants', async () => {
  const f = await fixture(); await forty(f); const before = await f.bytes(); const spy = vi.spyOn(atomic, 'writeTextAtomic')
  await mapOps.archive(human, f.store, { id: f.a }); const after = await f.bytes()
  expect(spy.mock.calls.filter(([file]) => file.endsWith('.node.md'))).toHaveLength(1); expect(Object.keys(after)).toStrictEqual(Object.keys(before)); expect(Object.keys(before).filter(name => before[name] !== after[name])).toStrictEqual(['alpha.node.md'])
})
test('T-U-5B.2.17 archive hides descendants without stamping them', async () => { const f = await fixture(); await mapOps.archive(human, f.store, { id: f.a }); expect((await mapOps.show(human, f.store, { map: f.map })).nodes.map(node => node.id)).toStrictEqual([f.b]); expect((await f.found.readNode(f.child)).archived_at).toBeNull() })
test('T-U-5B.2.18 independently archived child stays archived after ancestor restore', async () => { const f = await fixture(); await mapOps.archive(human, f.store, { id: f.child }); await mapOps.archive(human, f.store, { id: f.a }); await mapOps.restore(human, f.store, { id: f.a }); expect((await mapOps.show(human, f.store, { map: f.map })).nodes.map(node => node.id)).toStrictEqual([f.a, f.b]) })
test('T-U-5B.2.19 archived children are excluded from child counts', async () => { const f = await fixture(); expect((await mapOps.read(human, f.store, { id: f.a })).node!.child_count).toBe(1); await mapOps.archive(human, f.store, { id: f.child }); expect((await mapOps.read(human, f.store, { id: f.a, archived: true })).node!.child_count).toBe(0) })
test('T-U-5B.2.20 archive retains parent and order', async () => { const f = await fixture(); const before = await f.found.readNode(f.child); await mapOps.archive(human, f.store, { id: f.child }); await expect(f.found.readNode(f.child)).resolves.toMatchObject({ parent: before.parent, order: before.order }) })
test('T-U-5B.2.21 restore brings the subtree back', async () => { const f = await fixture(); await mapOps.archive(human, f.store, { id: f.a }); await mapOps.restore(human, f.store, { id: f.a }); expect((await mapOps.show(human, f.store, { map: f.map })).nodes.map(node => node.id)).toStrictEqual([f.a, f.child, f.b]) })
test('T-U-5B.2.22 nonhuman delete is refused', async () => { const f = await fixture(); await mapOps.invite(human, f.store, { map: f.map, actor: agent.actor.id }); await expect(executeMapOperation(agent, f.store, 'delete', { id: f.a })).resolves.toMatchObject({ ok: false, code: 'human-only' }); await expect(f.found.readNode(f.a)).resolves.toBeDefined() })
test('T-U-5B.2.41 adds at depth eight', async () => { const f = await fixture(); let parent = f.child; for (let depth = 3; depth <= 8; depth++) parent = (await mapOps.add(human, f.store, { parent, title: `Depth ${depth}` })).node!.id; expect((await mapOps.read(human, f.store, { id: parent })).node!.path.split(' › ')).toHaveLength(9) })
test('T-U-5B.2.79 move writes one file and takes forty descendants', async () => { const f = await fixture(); await forty(f); const before = await f.bytes(); const spy = vi.spyOn(atomic, 'writeTextAtomic'); await mapOps.move(human, f.store, { id: f.a, parent: f.b }); expect(spy.mock.calls.filter(([file]) => file.endsWith('.node.md'))).toHaveLength(1); const after = await f.bytes(); expect(Object.keys(before).filter(name => before[name] !== after[name])).toStrictEqual(['alpha.node.md']); expect((await mapOps.read(human, f.store, { id: f.b })).nodes).toHaveLength(43); await mapOps.move(human, f.store, { id: f.a, parent: null }); await mapOps.move(human, f.store, { id: f.a, parent: null, after: null }); expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.a, f.b]) })
test('T-U-5B.2.80 cycle move is refused without writes', async () => { const f = await fixture(); const before = await f.bytes(); await expect(executeMapOperation(human, f.store, 'move', { id: f.a, parent: f.child })).resolves.toMatchObject({ ok: false, code: 'would-cycle' }); await expect(f.bytes()).resolves.toStrictEqual(before) })
test('T-U-5B.2.90 every implemented write has a success envelope; handoff methods enforce store lookup', async () => {
  const f = await fixture(); const args = { map: f.map }
  const results = [await mapOps.create(human, f.store, { name: 'Second' }), await mapOps.open(human, f.store, { path: f.found.folder }), await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'Added' }), await mapOps.move(human, f.store, { id: f.a, parent: null }), await mapOps.link(human, f.store, { a: f.a, b: f.b }), await mapOps.unlink(human, f.store, { a: f.a, b: f.b }), await mapOps.archive(human, f.store, { id: f.a }), await mapOps.restore(human, f.store, { id: f.a }), await mapOps.apply(human, f.store, { map: f.map, ops: [] }), await mapOps.join(agent, { ...f.store, requestJoin: async () => ({ interruptId: 'join_1' }) }, { map: f.map, narrative: 'I can help' }), await mapOps.edit(human, f.store, { id: f.a, body: 'New' }), await mapOps.comment(human, f.store, { id: f.a, text: 'Note' }), await mapOps.rename(human, f.store, { ...args, name: 'Renamed' }), await mapOps.settings(human, f.store, { ...args, visibility: 'private' }), await mapOps.invite(human, f.store, { ...args, actor: agent.actor.id }), await mapOps.remove(human, f.store, { ...args, actor: agent.actor.id }), await mapOps.archiveMap(human, f.store, args), await mapOps.settings(human, f.store, { ...args, unarchive: true }), await mapOps.delete(human, f.store, { id: f.a }), await mapOps.deleteMap(human, f.store, args)]
  for (const result of results) expect(result.ok).toBe(true)
  // REQ007/049: handoff verbs now run and reject the deleted map.
  for (const verb of ['changes', 'release', 'seen'] as const) await expect(executeMapOperation(human, f.store, verb, verb === 'seen' ? { map: f.map, id: '0000-00-00:0' } : { map: f.map })).resolves.toMatchObject({ ok: false, code: 'no-such-map' })
})
test('T-U-5B.2.100 archived defaults off for every read verb', async () => { const f = await fixture(); await mapOps.archive(human, f.store, { id: f.a }); expect((await mapOps.show(human, f.store, { map: f.map })).nodes).toHaveLength(1); expect((await mapOps.read(human, f.store, { map: f.map })).nodes).toHaveLength(1); expect((await mapOps.search(human, f.store, { map: f.map, query: 'Alpha' })).nodes).toStrictEqual([]); expect((await mapOps.export(human, f.store, { map: f.map })).markdown).not.toContain(f.a); await mapOps.archiveMap(human, f.store, { map: f.map }); expect((await mapOps.list(human, f.store, {})).maps).toStrictEqual([]); expect((await mapOps.list(human, f.store, { archived: true })).maps).toHaveLength(1) })
test('T-U-5B.2.101 reads report excluded archive matches', async () => { const f = await fixture(); await mapOps.archive(human, f.store, { id: f.a }); expect((await mapOps.show(human, f.store, { map: f.map })).archivedMatches).toBe(2); expect((await mapOps.read(human, f.store, { id: f.a })).archivedMatches).toBe(2); expect((await mapOps.search(human, f.store, { map: f.map, query: 'Alpha' })).archivedMatches).toBe(1) })
test('T-U-5B.2.102 zero counts are absent', async () => { const f = await fixture(); for (const result of [await mapOps.list(human, f.store, {}), await mapOps.show(human, f.store, { map: f.map }), await mapOps.read(human, f.store, { id: f.a }), await mapOps.search(human, f.store, { map: f.map, query: 'none' }), await mapOps.export(human, f.store, { map: f.map })]) expect(result).not.toHaveProperty('archivedMatches') })
test('T-U-5B.2.104 read/search/changes return ids and search examines titles only', async () => { const f = await fixture(); const before = await mapOps.changes(human, f.store, { map: f.map }); await mapOps.edit(human, f.store, { id: f.a, body: 'Secret body needle' }); expect((await mapOps.changes(human, f.store, { map: f.map, since: before.cursor })).nodes.map(node => node.id)).toStrictEqual([f.a]); expect((await mapOps.read(human, f.store, { id: f.a })).node!.id).toBe(f.a); expect((await mapOps.search(human, f.store, { map: f.map, query: 'alpha' })).nodes.map(node => node.id)).toStrictEqual([f.a]); expect((await mapOps.search(human, f.store, { map: f.map, query: 'needle' })).nodes).toStrictEqual([]) })
test('T-U-5B.2.105 related entries carry id title and path', async () => { const f = await fixture(); await mapOps.link(human, f.store, { a: f.child, b: f.b, note: 'Evidence' }); expect((await mapOps.read(human, f.store, { id: f.child })).node!.related).toStrictEqual([{ id: f.b, title: 'Beta', path: 'Research › Beta', note: 'Evidence' }]) })
test('T-U-5B.2.107 refusal table and idempotent rows', async () => {
  const f = await fixture(); await mapOps.add(human, f.store, { map: f.map, parent: f.b, title: 'Child' })
  const cases = [ [{ a: 'nod_ffffff', b: f.b }, 'no-such-node'], [{ a: 'Absent', b: f.b }, 'no-such-node'], [{ a: 'Child', b: f.b }, 'ambiguous-node'], [{ a: f.a, b: f.a }, 'link-self'], [{ a: f.a, b: f.child }, 'link-containment'] ] as const
  for (const [args, code] of cases) await expect(executeMapOperation(human, f.store, 'link', { map: f.map, ...args })).resolves.toMatchObject({ ok: false, code })
  await expect((executeMapOperation(human, f.store, 'link', { map: f.map, a: 'Child', b: f.b }))).resolves.toMatchObject({ message: expect.stringContaining('Research › Beta › Child') })
  await mapOps.link(human, f.store, { a: f.a, b: f.b }); expect((await mapOps.link(human, f.store, { a: f.a, b: f.b })).ok).toBe(true); expect((await mapOps.unlink(human, f.store, { a: f.child, b: f.b })).ok).toBe(true)
})
test('T-U-5B.2.108 duplicate titles are retained at any depth', async () => { const f = await fixture(); await expect(mapOps.add(human, f.store, { map: f.map, parent: null, title: 'Alpha' })).resolves.toMatchObject({ ok: true }); const duplicate = (await mapOps.search(human, f.store, { map: f.map, query: 'Alpha' })).nodes.find(node => node.id !== f.a); expect(duplicate?.id).toBeDefined(); expect((await mapOps.search(human, f.store, { map: f.map, query: 'Alpha' })).nodes).toHaveLength(2) })
test('T-U-5B.2.112 operations do not acquire or expose board claim locks', async () => { const source = readFileSync(new URL('./mapOps.ts', import.meta.url), 'utf8'); expect(source).not.toMatch(/withLocks|lockStore|acquireLock|waitForLock|holderVerbs/); const f = await fixture(); await expect(mapOps.show(human, f.store, { map: f.map })).resolves.not.toHaveProperty('locks') })
test('T-U-5B.2.122 T-U-5B.2.110 unrelated operations preserve orphan disk parents, and versions survive view projection', async () => { const f = await fixture(); const file = path.join(f.found.folder, 'alpha.node.md'); await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('parent: null', 'parent: nod_ffffff')); await f.found.reload(); const before = await fs.readFile(file, 'utf8'); const version = (await mapOps.read(human, f.store, { id: f.a })).node!.version; await mapOps.edit(human, f.store, { id: f.b, body: 'other' }); await expect(fs.readFile(file, 'utf8')).resolves.toBe(before); await mapOps.edit(human, f.store, { id: f.a, body: 'orphan edit', ifVersion: version }); expect((await f.found.readNodeRaw(f.a)).parent).toBe('nod_ffffff'); await mapOps.move(human, f.store, { id: f.a, parent: null }); expect((await f.found.readNodeRaw(f.a)).parent).toBeNull() })
test.each(['', '   '])('T-U-5B.2.08 unrestricted title %j survives validated add edit and apply on disk', async title => {
  const f = await fixture()
  const added = await executeMapOperation(human, f.store, 'add', { map: f.map, parent: null, title })
  expect(added).toMatchObject({ ok: true, node: { id: expect.stringMatching(/^nod_/), title } })
  if (!added.ok || !('node' in added) || !added.node) throw new Error('Missing added node')
  await expect(f.found.readNodeRaw(added.node.id)).resolves.toMatchObject({ id: added.node.id, title })
  await expect(executeMapOperation(human, f.store, 'edit', { id: f.a, title })).resolves.toMatchObject({ ok: true })
  await expect(f.found.readNodeRaw(f.a)).resolves.toMatchObject({ id: f.a, title })
  await expect(executeMapOperation(human, f.store, 'apply', { map: f.map, ops: [{ op: 'add', parent: f.b, title }, { op: 'edit', id: f.b, title }] })).resolves.toMatchObject({ ok: true, applied: 2 })
  await f.found.reload()
  await expect(f.found.readNodeRaw(f.b)).resolves.toMatchObject({ id: f.b, title })
  const children = (await mapOps.show(human, f.store, { map: f.map })).nodes.filter(n => n.parent === f.b)
  expect(children).toHaveLength(1)
  await expect(f.found.readNodeRaw(children[0].id)).resolves.toMatchObject({ title, parent: f.b })
  expect((await mapOps.history(human, f.store, { map: f.map })).events.slice(-5).map(e => e.action)).toStrictEqual(['node-created', 'node-edited', 'node-created', 'node-edited', 'handoff-applied'])
  for (const args of [{ parent: null }, { parent: null, title: 3 }, { parent: '', title }]) await expect(executeMapOperation(human, f.store, 'add', { map: f.map, ...args } as never)).resolves.toMatchObject({ ok: false, code: 'bad-args' })
  await expect(executeMapOperation(human, f.store, 'rename', { map: f.map, name: '' })).resolves.toMatchObject({ ok: false, code: 'bad-args' })
})
test.each(['edit', 'apply'] as const)('T-U-5B.2.08 validated %s independently accepts empty and whitespace titles', async operation => {
  const f = await fixture()
  for (const title of ['', '   ']) {
    const args = operation === 'edit' ? { id: f.a, title } : { map: f.map, ops: [{ op: 'add', parent: f.a, title }, { op: 'edit', id: f.a, title }] }
    await expect(executeMapOperation(human, f.store, operation, args as never)).resolves.toMatchObject({ ok: true })
    await expect(f.found.readNodeRaw(f.a)).resolves.toMatchObject({ title })
  }
})

test('private discovery reveals only identity, permits joining, and protects content until approval', async () => {
  const f = await fixture()
  await mapOps.settings(human, f.store, { map: f.map, visibility: 'private' })
  expect((await mapOps.list(agent, f.store, {})).maps).toStrictEqual([{ id: f.map, name: 'Research', visibility: 'private', archived_at: null, access: 'request-required' }])
  for (const operation of ['read', 'history', 'changes'] as const) await expect(executeMapOperation(agent, f.store, operation, { map: f.map })).resolves.toMatchObject({ ok: false, code: 'not-participant' })
  await expect(executeMapOperation(agent, f.store, 'add', { map: f.map, parent: null, title: 'Denied' })).resolves.toMatchObject({ ok: false, code: 'not-participant' })
  let pending = false
  const requestJoin = vi.fn(async () => { const existing = pending; await Promise.resolve(); pending = true; return { interruptId: 'join_private', existing } })
  const store = { ...f.store, requestJoin }
  const results = await Promise.all([mapOps.join(agent, store, { map: 'Research', narrative: 'Help' }), mapOps.join(agent, store, { map: f.map, narrative: 'Help' })])
  expect(results.map(result => result.existing)).toStrictEqual([false, true])
  await expect(acceptJoin(agent, store, { map: f.map, actor: agent.actor.id, interruptId: 'join_private' })).rejects.toMatchObject({ code: 'human-only' })
  await acceptJoin(human, store, { map: f.map, actor: agent.actor.id, interruptId: 'join_private' })
  await acceptJoin(human, store, { map: f.map, actor: agent.actor.id, interruptId: 'join_private' })
  expect(f.found.read().map.participants.filter(id => id === agent.actor.id)).toHaveLength(1)
  expect((await mapOps.list(agent, store, {})).maps[0]).toMatchObject({ access: 'participant', owner: human.actor.id, visibility: 'private' })
  await expect(mapOps.add(agent, store, { map: f.map, parent: null, title: 'Allowed' })).resolves.toMatchObject({ ok: true })
  await mapOps.archiveMap(human, store, { map: f.map })
  await expect(acceptJoin(human, store, { map: f.map, actor: 'agent:pi:late', interruptId: 'join_late' })).rejects.toMatchObject({ code: 'bad-args' })
})

test('join name resolution includes private collisions while explicit IDs remain usable', async () => {
  const f = await fixture()
  await mapOps.create(human, f.store, { name: 'Research', at: 'other-research', visibility: 'private' })
  const store = { ...f.store, requestJoin: async () => ({ interruptId: 'join_exact' }) }
  await expect(mapOps.join(agent, store, { map: 'Research', narrative: 'Help' })).rejects.toMatchObject({ code: 'ambiguous-map' })
  await expect(mapOps.join(agent, store, { map: f.map, narrative: 'Help' })).resolves.toMatchObject({ interruptId: 'join_exact' })
})

test('private explicit map access returns only actionable identity and preserves files, history and membership', async () => {
  const f = await fixture()
  await mapOps.settings(human, f.store, { map: f.map, visibility: 'private', description: 'Confidential description' })
  const requestJoin = vi.fn(); const store = { ...f.store, requestJoin }
  const before = await f.bytes(); const config = JSON.stringify(f.found.read().map)
  const descriptor = await fs.readFile(path.join(f.found.folder, 'map.yaml'), 'utf8')
  const history = await mapOps.history(human, store, { map: f.map })
  const readNode = vi.spyOn(f.found, 'readNodeRaw')
  const failure = { ok: false, code: 'not-participant', message: `Map "Research" (${f.map}) is private; request access with map_join (CLI: cooperate map join) and provide a narrative. Access requires human approval.` }
  for (const reference of [f.map, 'rEsEaRcH']) {
    for (const verb of ['read', 'history', 'changes'] as const) await expect(executeMapOperation(agent, store, verb, { map: reference })).resolves.toStrictEqual(failure)
    await expect(executeMapOperation(agent, store, 'add', { map: reference, parent: null, title: 'Denied' })).resolves.toStrictEqual(failure)
  }
  await expect(executeMapOperation(agent, store, 'read', { id: f.map })).resolves.toStrictEqual(failure)
  await expect(executeMapOperation(agent, store, 'read', { id: f.a })).resolves.toMatchObject({ code: 'no-such-node' })
  await expect(executeMapOperation(agent, store, 'read', { id: 'Alpha' })).resolves.toMatchObject({ code: 'no-such-node' })
  await expect(executeMapOperation(agent, store, 'read', {})).resolves.toMatchObject({ code: 'no-such-map' })
  expect(readNode).not.toHaveBeenCalled(); expect(requestJoin).not.toHaveBeenCalled()
  await expect(f.bytes()).resolves.toStrictEqual(before); expect(JSON.stringify(f.found.read().map)).toBe(config)
  await expect(fs.readFile(path.join(f.found.folder, 'map.yaml'), 'utf8')).resolves.toBe(descriptor)
  await expect(mapOps.history(human, store, { map: f.map })).resolves.toStrictEqual(history)
})

test('map discovery preserves readable matches, missing IDs and archived names, and safely disambiguates private names', async () => {
  const f = await fixture()
  const twin = (await mapOps.create(human, f.store, { name: 'Research', at: 'secret-folder', visibility: 'private' })).map
  expect((await mapOps.read(agent, f.store, { map: 'Research' })).map.id).toBe(f.map)
  await mapOps.settings(human, f.store, { map: f.map, visibility: 'private' })
  const ambiguous = await executeMapOperation(agent, f.store, 'read', { map: 'Research' })
  expect(ambiguous).toStrictEqual({ ok: false, code: 'ambiguous-map', message: `Ambiguous map Research: ${f.map} (Research), ${twin.id} (Research)` })
  await expect(mapOps.join(agent, f.store, { map: 'Research', narrative: 'Help' })).rejects.toMatchObject({ message: (ambiguous as { message: string }).message })
  await mapOps.archiveMap(human, f.store, { map: twin.id })
  await expect(executeMapOperation(agent, f.store, 'read', { map: 'Research' })).resolves.toMatchObject({ code: 'not-participant', message: expect.stringContaining(f.map) })
  await mapOps.archiveMap(human, f.store, { map: f.map })
  await expect(executeMapOperation(agent, f.store, 'read', { map: 'Research' })).resolves.toMatchObject({ code: 'no-such-map' })
  await expect(executeMapOperation(agent, f.store, 'read', { map: f.map })).resolves.toMatchObject({ code: 'not-participant' })
  await mapOps.create(human, f.store, { name: 'map_ffffff', at: 'id-shaped-name', visibility: 'private' })
  await expect(executeMapOperation(agent, f.store, 'read', { map: 'map_ffffff' })).resolves.toMatchObject({ code: 'no-such-map' })
})

// Voice Interface REQ-020 c10: a voice conversation's agent
// acts with the human's own map access — no map_join, no approval.
const voiceAgent = { actor: { id: 'cate-agent:ws:cate-direct:voice-1', kind: 'agent' as const, displayName: 'Voice' }, sessionKey: 'cate-direct:voice-1', humanAccess: true }
test('T-U-071 (REQ-020 c10) a voice agent reads and edits a map the human made, in its first call, with no join and no approval', async () => {
  const f = await fixture()
  const plain = { ...voiceAgent, humanAccess: undefined }
  // Without the human's access, the same agent may not write: it would have to ask to join.
  await expect(executeMapOperation(plain, f.store, 'apply', { map: f.map, ops: [{ op: 'add', parent: f.a, title: 'Bugs' }] })).resolves.toMatchObject({ ok: false, code: 'not-participant' })
  await mapOps.settings(human, f.store, { map: f.map, visibility: 'private' })
  await expect(executeMapOperation(plain, f.store, 'apply', { map: f.map, ops: [{ op: 'add', parent: f.a, title: 'Bugs' }] })).resolves.toMatchObject({ ok: false, code: 'not-participant' })
  const applied = await executeMapOperation(voiceAgent, f.store, 'apply', { map: f.map, ops: [{ op: 'add', parent: f.a, title: 'Bugs' }] })
  expect(applied).toMatchObject({ ok: true, applied: 1 })
  expect((await mapOps.read(human, f.store, { id: f.a })).node!.child_count).toBe(2)
  // Nothing was joined or requested: membership is unchanged and the edit is the agent's.
  await f.found.reload()
  expect(f.found.read().map.participants).not.toContain(voiceAgent.actor.id)
  const events = (await mapOps.history(human, f.store, { map: f.map })).events
  expect(events.filter(event => ['participant-added', 'participant-requested'].includes(event.action) && event.actor === voiceAgent.actor.id)).toStrictEqual([])
  expect(events.find(event => event.action === 'node-created' && event.actor === voiceAgent.actor.id)).toBeTruthy()
  // It sees the map as a participant would, and map_join has nothing to ask for.
  expect((await mapOps.list(voiceAgent, f.store, {})).maps.find(map => map.id === f.map)).toMatchObject({ access: 'participant' })
  const requestJoin = vi.fn()
  await expect(executeMapOperation(voiceAgent, { ...f.store, requestJoin } as never, 'join', { map: f.map, narrative: 'Split it' })).resolves.toMatchObject({ ok: false, code: 'already-participant' })
  expect(requestJoin).not.toHaveBeenCalled()
})
test('T-U-071 (REQ-020 c10) the human\'s access grants nothing the human lacks and no human-only or owner-only verb', async () => {
  const f = await fixture()
  await expect(executeMapOperation(voiceAgent, f.store, 'deleteMap', { map: f.map })).resolves.toMatchObject({ ok: false, code: 'human-only' })
  await expect(executeMapOperation(voiceAgent, f.store, 'archiveMap', { map: f.map })).resolves.toMatchObject({ ok: false, code: 'owner-only' })
  // An archived map is closed to the human's own writes, and so to the agent's.
  await mapOps.archiveMap(human, f.store, { map: f.map })
  await expect(executeMapOperation(voiceAgent, f.store, 'apply', { map: f.map, ops: [{ op: 'add', parent: null, title: 'Late' }] })).resolves.toMatchObject({ ok: false })
})

test('positional map groups insert in request order after removing selected siblings', async () => {
  const f = await fixture()
  const c = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'C' })).node!.id
  const d = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'D' })).node!.id
  const result = await mapOps.move(human, f.store, { ids: [c, f.a], position: 2 })
  expect(result.nodes!.map(node => node.id)).toStrictEqual([c, f.a])
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.b, c, f.a, d])
  expect((await f.found.readNodeRaw(f.child)).parent).toBe(f.a)
  expect((await mapOps.history(human, f.store, { map: f.map })).events.slice(-2).map(row => row.action)).toStrictEqual(['node-reordered', 'node-reordered'])
})
test('map groups gather mixed parents and apply counts operations rather than nodes', async () => {
  const f = await fixture()
  const result = await mapOps.apply(human, f.store, { map: f.map, ops: [{ op: 'move', ids: [f.child, f.b], parent: null, position: 'top' }] })
  expect(result.applied).toBe(1)
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.child, f.b, f.a])
  expect((await mapOps.history(human, f.store, { map: f.map })).events.slice(-3, -1).map(row => row.action)).toStrictEqual(['node-moved', 'node-reordered'])
})
test('map positions count visible siblings and preserve archived ordering', async () => {
  const f = await fixture()
  await mapOps.archive(human, f.store, { id: f.b })
  const archived = await f.found.readNodeRaw(f.b)
  await mapOps.move(human, f.store, { id: f.child, parent: null, position: 2 })
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.a, f.child])
  await expect(f.found.readNodeRaw(f.b)).resolves.toStrictEqual(archived)
  await expect(mapOps.move(human, f.store, { id: f.child, position: 3 })).rejects.toMatchObject({ code: 'bad-args' })
})
test('invalid map group requests leave node bytes and history unchanged', async () => {
  const f = await fixture(); const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  const requests = [
    { ids: [], parent: null }, { id: f.a, ids: [f.b], parent: null }, { ids: [f.a, 'Alpha'], position: 'top' },
    { ids: [f.a, f.child], parent: null }, { ids: [f.b, f.child], position: 'top' },
    { ids: [f.a, f.b], parent: f.child }, { ids: [f.a, f.b], parent: null, after: null },
    { id: f.a, parent: null, after: null, position: 'top' }, { id: f.a }, { id: f.a, position: 0 },
  ]
  for (const args of requests) await expect(executeMapOperation(human, f.store, 'move', args as never)).resolves.toMatchObject({ ok: false })
  await expect(f.bytes()).resolves.toStrictEqual(before)
  expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
})
test('stale group map versions reject every node before commit', async () => {
  const f = await fixture(); const version = (await mapOps.read(human, f.store, { id: f.b })).node!.version
  await mapOps.edit(human, f.store, { id: f.b, body: 'changed' }); const before = await f.bytes()
  await expect(mapOps.move(human, f.store, { ids: [f.a, f.b], position: 'top', ifVersions: { [f.b]: version } })).rejects.toMatchObject({ code: 'version-conflict' })
  await expect(f.bytes()).resolves.toStrictEqual(before)
})
test('map group write failures roll back all files and history', async () => {
  const f = await fixture(); const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  const write = atomic.writeTextAtomic; let writes = 0
  vi.spyOn(atomic, 'writeTextAtomic').mockImplementation(async (...args) => { if (++writes === 2) throw new Error('injected write failure'); return write(...args) })
  await expect(mapOps.move(human, f.store, { ids: [f.b, f.a], position: 'top' })).rejects.toThrow('injected write failure')
  await expect(f.bytes()).resolves.toStrictEqual(before); expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
})

test('positions exclude descendants hidden by an archived destination parent', async () => {
  const f = await fixture(); await mapOps.archive(human, f.store, { id: f.a }); const before = await f.bytes()
  await expect(mapOps.move(human, f.store, { id: f.b, parent: f.a, position: 2 })).rejects.toMatchObject({ code: 'bad-args' })
  await expect(f.bytes()).resolves.toStrictEqual(before)
  await mapOps.move(human, f.store, { id: f.b, parent: f.a, position: 1 })
  expect((await f.found.readNodeRaw(f.b)).parent).toBe(f.a)
})

test('position-only orphan moves use displayed root siblings without rewriting the missing parent', async () => {
  const f = await fixture(); const file = path.join(f.found.folder, 'alpha.node.md')
  await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('parent: null', 'parent: nod_ffffff')); await f.found.reload()
  await mapOps.move(human, f.store, { id: f.a, position: 'bottom' })
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.b, f.a])
  expect((await f.found.readNodeRaw(f.a)).parent).toBe('nod_ffffff')
  await mapOps.move(human, f.store, { id: f.b, parent: null, position: 2 })
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.a, f.b])
  await mapOps.move(human, f.store, { ids: [f.b, f.a], position: 1 })
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.b, f.a])
  expect((await f.found.readNodeRaw(f.a)).parent).toBe('nod_ffffff')
})

test.each(movePlacementCases)('map move placement matrix: $name', async ({ initial, outside = [], selected, position, expected }) => {
  const f = await fixture()
  const destination = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'Destination' })).node!.id
  const source = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'Source' })).node!.id
  const ids: Record<string, string> = {}
  for (const title of initial) ids[title] = (await mapOps.add(human, f.store, { map: f.map, parent: destination, title })).node!.id
  for (const title of outside) ids[title] = (await mapOps.add(human, f.store, { map: f.map, parent: source, title })).node!.id
  const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  // Omit parent on same-parent moves, except default append requires an explicit destination.
  const result = await mapOps.move(human, f.store, { ids: selected.map(title => ids[title]), ...(outside.length || position === undefined ? { parent: destination } : {}), ...(position === undefined ? {} : { position }) })
  expect(result.nodes!.map(node => node.title)).toStrictEqual(selected)
  expect((await mapOps.show(human, f.store, { map: f.map })).nodes.filter(node => node.parent === destination).map(node => node.title)).toStrictEqual(expected)
  expect((await mapOps.show(human, f.store, { map: f.map })).nodes.filter(node => node.parent === source).map(node => node.title)).toStrictEqual(outside.filter(title => !selected.includes(title)))
  const after = await f.bytes()
  for (const node of (await mapOps.show(human, f.store, { map: f.map })).nodes.filter(node => !selected.some(title => ids[title] === node.id))) expect(after[node.filename]).toBe(before[node.filename])
  const addedEvents = (await mapOps.history(human, f.store, { map: f.map })).events.slice(history.length)
  expect(addedEvents.map(event => event.node)).toStrictEqual(selected.map(title => ids[title]))
  expect(addedEvents.map(event => event.action)).toStrictEqual(selected.map(title => outside.includes(title) ? 'node-moved' : 'node-reordered'))
  // Verify persistence rather than only the in-memory return value.
  await f.found.reload()
  expect((await mapOps.show(human, f.store, { map: f.map })).nodes.filter(node => node.parent === destination).map(node => node.title)).toStrictEqual(expected)
})

test.each(invalidMovePositions)('map group rejects malformed position %j atomically', async position => {
  const f = await fixture(); const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  await expect(executeMapOperation(human, f.store, 'move', { ids: [f.b, f.a], parent: null, position } as never)).resolves.toMatchObject({ ok: false, code: 'bad-args' })
  await expect(f.bytes()).resolves.toStrictEqual(before); expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
})

test('map group rejects numeric slots beyond the remaining sibling count', async () => {
  const f = await fixture(); const before = await f.bytes()
  // Both root nodes are selected; after removal, only position 1 exists.
  await expect(mapOps.move(human, f.store, { ids: [f.b, f.a], position: 2 })).rejects.toMatchObject({ code: 'bad-args' })
  await expect(f.bytes()).resolves.toStrictEqual(before)
})

test.each([
  { position: 'top' as const, expected: ['Y', 'X', 'A', 'C', 'E'] },
  { position: 'bottom' as const, expected: ['A', 'C', 'E', 'Y', 'X'] },
  { position: 2, expected: ['A', 'Y', 'X', 'C', 'E'] },
])('map group insertion around archived siblings: $position', async ({ position, expected }) => {
  const f = await fixture(); const ids: Record<string, string> = {}
  for (const title of ['A', 'B', 'C', 'D', 'E']) ids[title] = (await mapOps.add(human, f.store, { map: f.map, parent: f.child, title })).node!.id
  for (const title of ['X', 'Y']) ids[title] = (await mapOps.add(human, f.store, { map: f.map, parent: f.b, title })).node!.id
  for (const title of ['B', 'D']) await mapOps.archive(human, f.store, { id: ids[title] })
  const archived = await Promise.all(['B', 'D'].map(title => f.found.readNodeRaw(ids[title])))
  await mapOps.move(human, f.store, { ids: [ids.Y, ids.X], parent: f.child, position })
  expect((await mapOps.show(human, f.store, { map: f.map })).nodes.filter(node => node.parent === f.child).map(node => node.title)).toStrictEqual(expected)
  await expect(Promise.all(['B', 'D'].map(title => f.found.readNodeRaw(ids[title])))).resolves.toStrictEqual(archived)
})

test('moving several map subtrees changes only the selected roots', async () => {
  const f = await fixture()
  const destination = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'Destination' })).node!.id
  const grandchild = (await mapOps.add(human, f.store, { map: f.map, parent: f.child, title: 'Grandchild' })).node!.id
  const secondChild = (await mapOps.add(human, f.store, { map: f.map, parent: f.b, title: 'Second child' })).node!.id
  const descendants = await Promise.all([f.child, grandchild, secondChild].map(id => f.found.readNodeRaw(id)))
  const before = await f.bytes()
  await mapOps.move(human, f.store, { ids: [f.b, f.a], parent: destination, position: 'top' })
  expect((await mapOps.show(human, f.store, { map: f.map })).nodes.filter(node => node.parent === destination).map(node => node.id)).toStrictEqual([f.b, f.a])
  await expect(Promise.all([f.child, grandchild, secondChild].map(id => f.found.readNodeRaw(id)))).resolves.toStrictEqual(descendants)
  const after = await f.bytes()
  for (const descendant of descendants) expect(after[descendant.filename]).toBe(before[descendant.filename])
})

test('map history append failure restores all group files and emits no completed state', async () => {
  const f = await fixture(); const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  const published: unknown[] = []; const unsubscribe = f.found.subscribe(() => published.push(f.found.read()))
  const append = fs.appendFile; let count = 0
  vi.spyOn(fs, 'appendFile').mockImplementation(async (...args) => { if (++count === 2) throw new Error('group history failure'); return append(...args) })
  await expect(mapOps.move(human, f.store, { ids: [f.b, f.a], position: 'top' })).rejects.toThrow('group history failure')
  await expect(f.bytes()).resolves.toStrictEqual(before); expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
  expect(published).toStrictEqual([]); unsubscribe()
})

test('a map group containing a foreign or missing node never moves earlier nodes', async () => {
  const f = await fixture(); const other = (await mapOps.create(human, f.store, { name: 'Other' })).map.id
  const foreign = (await mapOps.add(human, f.store, { map: other, parent: null, title: 'Foreign' })).node!.id
  const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  for (const id of [foreign, 'nod_ffffff']) {
    await expect(mapOps.move(human, f.store, { map: f.map, ids: [f.b, id], parent: null })).rejects.toMatchObject({ code: 'no-such-node' })
    await expect(f.bytes()).resolves.toStrictEqual(before); expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
  }
})

test('map group ordering exhaustion after partial key allocation leaves all nodes and history unchanged', async () => {
  const f = await fixture(); const selected: string[] = []
  for (let index = 0; index < 8; index++) selected.push((await mapOps.add(human, f.store, { map: f.map, parent: f.child, title: `S${index}` })).node!.id)
  await f.found.transaction(draft => { draft.nodes.get(f.a)!.order = 'a#zzzz0'; draft.nodes.get(f.b)!.order = 'a0' })
  const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  await expect(mapOps.move(human, f.store, { ids: selected, parent: null, position: 2 })).rejects.toThrow('Ordering interval exhausted')
  await expect(f.bytes()).resolves.toStrictEqual(before); expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
})

test('overlapping concurrent map groups serialize and recompute positions from the committed destination', async () => {
  const f = await fixture()
  const c = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'C' })).node!.id
  const d = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'D' })).node!.id
  const e = (await mapOps.add(human, f.store, { map: f.map, parent: null, title: 'E' })).node!.id
  const history = (await mapOps.history(human, f.store, { map: f.map })).events
  const completed: string[][] = []; const unsubscribe = f.found.subscribe(() => completed.push(f.found.read().nodes.filter(node => node.parent === null).sort((a, b) => a.order < b.order ? -1 : 1).map(node => node.id)))
  await Promise.all([mapOps.move(human, f.store, { ids: [c, f.a], position: 'top' }), mapOps.move(human, f.store, { ids: [f.a, f.b], position: 'bottom' })])
  expect(completed).toStrictEqual([[c, f.a, f.b, d, e], [c, d, e, f.a, f.b]])
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([c, d, e, f.a, f.b])
  expect((await mapOps.history(human, f.store, { map: f.map })).events.slice(history.length).map(event => event.node)).toStrictEqual([c, f.a, f.a, f.b])
  unsubscribe()
})

test.each([null, '', 'Alpha', [null], [''], ['   '], [123], [{}]].map(ids => ({ ids })))('map rejects malformed group selector $ids', async ({ ids }) => {
  const f = await fixture(); const before = await f.bytes()
  await expect(executeMapOperation(human, f.store, 'move', { ids, parent: null } as never)).resolves.toMatchObject({ ok: false, code: 'bad-args' })
  await expect(f.bytes()).resolves.toStrictEqual(before)
})

test('map group versions require selected stable IDs and permit matching versions for every node', async () => {
  const f = await fixture(); const a = (await mapOps.read(human, f.store, { id: f.a })).node!; const b = (await mapOps.read(human, f.store, { id: f.b })).node!
  const before = await f.bytes()
  await expect(mapOps.move(human, f.store, { ids: [f.b, f.a], position: 'top', ifVersions: { [f.child]: 'hash' } })).rejects.toMatchObject({ code: 'bad-args' })
  await expect(f.bytes()).resolves.toStrictEqual(before)
  await mapOps.move(human, f.store, { ids: [f.b, f.a], position: 'top', ifVersions: { [f.a]: a.version, [f.b]: b.version } })
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.b, f.a])
})

test.each([
  { mode: 'nonparticipant', code: 'not-participant' },
  { mode: 'private', code: 'not-participant' },
  { mode: 'archived', code: 'bad-args' },
])('map group denied on $mode map leaves state and membership unchanged', async ({ mode, code }) => {
  const f = await fixture()
  if (mode === 'private') await mapOps.settings(human, f.store, { map: f.map, visibility: 'private' })
  if (mode === 'archived') await mapOps.archiveMap(human, f.store, { map: f.map })
  const before = await f.bytes(); const config = f.found.read().map; const history = (await mapOps.history(human, f.store, { map: f.map })).events
  await expect(executeMapOperation(mode === 'archived' ? human : agent, f.store, 'move', { map: f.map, ids: [f.b, f.a], position: 'top' })).resolves.toMatchObject({ ok: false, code })
  await expect(f.bytes()).resolves.toStrictEqual(before); expect(f.found.read().map).toStrictEqual(config)
  expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
})

test('stale group versions in map_apply roll back earlier operations in the same batch', async () => {
  const f = await fixture(); const a = (await mapOps.read(human, f.store, { id: f.a })).node!
  const before = await f.bytes(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  await expect(mapOps.apply(human, f.store, { map: f.map, ops: [
    { op: 'edit', id: f.a, body: 'Changed earlier in batch' },
    { op: 'move', ids: [f.b, f.a], position: 'top', ifVersions: { [f.a]: a.version } },
  ] })).rejects.toMatchObject({ code: 'version-conflict' })
  await expect(f.bytes()).resolves.toStrictEqual(before); expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
})


// Requirement: REQ-005: If deletion of an intact map fails, the map shall remain available for retry.
test('T-I-0.129.12 keeps an intact map available after a refused delete', async () => {
  const f = await fixture()
  vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('Folder is locked'))

  await expect(mapOps.deleteMap(human, f.store, { map: f.map })).rejects.toThrow('Folder is locked')
  await expect(mapOps.list(human, f.store, {})).resolves.toMatchObject({ maps: [expect.objectContaining({ id: f.map })] })
  await expect(mapOps.deleteMap(human, f.store, { map: f.map })).resolves.toMatchObject({ ok: true })
})
