// Test Plan: map-panel §4.2.6
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { beforeEach, afterEach, expect, vi, test } from 'vitest'
import { createMap } from './mapStore'
import { createWorkspaceMapStore, type WorkspaceMapStore } from './mapRegistry'
import { config } from './testFixtures'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
let folder: string; let registry: WorkspaceMapStore
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'map-registry-')); registry = createWorkspaceMapStore({ workspaceId: 'ws', workspacePath: folder, logger: { error: vi.fn(), warn: vi.fn() } }) })
afterEach(async () => { await registry.close(); await fs.rm(folder, { recursive: true, force: true }) })
test('T-U-5B.2.26 maps use separate registry leaving board registry untouched', async () => {
  const boardFile = path.join(folder, `${TEST_PROJECT_DIR}/boards/registry.json`); await fs.mkdir(path.dirname(boardFile), { recursive: true }); await fs.writeFile(boardFile, '{"board":"unchanged"}')
  const store = await createMap(path.join(folder, 'research'), config()); await store.close(); await registry.register('research')
  const data = JSON.parse(await fs.readFile(path.join(folder, `${TEST_PROJECT_DIR}/maps/registry.json`), 'utf8'))
  expect(data.map_000001.path).toBe('research'); await expect(fs.readFile(boardFile, 'utf8')).resolves.toBe('{"board":"unchanged"}')
})
test('T-U-5B.2.27 derives storage class relative to maps root', async () => {
  for (const [relative, expected] of [[`${TEST_PROJECT_DIR}/maps/research`, 'scratch'], ['research', 'project-tree'], [`${TEST_PROJECT_DIR}/maps-other`, 'project-tree']] as const) expect(registry.storageClass(path.join(folder, relative))).toBe(expected)
  const store = await createMap(path.join(folder, 'research'), config()); await store.close()
  await fs.mkdir(path.join(folder, `${TEST_PROJECT_DIR}/maps`), { recursive: true }); await fs.writeFile(path.join(folder, `${TEST_PROJECT_DIR}/maps/registry.json`), JSON.stringify({ map_000001: { path: 'research', name: 'Research', class: 'scratch', archived_at: null } }))
  await registry.load(); expect(registry.record(registry.list()[0]).class).toBe('project-tree'); expect(registry.registry.get().map_000001.class).toBe('project-tree')
})
test('T-U-5B.2.28 loads fresh workspace without cate folder', async () => {
  await expect(registry.load()).resolves.toBeUndefined(); expect(registry.list()).toStrictEqual([])
})
test('T-U-5B.2.120 quarantines corrupt registry without crashing load', async () => {
  const root = path.join(folder, `${TEST_PROJECT_DIR}/maps`); await fs.mkdir(root, { recursive: true }); await fs.writeFile(path.join(root, 'registry.json'), '{broken')
  await expect(registry.load()).resolves.toBeUndefined(); expect(registry.list()).toStrictEqual([])
  expect((await fs.readdir(root)).some(name => name.startsWith('registry.json.corrupt-'))).toBe(true)
  const map = await createMap(path.join(folder, 'research'), config()); await map.close()
  for (const malformed of [{ class: 'other', archived_at: null }, { class: 'scratch' }, { class: 'scratch', archived_at: 42 }]) {
    await fs.writeFile(path.join(root, 'registry.json'), JSON.stringify({ map_000001: { path: 'research', name: 'Research', ...malformed } }))
    await registry.close()
    registry = createWorkspaceMapStore({ workspaceId: 'ws', workspacePath: folder, logger: { error: vi.fn(), warn: vi.fn() } })
    await registry.load(); expect(registry.list()).toStrictEqual([])
  }
})
async function writeRegistry(entries: Record<string, unknown>) {
  const root = path.join(folder, `${TEST_PROJECT_DIR}/maps`); await fs.mkdir(root, { recursive: true })
  await fs.writeFile(path.join(root, 'registry.json'), JSON.stringify(entries))
}
const researchEntry = { map_000001: { path: 'research', name: 'Research', class: 'project-tree', archived_at: null } }
async function launch() {
  await registry.close()
  const logger = { error: vi.fn(), warn: vi.fn() }
  registry = createWorkspaceMapStore({ workspaceId: 'ws', workspacePath: folder, logger }); await registry.load()
  return logger
}
test('log.error:Cannot-load-registered-map-Error-ENOENT — a registered map whose folder is missing stays registered and is noted once, not at every launch', async () => {
  await writeRegistry(researchEntry)
  const first = await launch()
  expect(first.error).not.toHaveBeenCalled(); expect(first.warn).toHaveBeenCalledTimes(1)
  expect(registry.list()).toStrictEqual([]); expect(registry.registry.get().map_000001).toMatchObject(researchEntry.map_000001)
  const second = await launch()
  expect(second.error).not.toHaveBeenCalled(); expect(second.warn).not.toHaveBeenCalled()
  expect(registry.registry.get().map_000001).toMatchObject(researchEntry.map_000001)
})
test('log.error:Cannot-load-registered-map-Error-ENOENT — a missing map loads again when its folder returns, and is noted again if it goes missing again', async () => {
  await writeRegistry(researchEntry)
  await launch()
  const store = await createMap(path.join(folder, 'research'), config()); await store.close()
  const returned = await launch()
  expect(returned.error).not.toHaveBeenCalled(); expect(returned.warn).not.toHaveBeenCalled()
  expect(registry.list().map(map => map.read().map.id)).toStrictEqual(['map_000001'])
  expect(registry.registry.get().map_000001).toStrictEqual(researchEntry.map_000001)
  await registry.close(); await fs.rm(path.join(folder, 'research'), { recursive: true })
  const goneAgain = await launch()
  expect(goneAgain.warn).toHaveBeenCalledTimes(1); expect(goneAgain.error).not.toHaveBeenCalled()
})
test('log.error:Cannot-load-registered-map — any other failure to open a registered map is still an error at every launch', async () => {
  await writeRegistry(researchEntry)
  await fs.mkdir(path.join(folder, 'research'))
  const noDescriptor = await launch()
  expect(noDescriptor.error).toHaveBeenCalledWith('Cannot load registered map research', expect.anything()); expect(noDescriptor.warn).not.toHaveBeenCalled()
  await fs.writeFile(path.join(folder, 'research', 'map.yaml'), ': not a map [')
  const corrupt = await launch()
  expect(corrupt.error).toHaveBeenCalledWith('Cannot load registered map research', expect.anything())
  expect(registry.registry.get().map_000001).toStrictEqual(researchEntry.map_000001)
})
