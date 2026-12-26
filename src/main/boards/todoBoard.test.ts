// Chat trackers — creation, sharing, promotion and archival.
// Test Plan: provisional-boards §2
import fs from 'fs/promises'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
import { boardOps, finishTemporaryBoard } from './boardOps'
import { createWorkspaceBoardStore } from './boardRegistry'
import { createLockStore } from '../locks/lockStore'
import { readHistory } from './history'
import { resolveTodoBoard, type TodoBoardDeps } from './todoBoard'
import type { Actor } from '../../shared/types'
import type { BoardCaller } from '../../shared/boards'
import { makeTestTemp } from '../../test/testTempFolder'

const human: BoardCaller = { actor: { id: 'human:one', kind: 'human', displayName: 'Human' }, sessionKey: 'human' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

function agent(id: string, displayName: string, extra: Partial<Actor> = {}): Actor {
  return { id, displayName, kind: 'agent', color: '#d05c5c', createdAt: '2026-09-30T00:00:00.000Z', ...extra }
}

async function setup(actorList: Actor[], voice: string[] = []) {
  const root = makeTestTemp('todo-')
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore() })
  await store.load()
  cleanups.push(async () => { await store.close(); await fs.rm(root, { recursive: true, force: true }) })
  const actors = new Map(actorList.map(actor => [actor.id, actor]))
  const created: string[] = []
  let heldPanel: string | undefined
  const deps: TodoBoardDeps = {
    store,
    getActor: id => actors.get(id),
    updateActor: (id, metadata) => { actors.set(id, { ...actors.get(id)!, ...metadata }) },
    isVoice: id => voice.includes(id),
    human: () => human,
    async create(caller, args) { created.push(caller.actor.id); return boardOps.create(caller, store, args) },
    humanHeldPanel: () => heldPanel,
  }
  const caller = (id: string): BoardCaller => ({ actor: actors.get(id)!, sessionKey: id })
  return { store, deps, actors, created, caller, holdPanel(panelId: string | undefined) { heldPanel = panelId } }
}

const LEAD = 'cate-agent:ws:cate-direct:lead'
const WORKER = 'cate-agent:ws:worker-1'
const GRANDCHILD = 'cate-agent:ws:worker-2'

test('T-U-12.D5.02 creates one board per chat on first need, records it on the actor, and returns it again after resume', async () => {
  const { deps, actors, created, caller, store } = await setup([agent(LEAD, 'Ada')])
  const peek = await resolveTodoBoard(caller(LEAD), { create: false }, deps)
  expect(peek).toMatchObject({ ok: true, board: null, scope: 'chat', created: false })
  expect(created).toStrictEqual([])

  const first = await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  expect(first).toMatchObject({ ok: true, scope: 'chat', created: true, board: { name: 'Ada to-do' } })
  const id = first.ok ? first.board!.id : ''
  expect(actors.get(LEAD)!.todoBoardId).toBe(id)
  expect(store.record(store.resolveBoard(id)).path).toMatch(/^\.cooperate[\\/]boards[\\/]todo-[0-9a-f]{10}$/)

  // A resumed chat is the same actor: the recorded board comes back, nothing new is made.
  const again = await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  expect(again).toMatchObject({ ok: true, created: false, board: { id }, message: `Your to-do board is Ada to-do (${id}).` })
  expect(created).toStrictEqual([LEAD])
  expect(store.list()).toHaveLength(1)
})

test('T-U-12.D5.03 replaces a recorded board the human archived, and refuses a human caller', async () => {
  const { deps, caller, store } = await setup([agent(LEAD, 'Ada')])
  const first = await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  const id = first.ok ? first.board!.id : ''
  await boardOps.archiveBoard(human, store, { board: id })
  const next = await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  expect(next).toMatchObject({ ok: true, created: true })
  expect(next.ok && next.board!.id).not.toBe(id)
  await expect(resolveTodoBoard(human, { create: true }, { ...deps, getActor: () => ({ ...human.actor, color: '#d05c5c', createdAt: '' }) as Actor })).resolves
    .toMatchObject({ ok: false, code: 'bad-args' })
})

