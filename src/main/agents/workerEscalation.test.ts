// Test Plan: phase-5-multi-agent-research §4.2
import fs from 'node:fs/promises'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import type { Actor } from '../../shared/types'
import type { BoardCaller } from '../../shared/boards'
import { boardOps } from '../boards/boardOps'
import { createWorkspaceBoardStore } from '../boards/boardRegistry'
import { createLockStore } from '../locks/lockStore'
import { readHistory } from '../boards/history'
import { createInterruptStore } from '../interrupts/interruptStore'
import { createWorkerEscalation } from './workerEscalation'
import { createWorkerResults } from './workerResults'
import type { SpawnCaller } from '../../shared/teams'
import { makeTestTemp } from '../../test/testTempFolder'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })
async function setup(parent = true) {
  const root = makeTestTemp('escalation-')
  let clock = Date.parse('2026-09-14T08:00:00Z')
  const lead = { id: 'cate-agent:ws:lead', kind: 'agent', displayName: 'Lead', color: '#112233', createdAt: 'now' } as Actor
  const worker = { id: 'cate-agent:ws:worker', kind: 'agent', displayName: 'Worker', color: '#445566', createdAt: 'now', ...(parent ? { parentActorId: 'cate-agent:ws:lead' } : {}) } as Actor
  const actors = new Map([['cate-agent:ws:lead', lead], ['cate-agent:ws:worker', worker]])
  const owner: BoardCaller = { actor: lead, sessionKey: 'lead-session' }
  const workerCaller: BoardCaller = { actor: worker, sessionKey: 'worker-session' }
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore(), clock: () => clock })
  await store.load()
  const interrupts = createInterruptStore({ userData: root, now: () => clock })
  cleanups.push(async () => { interrupts.dispose(); await store.close(); await fs.rm(root, { recursive: true, force: true }) })
  const board = (await boardOps.create(owner, store, { name: 'Research', at: 'research', visibility: 'workspace' })).board!
  const card = (await boardOps.add(owner, store, { board: board.id, title: 'Inspect source', assign: worker.id, column: 'In-flight' })).card!
  clock += 1000
  const interrupt = vi.fn((input: Parameters<typeof interrupts.create>[0]) => interrupts.create(input))
  const escalate = createWorkerEscalation({ actor: id => actors.get(id), boards: async () => store, interrupt })
  return { root, store, interrupts, interrupt, escalate, owner, workerCaller, worker, actors, board, card, now: () => new Date(clock).toISOString(), advance: () => { clock += 1000 } }
}

test('T-U-5.2.15 / T-U-5.2.16 keeps a worker escalation on its card and returns the intact result to its parent without an Interrupt', async () => {
  const f = await setup()
  const deliver = vi.fn(async () => {})
  const caller: SpawnCaller = { ...f.owner, actor: f.actors.get('cate-agent:ws:lead')!, workspaceId: 'ws' }
  const results = createWorkerResults({ actor: id => f.actors.get(id), now: Date.now,
    cards: async () => [{ id: f.card.id, terminal: false }],
    disposition: async () => ({ cardsReleased: [], panelsKept: [] }), persist: () => {}, deliver,
    escalate: async (run, result) => { await f.escalate(run.worker.actorId, 'ws', result, run.worker.panelId) },
  })
  results.registerWorker(caller, { goal: 'Research the assigned sources', role: 'researcher', task: 'Inspect source', taskText: 'Inspect source', host: 'pi', lifetime: 'one-shot', tools: ['read'], grants: [], systemPrompt: 'Rules' }, { actorId: 'cate-agent:ws:worker', displayName: 'Worker', panelId: 'worker-panel' })
  results.declare('cate-agent:ws:worker', { outcome: 'escalate', summary: 'The source could not be verified.', narrative: 'Two editions disagree.' })
  const result = await results.settleWorker('cate-agent:ws:worker')
  expect(result).toMatchObject({ outcome: 'escalate', narrative: 'Two editions disagree.' })
  expect(deliver).toHaveBeenCalledWith('cate-agent:ws:lead', result)
  expect(f.interrupt).not.toHaveBeenCalled()
  expect(f.interrupts.listPending()).toStrictEqual([])
  const card = await f.store.resolveCard(f.card.id).readCard(f.card.id)
  expect(card).toMatchObject({ status: f.card.status, order: f.card.order, assignee: 'cate-agent:ws:worker', blocked_on: 'cate-agent:ws:lead', last_activity_at: f.now() })
  expect(card.comments.at(-1)).toMatchObject({ author: 'cate-agent:ws:worker', text: 'Two editions disagree.\n\nThe source could not be verified.' })
  await expect(readHistory(f.store.resolveCard(card.id))).resolves.toStrictEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'escalation-raised', actor: 'cate-agent:ws:worker', card: card.id, reason: 'escalate', from: 'cate-agent:ws:worker', to: 'cate-agent:ws:lead' }),
    expect.objectContaining({ action: 'blocked-set', blocked_on: 'cate-agent:ws:lead' }),
  ]))
})

test.each(['escalate', 'handoff'] as const)('T-U-5.2.15 top-level %s creates one active cancel-only attributed Interrupt; Clear is human cancellation', async outcome => {
  const f = await setup(false)
  await f.escalate('cate-agent:ws:worker', 'ws', { outcome, summary: 'Source conflict', narrative: 'Two editions disagree.\nNeed a decision.' }, 'worker-panel')
  const records = f.interrupts.listPending()
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ actor: { id: 'cate-agent:ws:worker', displayName: 'Worker', kind: 'agent', color: '#445566' }, source: 'worker-return', reason: 'escalate', tier: 'active', blocking: false, affordances: { cancel: true }, surfaceId: 'worker-panel', askerPanelId: 'worker-panel', narrative: 'Two editions disagree.\nNeed a decision.', sourceCard: f.card.id,
    payload: { escalation: { summary: 'Source conflict', cardId: f.card.id, boardId: f.board.id, fromActorId: 'cate-agent:ws:worker' } } })
  expect((await f.store.resolveCard(f.card.id).readCard(f.card.id)).blocked_on).toBe('human')
  f.interrupts.clear(records[0].id, 'human-session')
  expect(f.interrupts.get(records[0].id)).toMatchObject({ state: 'cancelled', cancelledBy: 'human' })
})

