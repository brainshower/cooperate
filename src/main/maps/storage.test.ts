// Test Plan: map-panel §4.2.1
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { parse } from 'yaml'
import { createMap, type MapStore } from './mapStore'
import { config, node, event } from './testFixtures'
let folder: string; let store: MapStore
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'map-storage-')); store = await createMap(folder, config()) })
afterEach(async () => { await store?.close(); await fs.rm(folder, { recursive: true, force: true }) })
test('T-U-5B.2.01 creates descriptor, flat node files and daily history', async () => {
  expect((await fs.readdir(folder)).sort()).toStrictEqual(['.history', 'map.yaml'])
  await store.add(node(), event)
  expect((await fs.readdir(folder)).sort()).toStrictEqual(['.history', 'map.yaml', 'research-topic.node.md'])
  await expect(fs.readdir(path.join(folder, '.history'))).resolves.toHaveLength(1)
})
test('T-U-5B.2.02 stays flat at depth five', async () => {
  for (let i = 1; i <= 5; i++) await store.add(node(`nod_00000${i}`, i === 1 ? null : `nod_00000${i - 1}`), event)
  expect((await fs.readdir(folder)).filter(name => name.endsWith('.node.md'))).toHaveLength(5)
  for (const name of await fs.readdir(folder)) if (name !== '.history') expect((await fs.stat(path.join(folder, name))).isFile()).toBe(true)
})
test('T-U-5B.2.03 never creates an archived subfolder', async () => {
  await store.add({ ...node(), archived_at: '2026-09-16T12:00:00Z' }, event)
  await expect(fs.readdir(folder)).resolves.not.toContain('archived')
  await expect(fs.readdir(folder)).resolves.toContain('research-topic.node.md')
})
test('T-U-5B.2.04 descriptor excludes work-tracking fields', async () => {
  const value = parse(await fs.readFile(path.join(folder, 'map.yaml'), 'utf8'))
  for (const key of ['columns', 'stalled_after_minutes', 'long_running_after_minutes']) expect(value).not.toHaveProperty(key)
  const { parseMap } = await import('./mapStore')
  const text = await fs.readFile(path.join(folder, 'map.yaml'), 'utf8')
  for (const key of ['columns', 'stalled_after_minutes', 'long_running_after_minutes']) expect(() => parseMap(`${text}\n${key}: []\n`)).toThrow()
})