test('T-U-12.D6.01 a board whose panel the human holds is returned with the reclaim path, never replaced', async () => {
  const { deps, caller, created, holdPanel } = await setup([agent(LEAD, 'Ada')])
  await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  holdPanel('kanban-7')
  const held = await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  expect(held).toMatchObject({ ok: true, created: false, heldByHuman: { panelId: 'kanban-7' } })
  expect(held.ok && held.message).toContain('do not create another')
  expect(held.ok && held.message).toContain('ask_user (reason: claim-return-request, panelId: kanban-7)')
  expect(created).toStrictEqual([LEAD])
})

test('T-U-12.D7.02 workers inherit the spawner\'s board with participant access and no join request, and never create one', async () => {
  const { deps, caller, created, store, actors } = await setup([
    agent(LEAD, 'Ada'), agent(WORKER, 'Scout', { parentActorId: LEAD }), agent(GRANDCHILD, 'Scout 2', { parentActorId: WORKER }),
  ])
  // Before the spawner has a board, a worker gets none and makes none.
  await expect(resolveTodoBoard(caller(WORKER), { create: true }, deps)).resolves.toMatchObject({ ok: true, board: null, scope: 'inherited', created: false })
  expect(created).toStrictEqual([])

  const lead = await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  const id = lead.ok ? lead.board!.id : ''
  const worker = await resolveTodoBoard(caller(WORKER), { create: false }, deps)
  expect(worker).toMatchObject({ ok: true, scope: 'inherited', created: false, board: { id } })
  expect(worker.ok && worker.message).toContain('shared with the agent that spawned you')
  const nested = await resolveTodoBoard(caller(GRANDCHILD), { create: true }, deps)
  expect(nested).toMatchObject({ ok: true, scope: 'inherited', board: { id } })
  expect(created).toStrictEqual([LEAD])
  expect(actors.get(WORKER)!.todoBoardId).toBe(id)

  const board = store.resolveBoard(id)
  expect(board.read().board.participants).toStrictEqual([WORKER, GRANDCHILD])
  await expect(readHistory(board)).resolves.toStrictEqual(expect.arrayContaining([expect.objectContaining({ action: 'participant-added', actor: WORKER, via: 'inherited' })]))
  // Cards the worker adds are held immediately, without claiming queued work.
  const card = await boardOps.add(caller(WORKER), store, { board: id, title: 'Read the source' })
  expect(card).toMatchObject({ ok: true, card: { assignee: WORKER } })
  expect(worker.ok && worker.message).toContain('cards you add are yours to move')
  await expect(boardOps.next(caller(WORKER), store, { board: id })).resolves.toMatchObject({ card: null })
  await expect(boardOps.move(caller(WORKER), store, { card: card.card!.id, column: 'in-flight' })).resolves.toMatchObject({ ok: true })
  await expect(boardOps.move(caller(LEAD), store, { card: card.card!.id, column: 'done' })).resolves.toMatchObject({ ok: true })
  await expect(boardOps.assign(caller(LEAD), store, { card: card.card!.id, actor: GRANDCHILD })).resolves.toMatchObject({ card: { assignee: GRANDCHILD } })
})

