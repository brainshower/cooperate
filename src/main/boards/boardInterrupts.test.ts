import fs from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { createInterruptStore } from '../interrupts/interruptStore'
import { createWorkspaceBoardStore } from './boardRegistry'
import { createLockStore } from '../locks/lockStore'
import { boardOps } from './boardOps'
import { connectBoardInterrupts, inferSourceCard, validateSourceCard, reconcileResolvedCardInterrupts } from './boardInterrupts'
import { readHistory } from './history'
import { makeTestTemp } from '../../test/testTempFolder'
const actor = { id: 'agent:one', displayName: 'Ada', kind: 'agent' as const, color: '#aabbcc' }
const caller = { actor, sessionKey: 'one' }
const human = { actor: { ...actor, id: 'human', kind: 'human' as const }, sessionKey: 'human' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })
async function setup() {
  const dir = makeTestTemp('board-interrupt-')
  let time = Date.parse('2026-09-14T08:00:00Z')
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: dir, locks: createLockStore(), clock: () => time })
  await store.load()
  const board = (await boardOps.create(caller, store, { name: 'Plan', visibility: 'workspace' })).board!
  const authority = createInterruptStore({ userData: dir, now: () => time,
    validateSourceCard: (input, cardId) => validateSourceCard(input, cardId, store),
    resolveSourceCard: input => inferSourceCard(input, store), validateAcquire: () => ({ surfaceId: 'browser', site: 'example.test' }) })
  const links = connectBoardInterrupts(authority, { workspace: async () => store, human: () => human, logger: console })
  cleanups.push(async () => { links.dispose(); authority.dispose(); await store.close(); await fs.rm(dir, { recursive: true, force: true }) })
  return { store, board, authority, links, advance: () => { time += 1000 } }
}
it('T-U-5.1.53 infers only a single assigned card and preserves explicit sourceCard', async () => {
  const { store, board, authority, links } = await setup()
  const input = { actor, workspaceId: 'ws', source: 'cate-ask' as const, payload: { questions: [{ text: 'Which source?' }] } }
  expect(authority.create(input).sourceCard).toBeUndefined()
  const first = (await boardOps.add(caller, store, { board: board.id, title: 'First', assign: actor.id })).card!
  expect(authority.create(input).sourceCard).toBe(first.id)
  await links.flush()
  await boardOps.add(caller, store, { board: board.id, title: 'Second', assign: actor.id })
  expect(authority.create(input).sourceCard).toBeUndefined()
  expect(authority.create({ ...input, sourceCard: first.id }).sourceCard).toBe(first.id)
  await links.flush()
})
it('T-U-5.1.54 links an acquire, comments with raiser identity, refreshes activity and keeps links after resolution', async () => {
  const { store, board, authority, links, advance } = await setup()
  const card = (await boardOps.add(caller, store, { board: board.id, title: 'Research', assign: actor.id })).card!
  advance()
  const record = authority.create({ actor, workspaceId: 'ws', source: 'cate-ask', reason: 'acquire', surfaceId: 'browser',
    narrative: 'The archive requires your login.\nThe paper is unavailable elsewhere.', payload: { questions: [{ text: 'Please log in' }] } })
  await links.flush()
  const linked = (await boardOps.readCard(human, store, { card: card.id })).card
  expect(record.sourceCard).toBe(card.id)
  expect(linked.linked_interrupts).toStrictEqual([record.id])
  expect(linked.blocked_on).toBeNull()
  expect(linked.last_activity_at > card.last_activity_at).toBe(true)
  expect(linked.comments.at(-1)).toMatchObject({ author: actor.id, text: 'Asked the human: The archive requires your login.' })
  advance(); authority.resolve(record.id, 'accept', { answeredBy: 'human:window:1' }); await links.flush()
  const resolved = (await boardOps.readCard(human, store, { card: card.id })).card
  expect(resolved.linked_interrupts).toStrictEqual([record.id]); expect(resolved.last_activity_at > linked.last_activity_at).toBe(true)
  const history = await readHistory(store.resolveCard(card.id).folder)
  expect(history).toContainEqual(expect.objectContaining({ action: 'interrupt-raised', actor: actor.id, card: card.id, interrupt: record.id }))
  expect(history).toContainEqual(expect.objectContaining({ action: 'interrupt-resolved', resolution: 'accept', interrupt: record.id }))
})
it('T-U-5.1.29 join acceptance and decline use membership operations and history', async () => {
  const { store, board, authority, links } = await setup()
  await boardOps.settings(caller, store, { board: board.id, visibility: 'private' })
  const reader = { ...actor, id: 'agent:pi:reader', displayName: 'Reader' }
  const reading = () => boardOps.show({ actor: reader, sessionKey: 'reader' }, store, { board: board.id })
  const request = () => authority.create({ actor: reader, workspaceId: 'ws', source: 'ask_user', reason: 'join-request',
    narrative: 'The human assigned me to this research.', payload: { boardId: board.id, boardName: board.name } })
  const declined = request()
  await expect(reading()).rejects.toMatchObject({ code: 'not-participant' })
  authority.resolve(declined.id, 'decline'); await links.flush()
  expect(store.resolveBoard(board.id).read().board.participants).not.toContain(reader.id)
  await expect(reading()).rejects.toMatchObject({ code: 'not-participant' })
  const accepted = request(); expect(accepted).toMatchObject({ blocking: false, tier: 'active', state: 'pending' })
  await expect(reading()).rejects.toMatchObject({ code: 'not-participant' })
  authority.resolve(accepted.id, 'accept'); await links.flush()
  expect(store.resolveBoard(board.id).read().board.participants).toContain(reader.id)
  expect((await reading()).board.id).toBe(board.id)
  const history = await readHistory(store.resolveBoard(board.id).folder)
  expect(history).toContainEqual(expect.objectContaining({ action: 'participant-request-declined', actor: reader.id, interrupt: declined.id }))
  expect(history).toContainEqual(expect.objectContaining({ action: 'participant-added', via: 'join-accepted' }))
})

