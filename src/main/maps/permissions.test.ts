// Test Plan: map-panel §4.2.27
import { readFileSync } from 'fs'
import { expect, it, vi, test } from 'vitest'
import { canRead, gate } from './permissions'
import { config } from './testFixtures'
import { human, agent } from './operationFixtures'
const stranger = { actor: { ...agent.actor, id: 'agent:pi:stranger' }, sessionKey: 'stranger' }
const privateMap = () => ({ ...config(), owner: 'agent:pi:owner', created_by: 'agent:pi:creator', participants: [agent.actor.id, 'agent:pi:owner', human.actor.id] })
test('T-U-5B.2.113 permission matrix covers human visibility owner creator participant stranger', () => {
  const rows = [ [human, false, [true, true, true, true]], [{ ...agent, actor: { ...agent.actor, id: 'agent:pi:owner' } }, false, [true, true, true, false]], [{ ...agent, actor: { ...agent.actor, id: 'agent:pi:creator' } }, false, [true, false, false, false]], [agent, false, [true, true, false, false]], [stranger, false, [false, false, false, false]], [stranger, true, [true, false, false, false]] ] as const
  for (const [caller, workspace, expected] of rows) for (const [index, verb] of ['read', 'edit', 'rename', 'delete', 'release', 'seen'].entries()) { const run = () => gate(caller, { ...privateMap(), visibility: workspace ? 'workspace' : 'private' }, verb); if (expected[index === 4 ? 2 : index === 5 ? 1 : index]) expect(run).not.toThrow(); else expect(run).toThrow() }
})
test('T-U-5B.2.113 hand-edited descriptor without owner membership refuses owner write', () => {
  const owner = { ...agent, actor: { ...agent.actor, id: 'agent:pi:owner' } }
  expect(() => gate(owner, { ...privateMap(), participants: [] }, 'edit')).toThrow(expect.objectContaining({ code: 'not-participant' }))
})
test('T-U-5B.2.113 a non-owner human may archive as well as delete — the reversible option is never the withheld one', () => {
  const map = privateMap()
  expect(map.owner).not.toBe(human.actor.id)
  for (const verb of ['archiveMap', 'rename', 'settings', 'invite', 'remove']) expect(() => gate(human, map, verb)).not.toThrow()
  expect(() => gate(human, map, 'deleteMap')).not.toThrow()
  const owner = { ...agent, actor: { ...agent.actor, id: 'agent:pi:owner' } }
  for (const verb of ['archiveMap', 'invite']) expect(() => gate(agent, map, verb)).toThrow(expect.objectContaining({ code: 'owner-only' }))
  for (const verb of ['archiveMap', 'invite']) expect(() => gate(owner, map, verb)).not.toThrow()
  // Structure is the ONLY bucket the human is exempt from. `gate()` stays pure: a human
  // absent from `participants` is refused a write here, and mapOps grants membership
  // upstream via joinOnWrite. Without this, auto-join could be deleted unnoticed.
  expect(() => gate(human, { ...map, participants: [] }, 'edit')).toThrow(expect.objectContaining({ code: 'not-participant' }))
  expect(() => gate(human, { ...map, participants: [] }, 'comment')).toThrow(expect.objectContaining({ code: 'not-participant' }))
})
test('T-U-5B.2.114 workspace is readable by any agent, private is not', () => { expect(canRead(stranger, { ...privateMap(), visibility: 'workspace' })).toBe(true); expect(canRead(stranger, privateMap())).toBe(false) })
test('T-U-5B.2.115 readable nonparticipant cannot write', () => { expect(() => gate(stranger, { ...privateMap(), visibility: 'workspace' }, 'edit')).toThrow(expect.objectContaining({ code: 'not-participant' })) })
test('T-U-5B.2.116 read and join bypass participation', () => { for (const verb of ['read', 'join']) expect(() => gate(stranger, { ...privateMap(), visibility: 'workspace' }, verb)).not.toThrow() })
test('T-U-5B.2.117 no holder or assignee row exists', () => { expect(readFileSync(new URL('./permissions.ts', import.meta.url), 'utf8')).not.toMatch(/holderVerbs|assignee|not-card-holder/); expect(() => gate(agent, privateMap(), 'move')).not.toThrow() })


import fs from 'fs/promises'
import path from 'path'
import * as chokidar from 'chokidar'
vi.mock('chokidar', async importOriginal => { const actual = await importOriginal<typeof import('chokidar')>(); return { ...actual, watch: vi.fn(actual.watch) } })
import { createMap } from './mapStore'
import { operationFixture } from './operationFixtures'
import { executeMapOperation, mapOps } from './mapOps'
test('T-U-5B.2.114 denied open preserves registry, watchers and private files before loading nodes', async () => {
  const f = await operationFixture()
  try {
    const folder = path.join(f.root, 'private-map')
    const initial = await createMap(folder, config()); await initial.close()
    const corrupt = path.join(folder, 'corrupt.node.md'); await fs.writeFile(corrupt, 'not node frontmatter')
    const bytes = async () => Object.fromEntries(await Promise.all((await fs.readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(async entry => { const file = path.join(entry.parentPath, entry.name); return [path.relative(folder, file), await fs.readFile(file, 'utf8')] })))
    const before = await bytes(); const registryPath = path.join(f.root, '.cooperate/maps/registry.json')
    const registryBefore = await fs.readFile(registryPath, 'utf8'); const listBefore = f.store.list()
    const watch = vi.mocked(chokidar.watch); watch.mockClear(); const notify = vi.fn(); f.store.subscribe(notify)
    await expect(executeMapOperation(stranger, f.store, 'open', { path: folder })).resolves.toMatchObject({ ok: false, code: 'not-participant' })
    await expect(fs.readFile(registryPath, 'utf8')).resolves.toBe(registryBefore); expect(f.store.list()).toStrictEqual(listBefore)
    expect(watch).not.toHaveBeenCalled(); expect(notify).not.toHaveBeenCalled(); await expect(bytes()).resolves.toStrictEqual(before)
    // Authorized open adopts one store. A later denied request must retain it.
    await fs.unlink(corrupt); const validBefore = await bytes()
    await expect(mapOps.open(human, f.store, { path: folder })).resolves.toMatchObject({ ok: true, mapId: config().id })
    expect(watch).toHaveBeenCalledTimes(1); await expect(bytes()).resolves.toStrictEqual(validBefore)
    const registered = f.store.resolveMap(config().id); const close = vi.spyOn(registered, 'close')
    const registeredBytes = await fs.readFile(registryPath, 'utf8'); const registeredList = f.store.list()
    await expect(executeMapOperation(stranger, f.store, 'open', { path: folder })).resolves.toMatchObject({ ok: false, code: 'not-participant' })
    expect(f.store.list()).toStrictEqual(registeredList); expect(f.store.resolveMap(config().id)).toBe(registered)
    await expect(fs.readFile(registryPath, 'utf8')).resolves.toBe(registeredBytes); await expect(bytes()).resolves.toStrictEqual(validBefore)
    expect(close).not.toHaveBeenCalled(); expect(watch).toHaveBeenCalledTimes(1)
  } finally { vi.restoreAllMocks(); await f.close() }
})

test('relocate is owner or human only, even when an agent has human access', () => {
  const map = privateMap(); const owner = { ...agent, actor: { ...agent.actor, id: map.owner } }
  for (const caller of [human, owner]) expect(() => gate(caller, map, 'relocate')).not.toThrow()
  for (const caller of [agent, { ...agent, humanAccess: true }]) expect(() => gate(caller, map, 'relocate')).toThrow(expect.objectContaining({ code: 'owner-only' }))
})
