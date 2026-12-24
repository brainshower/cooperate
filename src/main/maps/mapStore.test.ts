// Test Plan: map-panel §4.2
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { beforeEach, afterEach, expect, vi, test } from 'vitest'
import { createMap, openMap, type MapStore } from './mapStore'
import { serializeNode } from '../nodes/nodeFile'
import { config, node, event } from './testFixtures'
let folder: string; let store: MapStore
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'map-store-')); store = await createMap(folder, config()) })
afterEach(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }) })
test('T-U-5B.2.12 derives filename from unchanged slugify without order', async () => {
  const result = await store.add({ ...node(), title: 'Superlinear communication overhead' }, event)
  expect(result.filename).toBe('superlinear-communication-overhead.node.md')
  await expect(fs.readFile(path.join(folder, result.filename), 'utf8')).resolves.toContain('id: nod_000001')
})
test('T-U-5B.2.13 suffixes colliding slugs with node id', async () => {
  await store.add(node(), event); const second = await store.add(node('nod_000002'), event)
  expect(second.filename).toBe('research-topic-nod_000002.node.md'); expect(store.read().nodes).toHaveLength(2)
})
test('T-U-5B.2.14 retitles by rename preserving id', async () => {
  await store.add(node(), event); const edited = await store.write('nod_000001', current => ({ ...current, title: 'Renamed' }), { ...event, action: 'node-edited' })
  expect(edited.id).toBe('nod_000001'); expect(edited.filename).toBe('renamed.node.md')
  await expect(fs.readdir(folder)).resolves.not.toContain('research-topic.node.md'); await expect(fs.readFile(path.join(folder, edited.filename), 'utf8')).resolves.toContain('title: Renamed')
})
test('T-U-5B.2.15 frontmatter controls identity and read never renames', async () => {
  await store.close(); await fs.writeFile(path.join(folder, 'nod_ffffff.node.md'), serializeNode(node()))
  store = await openMap(folder)
  expect((await store.readNode('nod_000001')).filename).toBe('nod_ffffff.node.md'); await expect(fs.readdir(folder)).resolves.toContain('nod_ffffff.node.md')
  await expect(fs.readdir(folder)).resolves.not.toContain('research-topic.node.md')
})

test('T-U-5B.2.122 projects foreign parents at root, logs them and preserves disk across unrelated writes', async () => {
  await store.close()
  const orphan = node('nod_000001', 'nod_ffffff')
  const orphanText = serializeNode(orphan).replace('title:', '# Hand edited formatting must survive\ntitle:')
  await fs.writeFile(path.join(folder, 'orphan.node.md'), orphanText)
  await fs.writeFile(path.join(folder, 'other.node.md'), serializeNode(node('nod_000002')))
  const before = (await fs.readdir(folder)).sort(); const logger = { error: vi.fn(), warn: vi.fn() }
  store = await openMap(folder, { logger })
  expect(store.read().nodes).toHaveLength(2)
  expect((await store.readNode(orphan.id)).parent).toBeNull()
  expect((await store.readNodeRaw(orphan.id)).parent).toBe('nod_ffffff')
  expect((await store.readNode('nod_000002')).title).toBe('Research topic')
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('nod_000001'))
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('nod_ffffff'))
  expect(logger.error).not.toHaveBeenCalled()
  expect((await fs.readdir(folder)).sort()).toStrictEqual(before)
  await expect(fs.readFile(path.join(folder, 'orphan.node.md'), 'utf8')).resolves.toBe(orphanText)
  await store.write('nod_000002', value => ({ ...value, description: 'Unrelated edit' }), { ...event, action: 'node-edited' })
  await expect(fs.readFile(path.join(folder, 'orphan.node.md'), 'utf8')).resolves.toBe(orphanText)
  expect((await store.readNode(orphan.id)).parent).toBeNull()
  expect((await store.readNodeRaw(orphan.id)).parent).toBe('nod_ffffff')
  await expect(store.write('nod_000002', value => ({ ...value, parent: 'nod_eeeeee' }), event)).rejects.toMatchObject({ code: 'bad-args' })
  expect((await store.readNode('nod_000002')).parent).toBeNull()
  // A deliberate move receives the raw parent and can persist the repair normally.
  await store.write(orphan.id, value => ({ ...value, parent: null }), { ...event, action: 'node-moved' })
  await expect(fs.readFile(path.join(folder, 'orphan.node.md'), 'utf8')).resolves.toContain('parent: null')
})
test('T-U-5B.2.123 rejects cycles with all ring ids promptly and leaves all files untouched', async () => {
  await store.close()
  const ring = ['nod_000001', 'nod_000002', 'nod_000003']
  const contents = new Map<string, string>()
  for (let i = 0; i < ring.length; i++) { const name = `${ring[i]}.node.md`; const text = serializeNode(node(ring[i], ring[(i + 1) % ring.length])); contents.set(name, text); await fs.writeFile(path.join(folder, name), text) }
  // Even a corrupt neighbour is left alone when the complete load has a fatal cycle.
  contents.set('broken.node.md', 'broken'); await fs.writeFile(path.join(folder, 'broken.node.md'), 'broken')
  const before = (await fs.readdir(folder)).sort(); const start = Date.now()
  let error: unknown
  try { store = await openMap(folder) } catch (caught) { error = caught }
  expect(error).toMatchObject({ code: 'bad-args' })
  for (const id of ring) expect((error as Error).message).toContain(id)
  expect(Date.now() - start).toBeLessThan(1000)
  expect((await fs.readdir(folder)).sort()).toStrictEqual(before)
  for (const [name, text] of contents) await expect(fs.readFile(path.join(folder, name), 'utf8')).resolves.toBe(text)
})

import { operationFixture, human, agent } from './operationFixtures'
import { mapOps } from './mapOps'
test('T-U-5B.2.71 actor count is map-global writing history, never persisted', async () => {
  const f = await operationFixture()
  try {
    expect((await mapOps.show(human, f.store, { map: f.map })).actorCount).toBe(1)
    await mapOps.invite(human, f.store, { map: f.map, actor: agent.actor.id })
    expect((await mapOps.show(human, f.store, { map: f.map })).actorCount).toBe(1)
    await mapOps.edit(agent, f.store, { id: f.b, body: 'Agent contribution on a different node' })
    const snapshot = await mapOps.show(human, f.store, { map: f.map }); expect(snapshot.actorCount).toBe(2); expect(snapshot.nodes.find(node => node.id === f.a)!.author).toBe(human.actor.id)
    await mapOps.comment({ actor: { id: 'human:editor', kind: 'human', displayName: 'Editor' }, sessionKey: 'editor' }, f.store, { map: f.map, id: f.b, text: 'Third writer' }); expect((await mapOps.show(human, f.store, { map: f.map })).actorCount).toBe(3); const before = await f.bytes(); await f.found.reload(); expect((await mapOps.show(human, f.store, { map: f.map })).actorCount).toBe(3); await expect(f.bytes()).resolves.toStrictEqual(before)
    for (const text of [...Object.values(before), await fs.readFile(path.join(f.found.folder, 'map.yaml'), 'utf8')]) expect(text).not.toMatch(/actor_count|actorCount|author:|version:|hidden:/)
  } finally { await f.close() }
})