test('T-U-12.D8.02 voice conversations share one workspace voice board, created on first need', async () => {
  const VOICE_A = 'cate-agent:ws:cate-direct:voice-a'
  const VOICE_B = 'cate-agent:ws:cate-direct:voice-b'
  const VOICE_WORKER = 'cate-agent:ws:voice-worker'
  const { deps, caller, created, store } = await setup([agent(VOICE_A, 'Voice'), agent(VOICE_B, 'Voice 2'), agent(VOICE_WORKER, 'Helper', { parentActorId: VOICE_A })], [VOICE_A, VOICE_B])
  await expect(resolveTodoBoard(caller(VOICE_A), { create: false }, deps)).resolves.toMatchObject({ ok: true, board: null, scope: 'voice' })
  const first = await resolveTodoBoard(caller(VOICE_A), { create: true }, deps)
  expect(first).toMatchObject({ ok: true, scope: 'voice', created: true, board: { name: 'Voice to-do' } })
  const id = first.ok ? first.board!.id : ''
  expect(store.resolveBoard(id).read().board.visibility).toBe('workspace')
  const second = await resolveTodoBoard(caller(VOICE_B), { create: true }, deps)
  expect(second).toMatchObject({ ok: true, scope: 'voice', created: false, board: { id } })
  expect(second.ok && second.message).toContain('shared by every voice conversation in this workspace')
  // A worker the voice conversation spawns inherits the same board.
  await expect(resolveTodoBoard(caller(VOICE_WORKER), { create: true }, deps)).resolves.toMatchObject({ ok: true, scope: 'inherited', board: { id } })
  expect(created).toStrictEqual([VOICE_A])
  expect(store.resolveBoard(id).read().board.participants).toStrictEqual([VOICE_B, VOICE_WORKER])
})

test('T-U-12.D8.03 later voice participants each hold only the cards they add', async () => {
  const voiceIds = ['owner', 'a', 'b'].map(id => `cate-agent:ws:cate-direct:voice-${id}`)
  const [owner, a, b] = voiceIds
  const { deps, caller, store } = await setup(voiceIds.map(id => agent(id, id)), voiceIds)
  const first = await resolveTodoBoard(caller(owner), { create: true }, deps)
  const board = first.ok ? first.board!.id : ''
  for (const id of [a, b]) {
    const result = await resolveTodoBoard(caller(id), { create: true }, deps)
    expect(result).toMatchObject({ board: { id: board }, created: false })
    expect(result.ok && result.message).toContain('As a non-owner participant, cards you add are yours to move')
  }
  const cards = await Promise.all([a, b].map(id => boardOps.add(caller(id), store, { board, title: `Work for ${id}` })))
  for (const [index, id] of [a, b].entries()) {
    const own = cards[index].card!
    const other = cards[1 - index].card!
    expect(own.assignee).toBe(id)
    await boardOps.move(caller(id), store, { card: own.id, column: 'in-flight' })
    await expect(boardOps.move(caller(id), store, { card: other.id, column: 'done' })).rejects.toMatchObject({ code: 'not-card-holder' })
    await expect(boardOps.next(caller(id), store, { board })).resolves.toMatchObject({ card: null })
    await expect(boardOps.next(caller(id), store, { board, column: 'in-flight' })).resolves.toMatchObject({ card: null })
  }
  const planned = (await boardOps.add(caller(owner), store, { board, title: 'Queued work' })).card!
  expect(planned.assignee).toBeNull()
  await expect(boardOps.next(caller(a), store, { board })).resolves.toMatchObject({ card: { id: planned.id, assignee: a } })
})

test('T-U-12.2.R5.03 to-do boards describe themselves: the chat\'s names its agent, the voice board says it is shared', async () => {
  const VOICE_ACTOR = 'cate-agent:ws:voice-1'
  const { deps, caller, store } = await setup([agent(LEAD, 'Ada'), agent(VOICE_ACTOR, 'Voice')], [VOICE_ACTOR])
  const chat = await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  const voice = await resolveTodoBoard(caller(VOICE_ACTOR), { create: true }, deps)
  expect(store.resolveBoard(chat.ok ? chat.board!.id : '').read().board.description).toBe('To-do list for Ada')
  expect(store.resolveBoard(voice.ok ? voice.board!.id : '').read().board.description).toBe('Shared to-do list for voice conversations in this workspace')
})

// Requirement: REQ-002: When a person adds a card, the tracker shall become permanent.
test('T-I-12.9.02 viewing leaves the tracker temporary and human work keeps it across reload', async () => {
  const { deps, caller, store } = await setup([agent(LEAD, 'Ada')])
  await resolveTodoBoard(caller(LEAD), { create: true }, deps)
  const tracker = store.list()[0]
  const board = tracker.read().board.id
  await boardOps.show(human, store, { board })
  await tracker.reload()
  expect(tracker.read().board.temporary).toBe(true)
  await boardOps.add(human, store, { board, title: 'My task' })
  await tracker.reload()
  expect(tracker.read().board.temporary).toBe(false)
})

