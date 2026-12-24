// Test Plan: phase-5-multi-agent-research §4.2
import fs from 'fs/promises'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { createWorkspaceBoardStore } from '../boards/boardRegistry'
import { boardOps } from '../boards/boardOps'
import { readHistory } from '../boards/history'
import { createLockStore } from '../locks/lockStore'
import { releaseWorkerCards, releaseEndedActorCards, unsharedReason } from './workerDisposition'
import type { Actor } from '../../shared/types'
import { makeTestTemp } from '../../test/testTempFolder'
const owner = { actor: { id: 'cate-agent:ws:parent', kind: 'agent' as const, displayName: 'Parent' }, sessionKey: 'parent' }
const worker = { id: 'cate-agent:ws:worker', displayName: 'Researcher' }
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })
async function fixture() {
  const root = makeTestTemp('disposition-')
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore() })
  cleanup.push(async () => { await store.close(); await fs.rm(root, { recursive: true, force: true }) })
  await store.load()
  const board = (await boardOps.create(owner, store, { name: 'Research' })).board!
  const card = (await boardOps.add(owner, store, { board: board.id, title: 'Evidence' })).card!
  await boardOps.assign(owner, store, { card: card.id, actor: worker.id })
  await boardOps.move(owner, store, { card: card.id, column: 'In-flight' })
  return { store, board: store.resolveBoard(board.id), card }
}
test('T-U-5.2.24/T-U-5.2.41 releases an incomplete card to its assignment column with Cate history and comment', async () => {
  const f = await fixture()
  const released = await releaseWorkerCards([f.board], worker, 'incomplete', ['Evidence browser'], Date.now() + 120000)
  expect(released).toStrictEqual([f.card.id])
  const card = await f.board.readCard(f.card.id)
  expect(card).toMatchObject({ assignee: null, status: 'to-do' })
  expect(card.comments.at(-1)).toMatchObject({ author: 'system:cate', text: expect.stringContaining('exited (incomplete). Panels kept: Evidence browser.') })
  expect((await readHistory(f.board)).at(-1)).toMatchObject({ action: 'worker-exited', actor: worker.id, outcome: 'incomplete' })
})
test.each(['done', 'incomplete', 'aborted', 'failed'] as const)('T-U-5.2.41 D-123 preserves terminal attribution on %s and boot sweep', async outcome => {
  const f = await fixture()
  await boardOps.move(owner, f.store, { card: f.card.id, column: 'Done' })
  const before = await f.board.readCard(f.card.id)
  const history = await readHistory(f.board)
  await expect(releaseWorkerCards([f.board], worker, outcome, [])).resolves.toStrictEqual([])
  await expect(releaseEndedActorCards([f.board], [{ ...worker, kind: 'agent', endedAt: 'ended' } as Actor])).resolves.toStrictEqual([])
  await expect(f.board.readCard(f.card.id)).resolves.toStrictEqual(before)
  await expect(readHistory(f.board)).resolves.toStrictEqual(history)
})
test('REQ-034 keeps an escalated card in place for the parent to resolve', async () => {
  const f = await fixture()
  await expect(releaseWorkerCards([f.board], worker, 'escalate', [])).resolves.toStrictEqual([])
  await expect(f.board.readCard(f.card.id)).resolves.toMatchObject({ status: 'in-flight', assignee: worker.id })
})
test('T-U-5.2.25/T-U-5.2.38 closes only unnamed panels without another live target or lock', () => {
  const actors = [{ id: 'other' }, { id: 'ended', endedAt: 'now' }] as Actor[]
  const panel = { panelId: 'p' }
  expect(unsharedReason({ ...panel, name: 'Keep' }, worker.id, actors, () => undefined, [])).toBe('named')
  expect(unsharedReason(panel, worker.id, actors, id => id === 'other' ? 'p' : undefined, [])).toBe('targeted-by-another-actor')
  expect(unsharedReason(panel, worker.id, actors, () => undefined, [{ holderActorId: 'other' }])).toBe('locked-by-another-actor')
  expect(unsharedReason(panel, worker.id, actors, id => id === 'ended' ? 'p' : undefined, [{ holderActorId: worker.id }])).toBeUndefined()
})

