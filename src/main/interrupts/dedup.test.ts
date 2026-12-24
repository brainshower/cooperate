// Test Plan: phase-5-multi-agent-research §4.3
import { afterEach, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterruptStore, type CreateInterruptInput } from './interruptStore'
import { dedupKey, normalise, mergedPeers } from './dedup'

const actor = { id: 'a', displayName: 'Ada', color: '#123456', kind: 'agent' as const }
const input: CreateInterruptInput = { actor, workspaceId: 'ws', source: 'cate-ask', payload: { questions: [{ text: 'Which source?' }] } }
const cleanups: (() => void)[] = []
afterEach(() => { cleanups.splice(0).reverse().forEach(cleanup => cleanup()) })
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-'))
  const store = createInterruptStore({ userData: dir, now: () => 100, validateAcquire: input => ({ surfaceId: input.surfaceId!, site: 'example.test' }) })
  cleanups.push(() => { store.dispose(); fs.rmSync(dir, { recursive: true, force: true }) })
  return store
}
test('T-U-5.3.03 REQ-042 normalisation and workspace, question, panel, acquire-site key table', () => {
  for (const variant of ['  Which   SOURCE? ', 'Ｗｈｉｃｈ source!', 'which source', 'which source.,;:!?\'"()[]{}']) expect(normalise(variant)).toBe('which source')
  const base = { ...input, reason: 'disambiguate-input' as const }
  expect(dedupKey(base)).toBe(dedupKey({ ...base, payload: { questions: [{ text: 'WHICH source!' }] } }))
  for (const different of [{ workspaceId: 'other' }, { surfaceId: 'panel' }, { payload: { questions: [{ text: 'Another question?' }] } }]) expect(dedupKey({ ...base, ...different })).not.toBe(dedupKey(base))
  const acquire = { ...base, reason: 'acquire' as const, surfaceId: 'one', payload: { site: 'one.test', panelId: 'one' } }
  expect(dedupKey(acquire)).toBe(dedupKey({ ...acquire, surfaceId: 'two', payload: { site: 'one.test', panelId: 'two' } }))
  expect(dedupKey(acquire)).not.toBe(dedupKey({ ...acquire, payload: { site: 'two.test', panelId: 'one' } }))
})
test('T-U-5.3.04 REQ-042 persists merges and fans out one human answer atomically', () => {
  const store = fixture()
  const first = store.create(input)
  const second = store.create({ ...input, actor: { ...actor, id: 'b', displayName: 'Bea' } })
  expect(second.mergedInto).toBe(first.id)
  expect(store.get(first.id)?.mergedFrom).toStrictEqual([second.id])
  expect(store.listPending()).toStrictEqual([expect.objectContaining({ id: first.id, mergedActors: [second.actor] })])
  const resolved: string[] = []
  store.subscribe((record, event) => { if (event === 'resolved') { resolved.push(record.id); expect(store.listAllPending()).toStrictEqual([]) } })
  store.resolve(first.id, 'accept', { answer: { text: 'Archive', choices: [['Archive']] }, answeredBy: 'human:one' })
  expect(resolved).toStrictEqual([first.id, second.id])
  for (const record of store.list()) expect(record).toMatchObject({ state: 'answered', resolution: 'accept', answer: { text: 'Archive', choices: [['Archive']] }, answeredBy: 'human:one' })
  expect(mergedPeers(store.get(second.id)!, store.list()).map(record => record.id)).toStrictEqual([first.id])
})
test('T-U-5.3.04 REQ-042 clear promotes oldest; clearing hidden asker leaves root; workspaces and excluded sources never merge', () => {
  const store = fixture()
  const first = store.create(input), second = store.create(input), third = store.create(input)
  store.clear(first.id)
  expect(store.listPending().map(record => record.id)).toStrictEqual([second.id])
  expect(store.get(second.id)).toMatchObject({ mergedFrom: [third.id], firstSurfacedAt: 100 })
  expect(store.get(second.id)?.mergedInto).toBeUndefined()
  expect(store.get(third.id)?.mergedInto).toBe(second.id)
  store.clear(third.id)
  expect(store.get(second.id)?.mergedFrom).toStrictEqual([])
  expect(store.create({ ...input, workspaceId: 'other' }).mergedInto).toBeUndefined()
  for (const changes of [{ source: 'terminal-hook' as const }, { source: 'notify' as const }, { reason: 'stalled' as const }, { reason: 'human-took-over' as const }]) {
    expect(store.create({ ...input, ...changes }).mergedInto).toBeUndefined()
    expect(store.create({ ...input, ...changes }).mergedInto).toBeUndefined()
  }
})
test('T-U-5.3.05 REQ-042 Done from either Acquire panel resolves both banner records', () => {
  const store = fixture()
  const first = store.create({ ...input, reason: 'acquire', surfaceId: 'one' })
  const second = store.create({ ...input, reason: 'acquire', surfaceId: 'two' })
  expect(store.listAllPending().map(record => record.surfaceId)).toStrictEqual(['one', 'two'])
  store.resolve(second.id, 'accept', { answeredBy: 'human:window:1' })
  expect(store.listAllPending()).toStrictEqual([])
  expect(store.get(first.id)?.resolution).toBe('accept')
  expect(store.get(second.id)?.resolution).toBe('accept')
})

test('REQ-042 a merged asker timeout detaches without resolving the other askers', () => {
  const store = fixture()
  const first = store.create(input), second = store.create({ ...input, timeoutMs: 5, onTimeout: 'abandon' })
  store.expire(105)
  expect(store.get(second.id)).toMatchObject({ state: 'expired', resolution: 'timeout' })
  expect(store.get(second.id)?.mergedInto).toBeUndefined()
  expect(store.get(first.id)?.mergedFrom).toStrictEqual([])
  expect(store.listPending().map(record => record.id)).toStrictEqual([first.id])
})

test('REQ-042 root timeout preserves an untimed peer and its eventual human answer', () => {
  const store = fixture()
  const first = store.create({ ...input, timeoutMs: 5, onTimeout: 'abandon' }), second = store.create(input)
  store.expire(105)
  expect(store.get(first.id)).toMatchObject({ state: 'expired', resolution: 'timeout', onTimeout: 'abandon' })
  expect(store.get(first.id)?.mergedFrom).toBeUndefined()
  expect(store.listPending()).toStrictEqual([expect.objectContaining({ id: second.id, state: 'pending' })])
  expect(store.get(second.id)?.mergedInto).toBeUndefined()
  store.resolve(second.id, 'accept', { answer: { text: 'Proceed' }, answeredBy: 'human:one' })
  expect(store.get(second.id)).toMatchObject({ resolution: 'accept', answer: { text: 'Proceed' } })
  expect(mergedPeers(store.get(second.id)!, store.list())).toStrictEqual([])
})