// Requirement: REQ-003: When the owner succeeds, the app shall archive only completed idle trackers.
test('T-I-12.9.03 unfinished and shared work stays, finished work archives and a fresh tracker replaces it', async () => {
  const { deps, caller, store } = await setup([agent(LEAD, 'Ada'), agent(WORKER, 'Sam', { parentActorId: LEAD })])
  const owner = caller(LEAD)
  await resolveTodoBoard(owner, { create: true }, deps)
  const tracker = store.list()[0]
  const board = tracker.read().board.id
  expect(tracker.read().board.temporary).toBe(true)
  const finish = (who = owner, busy = false) => finishTemporaryBoard(who, store, board, () => busy)
  const card = (await boardOps.add(owner, store, { board, title: 'Check' })).card!.id
  await finish()
  expect(tracker.read().board.archived_at).toBeNull()
  await boardOps.move(owner, store, { card, column: 'Done' })
  await resolveTodoBoard(caller(WORKER), { create: true }, deps)
  await finish(caller(WORKER))
  await finish(owner, true)
  expect(tracker.read().board.archived_at).toBeNull()
  await finish()
  expect(tracker.read().board.archived_at).toStrictEqual(expect.any(String))
  await expect(resolveTodoBoard(owner, { create: true }, deps)).resolves.toMatchObject({ created: true })
  await boardOps.settings(human, store, { board, unarchive: true })
  expect(tracker.read().board).toMatchObject({ archived_at: null, temporary: false })
})

// Requirement: REQ-003: The app shall preserve boards with a human contribution, delivery or blocker.
test('T-I-12.9.04 concurrent comment and delivery keep finished boards', async () => {
  const { caller, store } = await setup([agent(LEAD, 'Ada')])
  const owner = caller(LEAD)
  const states = []
  for (const name of ['Discussion', 'Delivery', 'Blocked']) {
    const board = (await boardOps.create(owner, store, { name, temporary: true })).board!.id
    const card = (await boardOps.add(owner, store, { board, title: 'Check', column: 'Done' })).card!.id
    if (name === 'Blocked') await boardOps.setBlocked(owner, store, { card, blockedOn: 'human' })
    await Promise.all([
      name === 'Discussion' && boardOps.comment(human, store, { card, text: 'Keep this' }),
      finishTemporaryBoard(owner, store, board, () => false, name === 'Delivery'),
    ])
    states.push(store.resolveBoard(board).read().board)
  }
  expect(states).toMatchObject([
    { archived_at: null, temporary: false }, { archived_at: null, temporary: false }, { archived_at: null, temporary: true },
  ])
})

// Requirement: REQ-004: The review shall offer only identifiable trackers without human edits.
test('T-U-12.9.07 legacy review requires creation evidence and ignores views but protects edits', async () => {
  const { isLegacyTracker } = await import('../../shared/boards')
  const { store, caller } = await setup([agent(LEAD, 'Ada')])
  const board = (await boardOps.create(caller(LEAD), store, { name: 'Plan', at: '.cooperate/boards/todo-1234567890' })).board!
  const history = await readHistory(store.resolveBoard(board.id))
  const creator = { ...caller(LEAD).actor, todoBoardId: board.id }
  expect(isLegacyTracker(board, [], creator)).toBe(false)
  expect(isLegacyTracker(board, history, creator)).toBe(true)
  expect(isLegacyTracker(board, history, undefined)).toBe(false)
  const viewed = [...history, { actor: human.actor.id, ts: '', action: 'seen' as const }]
  expect(isLegacyTracker(board, viewed, creator)).toBe(true)
  expect(isLegacyTracker(board, [...viewed, { actor: human.actor.id, ts: '', action: 'card-created' }], creator)).toBe(false)
})