test('T-U-5.2.24 boot sweep releases a stale non-worker card with exact system comment and history', async () => {
  const f = await fixture()
  const now = Date.now() + 120000
  await releaseEndedActorCards([f.board], [{ ...worker, kind: 'agent', endedAt: 'ended' } as Actor], [], now)
  const card = await f.board.readCard(f.card.id)
  expect(card).toMatchObject({ assignee: null, status: 'to-do' })
  expect(card.comments.at(-1)).toMatchObject({ author: 'system:cate', text: 'Researcher held this card for 2 min and exited (failed). Panels kept: none.' })
  expect((await readHistory(f.board)).at(-1)).toMatchObject({ action: 'worker-exited', actor: worker.id, outcome: 'failed', panelsKept: [], heldMinutes: 2 })
  await releaseEndedActorCards([f.board], [{ ...worker, kind: 'agent', endedAt: 'ended' } as Actor], [], now)
  expect((await readHistory(f.board)).filter(event => event.action === 'worker-exited')).toHaveLength(1)
})

test('T-U-5.2.16 unresolved escalation survives abnormal exit until a resolution event', async () => {
  const f = await fixture()
  await f.board.write(f.card.id, card => ({ ...card, blocked_on: 'human' }), () => [{ actor: worker.id, action: 'escalation-raised', card: f.card.id, reason: 'escalate', from: worker.id, to: 'human' }])
  const before = await f.board.readCard(f.card.id)
  await expect(releaseWorkerCards([f.board], worker, 'failed', [])).resolves.toStrictEqual([])
  await expect(f.board.readCard(f.card.id)).resolves.toStrictEqual(before)
  await f.board.write(f.card.id, card => ({ ...card, blocked_on: null }), () => [{ actor: worker.id, action: 'escalation-resolved', card: f.card.id, by: 'human', outcome: 'continue' }])
  await expect(releaseWorkerCards([f.board], worker, 'failed', [])).resolves.toStrictEqual([f.card.id])
})

test.each([null, 'human'] as const)('T-U-5.2.16 T-U-5.2.24 releases a reassigned card with an old escalation and blocker %s', async blockedOn => {
  const f = await fixture()
  await f.board.write(f.card.id, card => ({ ...card, blocked_on: 'human' }), () => [{ actor: worker.id, action: 'escalation-raised', card: f.card.id, from: worker.id, to: 'human' }])
  await boardOps.setBlocked({ actor: { ...worker, kind: 'agent' }, sessionKey: worker.id }, f.store, { card: f.card.id, blockedOn: null })
  const next = { id: 'cate-agent:ws:next', displayName: 'Next' }
  await boardOps.assign(owner, f.store, { card: f.card.id, actor: next.id })
  await boardOps.setBlocked({ actor: { ...next, kind: 'agent' }, sessionKey: next.id }, f.store, { card: f.card.id, blockedOn })
  await expect(releaseWorkerCards([f.board], next, 'failed', [])).resolves.toStrictEqual([f.card.id])
  expect((await f.board.readCard(f.card.id)).assignee).toBeNull()
})
test('T-U-5.2.16 T-U-5.2.24 releases the escalating holder after it clears its own blocker', async () => {
  const f = await fixture()
  await f.board.write(f.card.id, card => ({ ...card, blocked_on: 'human' }), () => [{ actor: worker.id, action: 'escalation-raised', card: f.card.id, from: worker.id, to: 'human' }])
  await boardOps.setBlocked({ actor: { ...worker, kind: 'agent' }, sessionKey: worker.id }, f.store, { card: f.card.id, blockedOn: null })
  await expect(releaseWorkerCards([f.board], worker, 'failed', [])).resolves.toStrictEqual([f.card.id])
})
