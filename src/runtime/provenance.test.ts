// Test Plan: provenance-foundations §4.4.1
import { afterEach, beforeEach, expect, test } from 'vitest'
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { CATE_GITIGNORE_CONTENT } from '../main/projectStateGitignore'
import { provenance } from './provenance'
import type { ReadRecord } from '../shared/provenance'

let root: string
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'orbit-store-'))
})
afterEach(async () => rm(root, { recursive: true, force: true }))
function record(n: number): ReadRecord {
  return {
    v: 1,
    id: 'prv_' + n,
    at: new Date(n).toISOString(),
    type: 'used',
    agent: 'agent',
    source: { kind: 'file', path: (n % 2) + '.md' },
    chat: { id: String(n), transcript: 'orbit', private: false, link: 'cooperate:chat/' + n + '/a' },
    activity: { tool: 'read', turn: 'u', entryId: 'a', toolCallId: 'c', model: 'faux' },
  }
}
const validate = async (file: string) => file
const add = (n: number) => provenance(root, { append: record(n) }, validate)
test('T-U-25.1.13 ignores provenance.jsonl under the workspace management folder', () => {
  expect(CATE_GITIGNORE_CONTENT.split('\n').filter((line) => line && !line.startsWith('#'))).toStrictEqual([
    '*',
    '!.gitignore',
    '!workspace.json',
  ])
})
test('T-I-25.1.29 filters by chat, time or source and returns newest first', async () => {
  await add(3)
  await add(1)
  await add(2)
  await expect(provenance(root, { list: { chat: '2' } }, validate)).resolves.toStrictEqual([record(2)])
  await expect(provenance(root, { list: { from: record(2).at, to: record(3).at } }, validate)).resolves.toStrictEqual([
    record(3),
    record(2),
  ])
  await expect(provenance(root, { list: { source: record(1).source } }, validate)).resolves.toStrictEqual([record(3), record(1)])
})
test('T-I-25.1.30 concurrent writers leave whole lines and lose no record', async () => {
  await Promise.all(Array.from({ length: 60 }, (_, i) => add(i)))
  const lines = (await readFile(path.join(root, '.cooperate/provenance.jsonl'), 'utf8')).split('\n').filter(Boolean)
  expect(new Set(lines.map((line) => JSON.parse(line).id)).size).toBe(60)
})
test('T-I-25.1.31 skips a partial tail even after another append', async () => {
  await add(1)
  await appendFile(path.join(root, '.cooperate/provenance.jsonl'), '{"v":1,')
  await expect(provenance(root, { list: {} }, validate)).resolves.toStrictEqual([record(1)])
  await add(2)
  await expect(provenance(root, { list: {} }, validate)).resolves.toStrictEqual([record(2), record(1)])
})