it('rejects an invalid or inaccessible explicit card before persisting an Interrupt', async () => {
  const { store, board, authority } = await setup()
  const card = (await boardOps.add(caller, store, { board: board.id, title: 'Restricted' })).card!
  const input = { actor: { ...actor, id: 'agent:reader' }, workspaceId: 'ws', source: 'cate-ask' as const,
    payload: { questions: [{ text: 'Question' }] } }
  expect(() => authority.create({ ...input, sourceCard: 'crd_missing' })).toThrow()
  expect(() => authority.create({ ...input, sourceCard: card.id })).toThrow('Join the board')
  expect(authority.listPending()).toStrictEqual([])
})

it('reconciles restart cancellation into card history exactly once', async () => {
  const { store, board, authority, links } = await setup()
  const card = (await boardOps.add(caller, store, { board: board.id, title: 'Research', assign: actor.id })).card!
  const record = authority.create({ actor, workspaceId: 'ws', source: 'cate-ask', payload: { questions: [{ text: 'Which source?' }] } })
  await links.flush(); links.dispose()
  authority.resolve(record.id, 'cancel', { cancelledBy: 'restart' })
  await reconcileResolvedCardInterrupts(store, authority.list(), human)
  await reconcileResolvedCardInterrupts(store, authority.list(), human)
  expect((await readHistory(store.resolveCard(card.id).folder)).filter(event => event.action === 'interrupt-resolved' && event.interrupt === record.id))
    .toStrictEqual([expect.objectContaining({ resolution: 'cancel' })])
  expect((await boardOps.readCard(human, store, { card: card.id })).card.linked_interrupts).toStrictEqual([record.id])
})
async function escalated(store: Awaited<ReturnType<typeof setup>>['store'], authority: Awaited<ReturnType<typeof setup>>['authority'], boardId: string) {
  const card = (await boardOps.add(caller, store, { board: boardId, title: 'Research', assign: actor.id })).card!
  await store.resolveCard(card.id).write(card.id, current => ({ ...current, blocked_on: 'human' }),
    () => [{ actor: actor.id, action: 'escalation-raised', card: card.id, reason: 'escalate', from: actor.id, to: 'human' }, { actor: actor.id, action: 'blocked-set', card: card.id, blocked_on: 'human' }])
  const record = authority.create({ actor, workspaceId: 'ws', source: 'worker-return', reason: 'escalate', blocking: false, reversibility: 'reversible',
    affordances: { cancel: true }, narrative: 'Could not finish', sourceCard: card.id, payload: { escalation: { summary: 'Could not finish', fromActorId: actor.id } } })
  return { card, record }
}
it('clearing an escalation from Needs Input resolves the card as cleared', async () => {
  const { store, board, authority, links } = await setup()
  const { card, record } = await escalated(store, authority, board.id)
  await links.flush()
  authority.clear(record.id, 'human:window:1'); await links.flush()
  const cleared = (await boardOps.readCard(human, store, { card: card.id })).card
  expect(cleared.blocked_on).toBeNull()
  expect(authority.list().filter(item => item.state === 'pending' && item.sourceCard === card.id)).toStrictEqual([])
  const history = await readHistory(store.resolveCard(card.id).folder)
  expect(history.filter(event => event.card === card.id).map(event => event.action).slice(-3)).toStrictEqual(['interrupt-resolved', 'escalation-resolved', 'blocked-cleared'])
  expect(history.at(-2)).toMatchObject({ action: 'escalation-resolved', by: human.actor.id, outcome: 'cleared' })
})
it('a restart cancellation of an escalation leaves the card blocked', async () => {
  const { store, board, authority, links } = await setup()
  const { card, record } = await escalated(store, authority, board.id)
  await links.flush(); links.dispose()
  authority.resolve(record.id, 'cancel', { cancelledBy: 'restart' })
  await reconcileResolvedCardInterrupts(store, authority.list(), human)
  expect((await boardOps.readCard(human, store, { card: card.id })).card.blocked_on).toBe('human')
  expect((await readHistory(store.resolveCard(card.id).folder)).map(event => event.action)).not.toContain('escalation-resolved')
})

