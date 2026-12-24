import fs from 'fs/promises'
import path from 'path'
import { afterEach, expect, vi, test } from 'vitest'
import { mapOps, executeMapOperation } from './mapOps'
import { createWorkspaceMapStore } from './mapRegistry'
import { parseMap } from './mapStore'
import { operationFixture, human, agent } from './operationFixtures'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); while (cleanups.length) await cleanups.pop()!() })
async function fixture() { const f = await operationFixture(); cleanups.push(f.close); return f }

test('relocate preserves the complete folder and identity, publishes history, and replaces the registry path across restart', async () => {
  const f = await fixture(); const before = await f.bytes()
  await fs.writeFile(path.join(f.found.folder, 'attachment.txt'), 'evidence')
  const history = (await mapOps.history(human, f.store, { map: f.map })).events
  const changed = vi.fn(); f.store.subscribe(changed)
  const result = await mapOps.relocate(human, f.store, { map: f.map, path: 'docs/research' })
  expect(result).toMatchObject({ ok: true, map: { id: f.map, path: 'docs/research', class: 'project-tree', visibility: 'workspace' } })
  await expect(fs.stat(f.found.folder)).rejects.toMatchObject({ code: 'ENOENT' })
  const moved = f.store.resolveMap(f.map)
  for (const [name, bytes] of Object.entries(before)) await expect(fs.readFile(path.join(moved.folder, name), 'utf8')).resolves.toBe(bytes)
  await expect(fs.readFile(path.join(moved.folder, 'attachment.txt'), 'utf8')).resolves.toBe('evidence')
  expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual([...history, expect.objectContaining({ action: 'map-relocated', actor: human.actor.id, from: 'research', to: 'docs/research', visibility: 'workspace' })])
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ id: f.map, path: 'docs/research' }))
  expect(f.store.list()).toStrictEqual([moved])
  expect(f.store.registry.get()).toStrictEqual({ [f.map]: expect.objectContaining({ path: 'docs/research' }) })
  await f.store.close()
  const reopened = createWorkspaceMapStore({ workspaceId: 'ws', workspacePath: f.root }); cleanups.push(() => reopened.close()); await reopened.load()
  expect(reopened.list()).toHaveLength(1)
  expect(reopened.record(reopened.resolveMap(f.map)).path).toBe('docs/research')
  await mapOps.comment(human, reopened, { map: f.map, id: f.a, text: 'After move' })
  expect((await mapOps.read(human, reopened, { map: f.map, id: f.a })).node!.comments.at(-1)?.text).toBe('After move')
})

test('implicit visibility follows storage in both directions, including legacy descriptors', async () => {
  const f = await fixture()
  await f.found.writeMap(current => { const next = { ...current }; delete next.visibility_explicit; return next }, null)
  expect((await mapOps.relocate(human, f.store, { map: f.map, path: '.cooperate/maps/moved' })).map).toMatchObject({ class: 'scratch', visibility: 'private' })
  expect((await mapOps.relocate(human, f.store, { map: f.map, path: 'promoted' })).map).toMatchObject({ class: 'project-tree', visibility: 'workspace' })
})

test.each(['create', 'settings', 'relocate'] as const)('explicit visibility from %s survives moves and reloads until overridden', async source => {
  const f = await fixture()
  const { map } = await mapOps.create(agent, f.store, { name: 'Private', ...(source === 'create' ? { visibility: 'private' as const } : {}) })
  expect(map.visibility_explicit).toBe(source === 'create')
  if (source === 'settings') await mapOps.settings(agent, f.store, { map: map.id, visibility: 'private' })
  const promoted = await mapOps.relocate(agent, f.store, { map: map.id, path: 'promoted', ...(source === 'relocate' ? { visibility: 'private' as const } : {}) })
  expect(promoted.map).toMatchObject({ visibility: 'private', visibility_explicit: true })
  await f.store.resolveMap(map.id).reload()
  expect((await mapOps.relocate(agent, f.store, { map: map.id, path: 'again' })).map.visibility).toBe('private')
  expect((await mapOps.relocate(human, f.store, { map: map.id, path: '.cooperate/maps/shared', visibility: 'workspace' })).map).toMatchObject({ visibility: 'workspace', visibility_explicit: true })
})