test('T-U-5.2.15 orphan escalation goes to the human and an incomplete result never raises anything', async () => {
  const f = await setup()
  f.actors.set('cate-agent:ws:lead', { ...f.actors.get('cate-agent:ws:lead')!, endedAt: 'ended' })
  await f.escalate('cate-agent:ws:worker', 'ws', { outcome: 'incomplete', summary: 'No result' })
  expect(f.interrupt).not.toHaveBeenCalled()
  expect((await f.store.resolveCard(f.card.id).readCard(f.card.id)).blocked_on).toBeNull()
  await f.escalate('cate-agent:ws:worker', 'ws', { outcome: 'escalate', summary: 'Lead no longer available' })
  expect(f.interrupts.listPending()).toHaveLength(1)
  expect(f.interrupts.listPending()[0].narrative).toBe('Lead no longer available')
  expect((await f.store.resolveCard(f.card.id).readCard(f.card.id)).blocked_on).toBe('human')
})

test.each(['reassigned', 'moved', 'cleared', 'removed'] as const)('T-U-5.2.16 owner resolution %s clears the escalation and records both history events', async outcome => {
  const f = await setup()
  await f.escalate('cate-agent:ws:worker', 'ws', { outcome: 'handoff', summary: 'Need help', narrative: 'Missing evidence' })
  f.advance()
  if (outcome === 'removed') await boardOps.remove(f.owner, f.store, { board: f.board.id, actor: f.worker.id })
  if (outcome === 'reassigned') await boardOps.assign(f.owner, f.store, { card: f.card.id, actor: 'replacement' })
  if (outcome === 'moved') await boardOps.move(f.owner, f.store, { card: f.card.id, column: 'Done' })
  if (outcome === 'cleared') await boardOps.setBlocked(f.owner, f.store, { card: f.card.id, blockedOn: null })
  expect((await f.store.resolveCard(f.card.id).readCard(f.card.id)).blocked_on).toBeNull()
  const history = await readHistory(f.store.resolveCard(f.card.id))
  expect(history.filter(event => event.action === 'escalation-resolved')).toStrictEqual([expect.objectContaining({ card: f.card.id, by: 'cate-agent:ws:lead', outcome: outcome === 'removed' ? 'reassigned' : outcome })])
  expect(history.filter(event => event.action === 'blocked-cleared')).toHaveLength(1)
})

test('T-U-5.2.16 a holder move cannot silently clear its escalation; a human can resolve it', async () => {
  const f = await setup()
  await f.escalate('cate-agent:ws:worker', 'ws', { outcome: 'escalate', summary: 'Need help' })
  await boardOps.move(f.workerCaller, f.store, { card: f.card.id, column: 'Done' })
  expect((await f.store.resolveCard(f.card.id).readCard(f.card.id)).blocked_on).toBe('cate-agent:ws:lead')
  const human: BoardCaller = { actor: { id: 'human', kind: 'human', displayName: 'Human' }, sessionKey: 'human-session' }
  await boardOps.setBlocked(human, f.store, { card: f.card.id, blockedOn: null })
  expect((await readHistory(f.store.resolveCard(f.card.id))).find(event => event.action === 'escalation-resolved')).toMatchObject({ by: 'human', outcome: 'cleared' })
})

test('REQ-038 assignment events preserve assignee provenance and add source-column provenance', async () => {
  const f = await setup()
  await boardOps.assign(f.owner, f.store, { card: f.card.id, actor: 'replacement' })
  expect((await readHistory(f.store.resolveCard(f.card.id))).filter(event => event.action === 'card-assigned').at(-1)).toMatchObject({ from: 'cate-agent:ws:worker', to: 'replacement', columnFrom: 'in-flight' })
  const fresh = (await boardOps.add(f.owner, f.store, { board: f.board.id, title: 'Another' })).card!
  await boardOps.next(f.workerCaller, f.store, { board: f.board.id })
  expect((await readHistory(f.store.resolveCard(fresh.id))).filter(event => event.action === 'card-assigned' && event.card === fresh.id).at(-1)).toMatchObject({ from: null, to: 'cate-agent:ws:worker', columnFrom: fresh.status })
})

test.each(['escalate', 'handoff'] as const)('T-U-5.2.15 T-U-5.2.16 human-parent %s creates an attributed Interrupt and blocks on human', async outcome => {
  const f = await setup()
  f.actors.set('cate-agent:ws:lead', { ...f.actors.get('cate-agent:ws:lead')!, kind: 'human' })
  await f.escalate(f.worker.id, 'ws', { outcome, summary: 'Need evidence', narrative: 'Please choose' })
  expect(f.interrupts.listPending()).toStrictEqual([expect.objectContaining({ reason: 'escalate', actor: expect.objectContaining({ id: f.worker.id }), narrative: 'Please choose' })])
  expect((await f.store.resolveCard(f.card.id).readCard(f.card.id)).blocked_on).toBe('human')
  expect((await readHistory(f.store.resolveCard(f.card.id))).find(event => event.action === 'escalation-raised')).toMatchObject({ reason: 'escalate', to: 'human' })
})