it('archived boards do not infer sourceCard and reject explicit linking before persistence', async () => {
  const { store, board, authority } = await setup()
  const card = (await boardOps.add(caller, store, { board: board.id, title: 'Old work', assign: actor.id })).card!
  await boardOps.archiveBoard(caller, store, { board: board.id })
  const input = { actor, workspaceId: 'ws', source: 'cate-ask' as const, payload: { questions: [{ text: 'A new question' }] } }
  expect(authority.create(input).sourceCard).toBeUndefined()
  const before = authority.list().length
  expect(() => authority.create({ ...input, sourceCard: card.id })).toThrow('Restore the archived')
  expect(authority.list()).toHaveLength(before)
})

it('pre-resolved notifications retain both card linkage and resolution history', async () => {
  const { store, board, authority, links } = await setup()
  const card = (await boardOps.add(caller, store, { board: board.id, title: 'Research', assign: actor.id })).card!
  const record = authority.create({ actor, workspaceId: 'ws', source: 'notify', reason: 'inform', payload: { message: 'Source found' } })
  await links.flush()
  expect(record.state).toBe('answered')
  expect((await readHistory(store.resolveCard(card.id).folder)).filter(event => event.interrupt === record.id).map(event => event.action))
    .toStrictEqual(['interrupt-raised', 'interrupt-resolved'])
})

it('a hand-edited assignment without participation does not prevent requesting to join', async () => {
  const { store, board, authority } = await setup()
  const stranger = { ...actor, id: 'agent:stranger' }
  const card = (await boardOps.add(caller, store, { board: board.id, title: 'Hand edited' })).card!
  await store.resolveCard(card.id).write(card.id, current => ({ ...current, assignee: stranger.id }), { actor: 'human', action: 'card-edited' })
  const record = authority.create({ actor: stranger, workspaceId: 'ws', source: 'ask_user', reason: 'join-request',
    narrative: 'The human assigned this work in the file.', payload: { boardId: board.id, boardName: board.name } })
  expect(record.sourceCard).toBeUndefined()
  expect(record.state).toBe('pending')
})
