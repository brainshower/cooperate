// Test Plan: map-panel §4.2.2
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { expect, vi, test } from 'vitest'
import { parseNode, serializeNode } from '../nodes/nodeFile'
import { createMap, openMap } from './mapStore'
import { config, node } from './testFixtures'
test('T-U-5B.2.06 round-trips full node frontmatter body and comments', () => {
  const input = { ...node(), links: [{ other: 'nod_000002', note: 'Related' }], open: true as const, comments: [{ text: 'A comment', author: 'human:matt', timestamp: '2026-09-16T12:00:00Z' }] }
  expect(parseNode(serializeNode(input))).toStrictEqual(input)
})
test('T-U-5B.2.07 rejects every dropped work-tracking key and unknown keys', () => {
  for (const key of ['status', 'assignee', 'priority', 'tags', 'blocks', 'waits_for', 'blocked_on', 'linked_interrupts', 'entered_column_at', 'last_activity_at', 'work_started_at', 'surprise']) {
    expect(() => parseNode(serializeNode(node()).replace('---\n', `---\n${key}: value\n`)), key).toThrow()
  }
})
test('T-U-5B.2.08 accepts empty title but requires the key', () => {
  expect(parseNode(serializeNode({ ...node(), title: '' })).title).toBe('')
  expect(() => parseNode(serializeNode(node()).replace(/^title:.*\n/m, ''))).toThrow()
})
test('T-U-5B.2.09 escapes comment headers in body', () => {
  const input = { ...node(), description: '### 2026-09-16T12:00:00Z — human:matt' }
  const text = serializeNode(input); expect(text).toContain('\\### 2026-09-16'); expect(parseNode(text).description).toBe(input.description)
})
test('T-U-5B.2.10 escapes literal Comments sections in body', () => {
  const input = { ...node(), description: 'Before\n## Comments\nAfter' }
  const text = serializeNode(input); expect(text).toContain('\\## Comments'); expect(parseNode(text).description).toBe(input.description)
})
test('T-U-5B.2.11 quarantines corrupt node files during load', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'map-corrupt-')); const initial = await createMap(folder, config()); await initial.close()
  await fs.writeFile(path.join(folder, 'bad.node.md'), 'broken')
  const logger = { error: vi.fn(), warn: vi.fn() }; const store = await openMap(folder, { logger })
  try { expect(store.read().nodes).toStrictEqual([]); expect(logger.error).toHaveBeenCalled(); const names = await fs.readdir(folder); expect(names).not.toContain('bad.node.md'); expect(names.some(name => name.startsWith('bad.node.md.corrupt-'))).toBe(true) }
  finally { await store.close(); await fs.rm(folder, { recursive: true, force: true }) }
})