test('rejects non-boolean visibility_explicit but accepts older YAML', async () => {
  const f = await fixture(); const yaml = await fs.readFile(path.join(f.found.folder, 'map.yaml'), 'utf8')
  const legacy = yaml.replace(/^visibility_explicit:.*\n/m, '')
  expect(parseMap(legacy)).not.toHaveProperty('visibility_explicit')
  expect(() => parseMap(`${legacy}\nvisibility_explicit: yes\n`)).toThrow('visibility_explicit')
})

test('same-folder relocation is a no-op, even with a visibility option', async () => {
  const f = await fixture(); const before = f.store.record(f.found); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  expect((await mapOps.relocate(human, f.store, { map: f.map, path: f.found.folder, visibility: 'private' })).map).toStrictEqual(before)
  expect(f.store.resolveMap(f.map)).toBe(f.found)
  expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
})

test.each(['research/child', 'research/..child', 'occupied'])('rejects target %s without detaching or modifying the map', async target => {
  const f = await fixture(); const before = await f.bytes()
  if (target === 'occupied') { await fs.mkdir(path.join(f.root, target)); await fs.writeFile(path.join(f.root, target, 'keep'), 'untouched') }
  await expect(executeMapOperation(human, f.store, 'relocate', { map: f.map, path: target })).resolves.toMatchObject({ ok: false, code: target === 'occupied' ? 'folder-not-empty' : 'bad-args' })
  expect(f.store.resolveMap(f.map)).toBe(f.found); await expect(f.bytes()).resolves.toStrictEqual(before)
  if (target !== 'occupied') await expect((executeMapOperation(human, f.store, 'relocate', { map: f.map, path: target }))).resolves.toMatchObject({ message: 'Cannot relocate a map inside itself' })
  if (target === 'occupied') await expect(fs.readFile(path.join(f.root, target, 'keep'), 'utf8')).resolves.toBe('untouched')
  else await expect(fs.stat(path.join(f.root, target))).rejects.toMatchObject({ code: 'ENOENT' })
})

test.each([agent, { ...agent, humanAccess: true }])('rejects non-owner relocation before creating a target, including humanAccess agents', async caller => {
  const f = await fixture(); await mapOps.invite(human, f.store, { map: f.map, actor: agent.actor.id })
  await expect(executeMapOperation(caller, f.store, 'relocate', { map: f.map, path: 'denied' })).resolves.toMatchObject({ ok: false, code: 'owner-only' })
  await expect(fs.stat(path.join(f.root, 'denied'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.store.resolveMap(f.map)).toBe(f.found)
})

test('archived maps cannot relocate', async () => {
  const f = await fixture(); await mapOps.archiveMap(human, f.store, { map: f.map })
  await expect(executeMapOperation(human, f.store, 'relocate', { map: f.map, path: 'denied' })).resolves.toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('archived') })
  await expect(fs.stat(path.join(f.root, 'denied'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('rename failure re-registers the original folder with a usable store and no relocation event', async () => {
  const f = await fixture(); const history = (await mapOps.history(human, f.store, { map: f.map })).events
  const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('cross-device rename'), { code: 'EXDEV' }))
  await expect(mapOps.relocate(human, f.store, { map: f.map, path: 'moved' })).rejects.toMatchObject({ code: 'EXDEV' })
  rename.mockRestore()
  expect(f.store.record(f.store.resolveMap(f.map)).path).toBe('research')
  expect(f.store.registry.get()[f.map].path).toBe('research')
  expect((await mapOps.history(human, f.store, { map: f.map })).events).toStrictEqual(history)
  await mapOps.comment(human, f.store, { map: f.map, id: f.a, text: 'Recovered' })
  expect((await mapOps.read(human, f.store, { id: f.a })).node!.comments.at(-1)?.text).toBe('Recovered')
})

test('concurrent relocations reject stale stores without creating a second destination', async () => {
  const f = await fixture()
  const results = await Promise.allSettled(['first', 'second'].map(target => mapOps.relocate(human, f.store, { map: f.map, path: target })))
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { message: 'Map moved while the operation was waiting; retry the operation' } })
  expect(f.store.list()).toHaveLength(1)
  expect((await mapOps.history(human, f.store, { map: f.map })).events.filter(event => event.action === 'map-relocated')).toHaveLength(1)
})
