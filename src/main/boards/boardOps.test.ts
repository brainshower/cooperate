// Board operations — lifecycle, permissions and card changes
// Test Plans: phase-5-multi-agent-research §4.1, map-board-nav-open §2
// NO-TRACE: Legacy cases exercise the board operations contract.
import { movePlacementCases, invalidMovePositions } from '../nodes/moveTestCases'
import fs from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { boardOps, executeBoardOperation, keyBetween, recordInterruptRaised, recordInterruptResolved, acceptJoin, declineJoin } from './boardOps'
import { createWorkspaceBoardStore, type WorkspaceBoardStore } from './boardRegistry'
import { createLockStore } from '../locks/lockStore'
import { readHistory, deriveCardTiming } from './history'
import { stalledIdleMinutes } from './stalled'
import { namedColumns, templates } from './templates'
import type { BoardCaller, BoardOperation, BoardOperationMap } from '../../shared/boards'
import { BRAND } from '../../shared/brand'
import * as capture from '../journal/captureRuntime'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const human: BoardCaller = { actor: { id: 'human:one', kind: 'human', displayName: 'Human' }, sessionKey: 'human' }
const owner: BoardCaller = { actor: { id: 'agent:pi:owner', kind: 'agent', displayName: 'Owner' }, sessionKey: 'owner' }
const participant: BoardCaller = { actor: { id: 'agent:pi:participant', kind: 'agent', displayName: 'Participant' }, sessionKey: 'participant' }
const reader: BoardCaller = { actor: { id: 'agent:pi:reader', kind: 'agent', displayName: 'Reader' }, sessionKey: 'reader' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())); vi.restoreAllMocks() })
async function setup(options: Partial<Parameters<typeof createWorkspaceBoardStore>[0]> = {}) {
  const root = makeTestTemp('ops-'); let time = Date.parse('2026-09-14T08:00:00Z'); const locks = createLockStore()
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks, clock: () => time, ...options })
  cleanups.push(async () => { await store.close(); await fs.rm(root, { recursive: true, force: true }) }); await store.load()
  const created = await boardOps.create(owner, store, { name: 'Research', at: 'research', visibility: 'workspace' }); const board = created.board!.id
  await boardOps.invite(owner, store, { board, actor: participant.actor.id })
  return { store, root, locks, board, advance: (ms: number) => { time += ms }, now: () => time }
}
async function added(store: WorkspaceBoardStore, board: string, title = 'A', assign?: string) { return (await boardOps.add(owner, store, { board, title, assign })).card! }

describe('participant-created card ownership (REQ-011 revised 2026-11-06)', () => {
  it('self-holds a persisted card and permits move, comment and completion without claiming', async () => {
    const { store, board } = await setup()
    const card = (await boardOps.add(participant, store, { board, title: 'My work' })).card!
    expect(card.assignee).toBe(participant.actor.id)
    expect((await store.resolveBoard(board).readCard(card.id)).assignee).toBe(participant.actor.id)
    expect(await boardOps.next(participant, store, { board })).toMatchObject({ card: null })
    await boardOps.move(participant, store, { card: card.id, column: 'In-flight' })
    await boardOps.comment(participant, store, { card: card.id, text: 'Verified findings' })
    expect((await boardOps.move(participant, store, { card: card.id, column: 'Done' })).card).toMatchObject({
      assignee: participant.actor.id, status: 'done', comments: [expect.objectContaining({ text: 'Verified findings' })],
    })
    expect((await readHistory(store.resolveBoard(board))).filter(event => event.card === card.id).map(event => event.action))
      .toStrictEqual(['card-created', 'card-moved', 'comment-added', 'card-moved'])
  })

  it('preserves owner/human defaults and explicit assignment while refusing participant assign', async () => {
    const { store, board } = await setup()
    for (const caller of [owner, human]) {
      expect((await boardOps.add(caller, store, { board, title: 'Planned work' })).card!.assignee).toBeNull()
      expect((await boardOps.add(caller, store, { board, title: 'Assigned work', assign: participant.actor.id })).card!.assignee).toBe(participant.actor.id)
    }
    for (const assign of [participant.actor.id, owner.actor.id, reader.actor.id]) {
      await expect(boardOps.add(participant, store, { board, title: 'Not allowed', assign })).rejects.toMatchObject({ code: 'owner-only' })
    }
    await expect(boardOps.add(reader, store, { board, title: 'Not joined' })).rejects.toMatchObject({ code: 'not-participant' })
    expect(store.resolveBoard(board).read().cards).toHaveLength(4)
  })

  it.each(['To-do', 'In-flight', 'Done'])('starts claim timing when self-held creation is in %s', async (column) => {
    const { store, board, advance, now } = await setup()
    const card = (await boardOps.add(participant, store, { board, title: 'Timed work', column })).card!
    expect(card).toMatchObject({ work_started_at: card.created_at, entered_column_at: card.created_at, last_activity_at: card.created_at })
    const config = store.resolveBoard(board).read().board
    const terminal = column === 'Done'
    advance(61 * 60000)
    const elapsed = deriveCardTiming(config, card, [], now()).elapsedMs!
    expect(elapsed).toBe(terminal ? 0 : 61 * 60000)
    expect(elapsed >= config.long_running_after_minutes * 60000).toBe(!terminal)
    expect(stalledIdleMinutes(store.resolveBoard(board).read().cards.find(candidate => candidate.id === card.id)!, terminal, config.stalled_after_minutes, true, now())).toBe(terminal ? undefined : 61)
    await boardOps.comment(participant, store, { card: card.id, text: 'Progress' })
    const updated = await store.resolveBoard(board).readCard(card.id)
    expect(stalledIdleMinutes(store.resolveBoard(board).read().cards.find(candidate => candidate.id === card.id)!, terminal, config.stalled_after_minutes, true, now())).toBeUndefined()
    expect(updated.work_started_at).toBe(card.created_at)
    expect(updated.entered_column_at).toBe(card.created_at)
  })
})

describe('ordering and records', () => {
  it('T-U-5.1.30 inserts 1,000 times at top, bottom and random middle without renumbering neighbours', () => {
    for (const where of ['top', 'bottom', 'middle']) {
      const keys: string[] = []; let random = 7
      for (let i = 0; i < 1000; i++) {
        random = (random * 1664525 + 1013904223) >>> 0
        const index = where === 'top' ? 0 : where === 'bottom' ? keys.length : random % (keys.length + 1)
        const before = [...keys]; const key = keyBetween(keys[index - 1], keys[index]); keys.splice(index, 0, key)
        expect(keys.filter((_, n) => n !== index)).toStrictEqual(before)
        if (index) expect(keys[index - 1] < key).toBe(true)
        if (index + 1 < keys.length) expect(key < keys[index + 1]).toBe(true)
      }
    }
  })
  it('T-U-5.1.35 creates default identity, storage defaults, exact template, custom columns and immutable slug', async () => {
    const { store } = await setup(); const h = await boardOps.create(human, store, { name: 'Human board' }); const a = await boardOps.create(owner, store, { name: 'Agent board' })
    expect(h.board).toMatchObject({ class: 'project-tree', visibility: 'workspace', owner: human.actor.id, created_by: human.actor.id, slug: 'human-board' })
    expect(a.board).toMatchObject({ class: 'scratch', visibility: 'private', path: `${TEST_PROJECT_DIR}/boards/agent-board` }); expect(a.board!.id).toMatch(/^brd_[0-9a-f]{6}$/)
    expect(h.board!.columns.map((c) => [c.name, c.terminal ?? false])).toStrictEqual([['To-do', false], ['In-flight', false], ['Done', true]])
    const renamed = await boardOps.rename(human, store, { board: h.board!.id, name: 'Renamed' }); expect(renamed.board).toMatchObject({ id: h.board!.id, slug: 'human-board', path: 'human-board' })
    expect(Object.keys(templates)).toStrictEqual(['todo']); expect((await boardOps.create(owner, store, { name: 'Tiny', template: 'todo' })).board!.columns.map((c) => c.name)).toStrictEqual(['To-do', 'In-flight', 'Done']) // REQ-056: todo gains its middle column.
    expect((await boardOps.create(owner, store, { name: 'Custom', columns: ['A', 'B', 'C'] })).board!.columns.at(-1)).toMatchObject({ id: 'c', terminal: true })
    await expect(boardOps.create(owner, store, { name: 'Bad', template: 'missing' })).rejects.toMatchObject({ code: 'template-unknown', message: expect.stringContaining('todo') })
  })
  it('T-U-5.1.30 moves/reorders one file and one event; edits keep order; positions count from one', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B'); const c = await added(store, board, 'C')
    const low = store.resolveBoard(board); const before = await fs.readFile(path.join(low.folder, a.filename), 'utf8'); const historyCount = (await readHistory(low)).length
    const reordered = await boardOps.reorder(owner, store, { card: c.id, position: 2 }); expect(reordered.card!.order > a.order && reordered.card!.order < b.order).toBe(true)
    expect(await fs.readFile(path.join(low.folder, a.filename), 'utf8')).toBe(before); expect(await readHistory(low)).toHaveLength(historyCount + 1)
    const edited = await boardOps.edit(owner, store, { card: c.id, title: 'Updated' } /* REQ-055 removes priority. */); expect(edited.card!.order).toBe(reordered.card!.order)
    const moved = await boardOps.move(owner, store, { card: c.id, column: 'In-flight' }); expect(moved.card!.status).toBe('in-flight')
  })
  it('T-U-5.1.18 takes board locks for structural writes and no board lock for a move', async () => {
    const { store, board, locks } = await setup(); const a = await added(store, board); const acquire = vi.spyOn(locks, 'acquire')
    await boardOps.rename(owner, store, { board, name: 'New' }); await boardOps.columnAdd(owner, store, { board, name: 'Review' }); await boardOps.settings(owner, store, { board, stalledAfter: 8 }); await boardOps.invite(owner, store, { board, actor: reader.actor.id })
    expect(acquire.mock.calls.map(([resource]) => resource)).toStrictEqual(Array(4).fill(`board:${board}`)); acquire.mockClear()
    await boardOps.move(owner, store, { card: a.id, column: 'Done' }); expect(acquire).not.toHaveBeenCalled()
  })
  it('racing next calls claim different cards under card locks without moving them', async () => {
    const { store, board, locks } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B'); const acquire = vi.spyOn(locks, 'acquire')
    const results = await Promise.all([boardOps.next(owner, store, { board }), boardOps.next(participant, store, { board })])
    expect(new Set(results.map((result) => result.card!.id))).toStrictEqual(new Set([a.id, b.id])); expect(results.every((result) => result.card!.status === a.status)).toBe(true)
    expect(acquire.mock.calls.filter(([resource]) => resource.startsWith('card:')).length).toBeGreaterThanOrEqual(2); expect(locks.list()).toHaveLength(0); expect(await boardOps.next(owner, store, { board })).toMatchObject({ card: null })
  })
  it('T-U-5.1.28 assignments auto-invite, duplicate invite fails, remove unassigns in place, join acceptance uses invite path', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A', reader.actor.id)
    expect(store.record(store.resolveBoard(board)).participants).toContain(reader.actor.id)
    await expect(boardOps.invite(owner, store, { board, actor: reader.actor.id })).rejects.toMatchObject({ code: 'already-participant' })
    await boardOps.remove(owner, store, { board, actor: reader.actor.id }); expect((await boardOps.readCard(owner, store, { card: a.id })).card).toMatchObject({ assignee: null, status: a.status, order: a.order })
    await acceptJoin(human, store, { board, actor: reader.actor.id, interruptId: 'int_1' }); await declineJoin(human, store, { board, actor: 'agent:pi:declined', interruptId: 'int_2' })
    const events = await readHistory(store.resolveBoard(board)); expect(events).toStrictEqual(expect.arrayContaining([expect.objectContaining({ action: 'participant-added', actor: reader.actor.id, via: 'assignment' }), expect.objectContaining({ action: 'participant-added', via: 'join-accepted' }), expect.objectContaining({ action: 'participant-request-declined', interrupt: 'int_2' })]))
  })
  it('join requires narrative, returns promptly and keeps one request/history event while pending', async () => {
    let pending = false; const requestJoin = vi.fn(async () => { const existing = pending; pending = true; return { interruptId: 'int_1', existing } }); const { store, board } = await setup({ requestJoin })
    await expect(boardOps.join(reader, store, { board, narrative: '' })).rejects.toMatchObject({ code: 'bad-args' })
    expect(await boardOps.join(reader, store, { board, narrative: 'I can help.' })).toStrictEqual({ interruptId: 'int_1' }); expect(await boardOps.join(reader, store, { board, narrative: 'Still here.' })).toStrictEqual({ interruptId: 'int_1' })
    expect((await readHistory(store.resolveBoard(board))).filter((e) => e.action === 'participant-requested')).toHaveLength(1)
  })
  it('links both directions under both locks, unlinks both and rejects self/direct cycles and cross-board edges', async () => {
    const { store, board, locks } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B'); const acquire = vi.spyOn(locks, 'acquire')
    await boardOps.link(owner, store, { card: a.id, blocks: b.id }); expect(acquire.mock.calls.map(([resource]) => resource).sort()).toStrictEqual([`card:${a.id}`, `card:${b.id}`].sort())
    expect((await boardOps.readCard(owner, store, { card: b.id })).card.waits_for).toStrictEqual([a.id]); await expect(boardOps.link(owner, store, { card: b.id, blocks: a.id })).rejects.toMatchObject({ code: 'bad-args' })
    await expect(boardOps.link(owner, store, { card: a.id, blocks: a.id })).rejects.toMatchObject({ code: 'bad-args' }); await boardOps.unlink(owner, store, { card: b.id, waitsFor: a.id }); expect((await boardOps.readCard(owner, store, { card: a.id })).card.blocks).toStrictEqual([])
    const other = (await boardOps.create(owner, store, { name: 'Other' })).board!.id; const c = await added(store, other, 'C'); await expect(boardOps.link(owner, store, { card: a.id, blocks: c.id })).rejects.toMatchObject({ code: 'bad-args' })
  })
  it('T-U-5.1.33 archives without clearing card fields, restores at bottom or first surviving column, and deletes only archived as human', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A', participant.actor.id); const archived = await boardOps.archive(participant, store, { card: a.id })
    expect(archived.card).toMatchObject({ status: a.status, assignee: participant.actor.id, order: a.order, filename: expect.stringMatching(/^archived\//) })
    await expect(boardOps.delete(owner, store, { card: a.id })).rejects.toMatchObject({ code: 'human-only' }); await boardOps.columnRemove(owner, store, { board, column: a.status }); const restored = await boardOps.restore(owner, store, { card: a.id }); expect(restored.card!.status).toBe('in-flight')
    await expect(boardOps.delete(human, store, { card: a.id })).rejects.toMatchObject({ code: 'bad-args' }); await boardOps.archive(owner, store, { card: a.id }); await boardOps.delete(human, store, { card: a.id }); expect(() => store.resolveCard(a.id)).toThrow('not found')
  })
  it('T-U-5.1.21 archives a board in place, rejects writes, unarchives via settings, and deletes to workspace history only', async () => {
    const { store, board, root } = await setup(); const a = await added(store, board); const folder = store.resolveBoard(board).folder; const lifecycle = vi.fn(); store.subscribeLifecycle(lifecycle)
    await boardOps.archiveBoard(owner, store, { board }); expect((await boardOps.list(owner, store, {})).boards).toStrictEqual([]); expect((await boardOps.list(owner, store, { archived: true })).boards).toHaveLength(1)
    await expect(boardOps.edit(owner, store, { card: a.id, title: 'No' })).rejects.toThrow('is archived'); await expect(boardOps.join(reader, store, { board, narrative: 'No' })).rejects.toThrow('is archived')
    expect(await fs.stat(folder)).toBeDefined(); expect((await readHistory(folder)).some((e) => e.action === 'board-archived')).toBe(false)
    await boardOps.settings(owner, store, { board, unarchive: true }); await expect(boardOps.deleteBoard(human, store, { board })).rejects.toThrow('must be archived'); await boardOps.archiveBoard(owner, store, { board }); await boardOps.deleteBoard(human, store, { board })
    await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' }); expect(store.registry.get()[board]).toBeUndefined(); expect((await readHistory(path.join(root, `${TEST_PROJECT_DIR}/boards`))).map((e) => e.action)).toStrictEqual(['board-archived', 'board-archived', 'board-deleted']); expect(lifecycle).toHaveBeenCalledWith(board, 'deleted')
  })
  // Requirement: REQ-005: If deletion of an intact archived board fails, the board shall remain available for retry.
  it('T-I-0.129.11 keeps an archived board available after a refused delete', async () => {
    const { store, board } = await setup()
    await boardOps.archiveBoard(human, store, { board })
    vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('Folder is locked'))

    await expect(boardOps.deleteBoard(human, store, { board })).rejects.toThrow('Folder is locked')
    await expect(boardOps.list(human, store, { archived: true })).resolves.toMatchObject({ boards: [{ id: board, archived_at: expect.any(String) }] })
    await expect(boardOps.deleteBoard(human, store, { board })).resolves.toMatchObject({ ok: true })
  })

  it('clocks start on assignment/non-first work, freeze terminal entry despite edits, resume, and activity ignores edits', async () => {
    const { store, board, advance, now } = await setup(); const a = await added(store, board); expect(a.work_started_at).toBeNull(); advance(1000)
    let current = (await boardOps.assign(owner, store, { card: a.id, actor: participant.actor.id })).card!; const started = current.work_started_at; expect(started).toBe(new Date(now()).toISOString()); advance(1000)
    current = (await boardOps.move(owner, store, { card: a.id, column: 'Done' })).card!; const entry = current.entered_column_at; advance(1000)
    current = (await boardOps.edit(owner, store, { card: a.id, title: 'Edited' })).card!; expect(current.last_activity_at).toBe(entry); expect(current.updated_at).toBe(new Date(now()).toISOString()); expect(deriveCardTiming(store.record(store.resolveBoard(board)), current, [], now()).elapsedMs).toBe(1000)
    current = (await boardOps.move(owner, store, { card: a.id, column: 'To-do' })).card!; expect(current.work_started_at).toBe(started); expect(deriveCardTiming(store.record(store.resolveBoard(board)), current, [], now()).elapsedMs).toBe(2000)
    const directly = (await boardOps.add(owner, store, { board, title: 'Direct', column: 'In-flight' })).card!; expect(directly.work_started_at).toBe(directly.created_at)
    await expect(boardOps.settings(owner, store, { board, stalledAfter: 0 })).rejects.toMatchObject({ code: 'bad-args' }); await expect(boardOps.settings(owner, store, { board, longRunningAfter: 1.5 })).rejects.toMatchObject({ code: 'bad-args' })
  })
  it('T-U-5.1.16 validates blocked_on, records Interrupt links/comments and refreshes activity on raising/resolving', async () => {
    const { store, board, advance, now } = await setup(); const a = await added(store, board)
    for (const blockedOn of ['human', 'external', 'agent:pi:worker', 'cate-agent:ws:chat', 'human:full', null]) expect((await boardOps.setBlocked(owner, store, { card: a.id, blockedOn })).card!.blocked_on).toBe(blockedOn)
    for (const blockedOn of ['agent:x', 'cate-agent:ws', 'cate-agent::chat', 'cate-agent:ws:', 'human:', 'random', '']) await expect(boardOps.setBlocked(owner, store, { card: a.id, blockedOn })).rejects.toMatchObject({ code: 'bad-args' })
    advance(1000); const raised = (await recordInterruptRaised(owner, store, { cardId: a.id, interruptId: 'int_1', text: 'Choose scope' })).card!; expect(raised.linked_interrupts).toStrictEqual(['int_1']); expect(raised.comments[0]).toMatchObject({ author: owner.actor.id, text: 'Asked the human: Choose scope' }); expect(raised.last_activity_at).toBe(new Date(now()).toISOString())
    advance(1000); const resolved = (await recordInterruptResolved(human, store, { cardId: a.id, interruptId: 'int_1', resolution: 'answered' })).card!; expect(resolved.linked_interrupts).toStrictEqual(['int_1']); expect(resolved.last_activity_at).toBe(new Date(now()).toISOString())
  })
})

describe('permission table', () => {
  const verbs = ['add', 'edit', 'move', 'reorder', 'comment', 'link', 'unlink', 'setBlocked', 'archive', 'restore', 'assign', 'delete', 'next', 'invite', 'remove', 'rename', 'columnAdd', 'columnRename', 'columnRemove', 'columnReorder', 'settings', 'relocate', 'archiveBoard', 'deleteBoard'] as const
  for (const role of ['human', 'owner', 'participant', 'reader', 'no-access'] as const) {
    for (const verb of verbs) it(`T-U-033 / T-U-5.1.26 ${role}: ${verb} follows the permission table before disk mutation`, async () => {
      const { store, board } = await setup({ resolveActor: reference => [human, owner, participant, reader].find(caller => caller.actor.id === reference)?.actor }); const a = await added(store, board, 'A', participant.actor.id); const b = await added(store, board, 'B')
      if (verb === 'restore' || verb === 'delete') await boardOps.archive(owner, store, { card: a.id })
      if (verb === 'deleteBoard') await boardOps.archiveBoard(owner, store, { board })
      if (role === 'no-access') {
        // Use private visibility so the test reaches the access-required denial.
        const low = store.resolveBoard(board); await low.writeBoard((config) => ({ ...config, visibility: 'private' }), null)
      }
      const caller = { human, owner, participant, reader, 'no-access': reader }[role]
      const args: Record<typeof verbs[number], unknown> = {
        add: { board, title: 'New' }, edit: { card: a.id, title: 'New' }, move: { card: a.id, column: 'Done' }, reorder: { card: a.id, position: 'bottom' }, comment: { card: a.id, text: 'Hello' }, link: { card: a.id, blocks: b.id }, unlink: { card: a.id, blocks: b.id }, setBlocked: { card: a.id, blockedOn: 'human' }, archive: { card: a.id }, restore: { card: a.id }, assign: { card: a.id, actor: null }, delete: { card: a.id }, next: { board }, invite: { board, actor: reader.actor.id }, remove: { board, actor: participant.actor.id }, rename: { board, name: 'Renamed' }, columnAdd: { board, name: 'Review' }, columnRename: { board, column: 'Done', name: 'Finished' }, columnRemove: { board, column: 'Done' }, columnReorder: { board, columns: ['done', 'in-flight', 'to-do'] }, settings: { board, stalledAfter: 9 }, relocate: { board, path: 'relocated' }, archiveBoard: { board }, deleteBoard: { board },
      }
      let code: string | undefined
      if (role === 'no-access') code = 'not-participant'
      else if (role !== 'human' && ['delete', 'deleteBoard'].includes(verb)) code = 'human-only'
      else if (role === 'reader') code = 'not-participant'
      else if (role === 'participant' && ['restore', 'assign', 'invite', 'remove', 'rename', 'columnAdd', 'columnRename', 'columnRemove', 'columnReorder', 'settings', 'relocate', 'archiveBoard'].includes(verb)) code = 'owner-only'
      const low = store.resolveBoard(board); const before = await readHistory(low)
      const result = await executeBoardOperation(caller, store, verb, args[verb] as never)
      if (code) { const message = role === 'no-access' ? `Board "Research" (${board}) is private; request access with board_join (CLI: cooperate board join) and provide a narrative. Access requires human approval.` : code === 'human-only' ? `Only the human can ${verb}` : code === 'owner-only' ? `Only the board owner or the human may ${verb}` : `Actor Reader is not a participant on board Research; ask the owner or run 'cooperate board join'`; expect(result).toMatchObject({ ok: false, code, message }); expect(await readHistory(low)).toStrictEqual(before) }
      else expect(result).not.toMatchObject({ ok: false })
    })
  }
  it('T-U-5.1.26 an unassigned or peer-owned card belongs to nobody else for restricted card verbs', async () => {
    const { store, board } = await setup({ resolveActor: reference => [human, owner, participant, reader].find(caller => caller.actor.id === reference)?.actor }); const a = await added(store, board)
    for (const assign of [null, owner.actor.id]) {
      await boardOps.assign(owner, store, { card: a.id, actor: assign })
      for (const [operation, args] of [['edit', { card: a.id, title: 'No' }], ['move', { card: a.id, column: 'Done' }], ['reorder', { card: a.id, position: 'top' }], ['archive', { card: a.id }], ['link', { card: a.id, blocks: 'crd_ffffff' }], ['unlink', { card: a.id, blocks: 'crd_ffffff' }], ['setBlocked', { card: a.id, blockedOn: null }]] as const) {
        expect(await executeBoardOperation(participant, store, operation, args)).toMatchObject({ ok: false, code: 'not-card-holder', message: `Card ${a.id} is assigned to ${assign ? 'Owner' : 'none'}; only the holder, the owner or the human may ${operation} it` })
      }
    }
  })
  it('T-U-5.1.56 reads private boards only as human, owner, creator or participant while exposing discovery identity', async () => {
    const { store, board } = await setup({ resolveActor: reference => [human, owner, participant, reader].find(caller => caller.actor.id === reference)?.actor }); await boardOps.settings(owner, store, { board, visibility: 'private' })
    for (const caller of [human, owner, participant]) expect((await boardOps.show(caller, store, { board })).board.id).toBe(board)
    expect((await boardOps.list(reader, store, {})).boards).toStrictEqual([{ id: board, name: 'Research', visibility: 'private', archived_at: null, access: 'request-required' }]); await expect(boardOps.show(reader, store, { board: 'Research' })).rejects.toMatchObject({ code: 'not-participant' })
    await store.resolveBoard(board).writeBoard((current) => ({ ...current, owner: 'agent:pi:newowner' }), null)
    expect((await boardOps.show(owner, store, { board })).board.id).toBe(board)
    await expect(boardOps.add(owner, store, { board, title: 'Creator is only a reader' })).rejects.toMatchObject({ code: 'not-participant' })
  })
})

describe('folders, registry and malformed arguments', () => {
  it('relocates all files, flips only default visibility, and persists explicit visibility over restart', async () => {
    const { store, root } = await setup(); const created = (await boardOps.create(owner, store, { name: 'Scratch' })).board!; const a = await added(store, created.id); await boardOps.archive(owner, store, { card: a.id })
    const oldFolder = store.resolveBoard(created.id).folder; const previousHistory = await readHistory(oldFolder)
    const moved = (await boardOps.relocate(owner, store, { board: created.id, path: 'promoted' })).board!; expect(moved).toMatchObject({ id: created.id, slug: 'scratch', class: 'project-tree', visibility: 'workspace', path: 'promoted' })
    await expect(fs.stat(oldFolder)).rejects.toMatchObject({ code: 'ENOENT' }); expect(await readHistory(store.resolveBoard(created.id))).toHaveLength(previousHistory.length + 1); expect((await boardOps.show(owner, store, { board: created.id, column: 'archived' })).columns[0].cards).toHaveLength(1)
    await boardOps.settings(owner, store, { board: created.id, visibility: 'workspace' }); await store.close()
    const restarted = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore() }); cleanups.push(() => restarted.close()); await restarted.load()
    const back = (await boardOps.relocate(owner, restarted, { board: created.id, path: `${TEST_PROJECT_DIR}/boards/back` })).board!; expect(back).toMatchObject({ class: 'scratch', visibility: 'workspace', visibility_explicit: true })
    expect(restarted.registry.get()[created.id]).toMatchObject({ path: `${TEST_PROJECT_DIR}/boards/back`, class: 'scratch' })
  })
  it('accepts missing/empty folders, opens existing boards, rejects nonempty and keeps chosen folder name', async () => {
    const { store, root, board } = await setup(); await fs.mkdir(path.join(root, 'chosen'))
    const created = (await boardOps.create(human, store, { name: 'Different Name', at: 'chosen' })).board!; expect(created.path).toBe('chosen')
    const existing = (await boardOps.create(human, store, { name: 'Ignored', at: 'chosen' })).board!; expect(existing.id).toBe(created.id)
    await fs.mkdir(path.join(root, 'nonempty')); await fs.writeFile(path.join(root, 'nonempty', 'data'), 'keep')
    await expect(boardOps.create(human, store, { name: 'No', at: 'nonempty' })).rejects.toMatchObject({ code: 'folder-not-empty' }); await expect(boardOps.relocate(owner, store, { board, path: 'chosen' })).rejects.toMatchObject({ code: 'folder-not-empty' })
    await boardOps.rename(human, store, { board: created.id, name: 'Changed' }); expect((await fs.stat(path.join(root, 'chosen'))).isDirectory()).toBe(true)
    await expect(boardOps.columnRemove(owner, store, { board, column: 'missing' })).rejects.toMatchObject({ code: 'no-such-column' })
    await added(store, board); await expect(boardOps.columnRemove(owner, store, { board, column: 'To-do' })).rejects.toThrow('contains 1 cards')
  })
  it('resolves names case-insensitively, names both on readable ambiguity and hides private name collisions', async () => {
    const { store, board } = await setup(); const other = (await boardOps.create(owner, store, { name: 'Research', at: 'another', visibility: 'workspace' })).board!
    await expect(boardOps.show(human, store, { board: 'RESEARCH' })).rejects.toMatchObject({ code: 'ambiguous-board', message: expect.stringContaining(other.id) } /* REQ-004: explicit ambiguity. */)
    await boardOps.settings(owner, store, { board: other.id, visibility: 'private' }); expect((await boardOps.show(reader, store, { board: 'Research' })).board.id).toBe(board)
  })
  it('rejects traversal/symlink escape and malformed direct host inputs without file writes', async () => {
    const { store, root, board } = await setup(); const outside = makeTestTemp('outside-'); cleanups.push(() => fs.rm(outside, { recursive: true, force: true })); await fs.symlink(outside, path.join(root, 'escape'))
    for (const at of ['../outside', 'escape/nested']) await expect(boardOps.create(owner, store, { name: 'No', at })).rejects.toMatchObject({ code: 'bad-args' })
    expect(await fs.readdir(outside)).toStrictEqual([])
    for (const [verb, args] of [['create', { name: 4 }], ['create', { name: 'No', columns: [] }], ['add', { board, title: 'No', tags: 'bad' }], ['add', { board, title: 'No', priority: 'urgent' }], ['settings', { board, visibility: 'public' }], ['settings', { board, stalledAfter: -1 }], ['create', { name: 'No', hack: true }], ['toString', {}], ['create', null]] as const) expect(await executeBoardOperation(owner, store, verb as BoardOperation, args as never)).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await executeBoardOperation({} as BoardCaller, store, 'list', {})).toMatchObject({ ok: false, code: 'no-actor' })
  })
  it('resolves actor names only after permission checks', async () => {
    const resolveActor = vi.fn((reference: string) => [owner.actor, participant.actor, reader.actor].find((actor) => actor.id === reference || actor.displayName.toLowerCase() === reference.toLowerCase()))
    const { store, board } = await setup({ resolveActor }); const a = await added(store, board)
    expect((await boardOps.assign(owner, store, { card: a.id, actor: 'Reader' })).card!.assignee).toBe(reader.actor.id)
    await boardOps.settings(owner, store, { board, visibility: 'private' }); resolveActor.mockClear()
    const stranger = { ...reader, actor: { ...reader.actor, id: 'agent:pi:stranger' } }; await expect(boardOps.assign(stranger, store, { card: a.id, actor: 'Missing' })).rejects.toMatchObject({ code: 'not-participant' }); expect(resolveActor).not.toHaveBeenCalled()
  })
})


describe('queued board operation races', () => {
  async function holdOrder(store: WorkspaceBoardStore, board: string) {
    let release!: () => void
    const waiting = store.operationMutex.run(`order:${board}`, () => new Promise<void>(resolve => { release = resolve }))
    await new Promise(resolve => setImmediate(resolve))
    return async () => { release(); await waiting }
  }
  it('reorders against the current column after an earlier queued move', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B')
    await boardOps.move(owner, store, { card: b.id, column: 'In-flight' })
    const release = await holdOrder(store, board)
    const moved = boardOps.move(owner, store, { card: a.id, column: 'In-flight' })
    const reordered = boardOps.reorder(owner, store, { card: a.id, position: 'bottom' })
    await release(); await moved
    expect((await reordered).card!.order > (await boardOps.readCard(owner, store, { card: b.id })).card.order).toBe(true)
  })
  it('rejects a queued move after the holder loses participation', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A', participant.actor.id)
    const release = await holdOrder(store, board)
    const moved = boardOps.move(participant, store, { card: a.id, column: 'Done' })
    const rejected = expect(moved).rejects.toMatchObject({ code: 'not-participant' })
    await boardOps.remove(owner, store, { board, actor: participant.actor.id }); await release(); await rejected
    expect((await boardOps.readCard(owner, store, { card: a.id })).card.status).toBe(a.status)
  })
  it('rejects a queued move after its board is archived', async () => {
    const { store, board } = await setup(); const a = await added(store, board)
    const release = await holdOrder(store, board); const moved = boardOps.move(owner, store, { card: a.id, column: 'Done' })
    const rejected = expect(moved).rejects.toThrow('archived')
    await boardOps.archiveBoard(owner, store, { board }); await release(); await rejected
  })
  it('restores concurrent cards to distinct bottom positions', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B')
    await boardOps.archive(owner, store, { card: a.id }); await boardOps.archive(owner, store, { card: b.id })
    const results = await Promise.all([boardOps.restore(owner, store, { card: a.id }), boardOps.restore(owner, store, { card: b.id })])
    expect(results[0].card!.order < results[1].card!.order).toBe(true)
  })
  it('serializes column removal with a queued move into that column', async () => {
    const { store, board } = await setup(); const a = await added(store, board)
    const release = await holdOrder(store, board)
    const moved = boardOps.move(owner, store, { card: a.id, column: 'Done' })
    const removed = boardOps.columnRemove(owner, store, { board, column: 'Done' })
    const rejected = expect(removed).rejects.toThrow('contains 1 cards')
    await release(); await moved; await rejected
    expect(store.resolveBoard(board).read().board.columns.some(column => column.id === 'done')).toBe(true)
  })
  it('rechecks the fresh holder when a disk write is delayed', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A', participant.actor.id)
    const low = store.resolveBoard(board); const write = low.write
    let release!: () => void; let entered!: () => void
    const ready = new Promise<void>(resolve => { entered = resolve }); const waiting = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(low, 'write').mockImplementationOnce(async (...args) => { entered(); await waiting; return write(...args) })
    const edited = boardOps.edit(participant, store, { card: a.id, title: 'Unauthorized' })
    const rejected = expect(edited).rejects.toMatchObject({ code: 'not-card-holder' })
    await ready; await boardOps.assign(owner, store, { card: a.id, actor: owner.actor.id }); release(); await rejected
    expect((await low.readCard(a.id)).title).toBe('A')
  })
  it('next retries if its candidate moved while its write was waiting', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B')
    const low = store.resolveBoard(board); const write = low.write
    let release!: () => void; let entered!: () => void
    const ready = new Promise<void>(resolve => { entered = resolve }); const waiting = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(low, 'write').mockImplementationOnce(async (...args) => { entered(); await waiting; return write(...args) })
    const next = boardOps.next(participant, store, { board })
    await ready; await boardOps.move(owner, store, { card: a.id, column: 'Done' }); release()
    expect((await next).card!.id).toBe(b.id); expect((await low.readCard(a.id)).assignee).toBeNull()
  })
  it('records internal interrupt resolution on an archived board', async () => {
    const { store, board } = await setup(); const a = await added(store, board)
    await boardOps.archiveBoard(owner, store, { board })
    await recordInterruptResolved(human, store, { cardId: a.id, interruptId: 'int_restart', resolution: 'cancelled' })
    expect(await readHistory(store.resolveBoard(board))).toContainEqual(expect.objectContaining({ action: 'interrupt-resolved', interrupt: 'int_restart' }))
  })
})

it('T-U-5.1.26/27 structured rejection messages follow the section 5.5 templates', async () => {
  const { store, board, root } = await setup({ resolveActor: reference => [human, owner, participant, reader].find(caller => caller.actor.id === reference)?.actor })
  const a = await added(store, board)
  const check = async (operation: BoardOperation, args: Record<string, unknown>, code: string, message: string) => {
    expect(await executeBoardOperation(owner, store, operation, args as never)).toMatchObject({ ok: false, code, message })
  }
  await check('readCard', { card: 'crd_ffffff' }, 'no-such-card', 'Card not found')
  await check('move', { card: a.id, column: 'Missing' }, 'no-such-column', 'Column Missing does not exist on board Research')
  await check('invite', { board, actor: participant.actor.id }, 'already-participant', 'Actor Participant is already a participant')
  await check('join', { board, narrative: 'Help' }, 'already-participant', 'Actor Owner is already a participant')
  await check('create', { name: 'Missing', template: 'missing' }, 'template-unknown', 'No template named missing; available: todo')
  const folder = path.join(root, 'occupied'); await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'note.txt'), 'Keep')
  const message = `${folder} is not empty and is not a board; choose an empty folder or a new subfolder`
  await check('create', { name: 'Occupied', at: 'occupied' }, 'folder-not-empty', message)
  await check('relocate', { board, path: 'occupied' }, 'folder-not-empty', message)
  await expect(store.resolveBoard(board).readCard('crd_ffffff')).rejects.toMatchObject({ code: 'no-such-card', message: 'Card not found' })
})

it('T-U-5B.1.21 rejects ambiguous column names before writing', async () => {
  const { store, board } = await setup(); const low = store.resolveBoard(board)
  await boardOps.columnRename(owner, store, { board, column: 'done', name: 'In-flight' })
  const before = await readHistory(low)
  await expect(boardOps.add(owner, store, { board, title: 'No write', column: 'IN-FLIGHT' })).rejects.toMatchObject({ code: 'ambiguous-column', message: expect.stringContaining('done') })
  expect(await readHistory(low)).toStrictEqual(before); expect(low.read().cards).toStrictEqual([])
})
it('T-U-5B.1.81 rejects removed fields on add and edit without writes', async () => {
  const { store, board } = await setup(); const card = await added(store, board); const low = store.resolveBoard(board); const before = await readHistory(low)
  for (const field of ['priority', 'tags']) {
    await expect(boardOps.add(owner, store, { board, title: 'No write', [field]: field === 'tags' ? [] : 'high' })).rejects.toMatchObject({ code: 'bad-args' })
    await expect(boardOps.edit(owner, store, { card: card.id, [field]: field === 'tags' ? [] : 'high' })).rejects.toMatchObject({ code: 'bad-args' })
  }
  expect(await readHistory(low)).toStrictEqual(before)
})
it('T-U-5B.1.85 todo has a middle column', () => { expect(namedColumns(templates.todo.columns).map(column => column.name)).toStrictEqual(['To-do', 'In-flight', 'Done']) })
it('T-U-5B.1.87 show contains summaries and counts without body or comment text', async () => {
  const { store, board } = await setup(); const card = await added(store, board)
  await boardOps.edit(owner, store, { card: card.id, description: 'private body details' }); await boardOps.comment(owner, store, { card: card.id, text: 'long research comment' })
  const low = store.resolveBoard(board); const spy = vi.spyOn(low, 'readCard'); const shown = await boardOps.show(owner, store, { board })
  expect(shown.columns[0].cards[0]).toMatchObject({ id: card.id, title: 'A', comment_count: 1 })
  expect(shown.columns[0].cards[0]).not.toHaveProperty('comments'); expect(shown.columns[0].cards[0]).not.toHaveProperty('description'); expect(spy).not.toHaveBeenCalled()
})
it('T-U-5B.1.19 card-title ambiguity leaves all files and history untouched', async () => {
  const { store, board } = await setup(); await added(store, board, 'Twin'); await added(store, board, 'Twin'); const low = store.resolveBoard(board); const before = await readHistory(low)
  await expect(boardOps.comment(owner, store, { card: 'twin', text: 'No write' })).rejects.toMatchObject({ code: 'ambiguous-card', message: expect.stringContaining('.card.md') })
  expect(await readHistory(low)).toStrictEqual(before)
})
it('T-U-5B.1.20 resolves a live card title without an archived twin', async () => {
  const { store, board } = await setup(); const archived = await added(store, board, 'Twin'); const live = await added(store, board, 'Twin')
  await boardOps.archive(owner, store, { card: archived.id }); expect((await boardOps.readCard(owner, store, { card: 'TWIN' })).card.id).toBe(live.id)
})

 it('private discovery permits join by name but protects contents; approval is human-only and idempotent', async () => {
    const requestJoin = vi.fn(async () => ({ interruptId: 'int_private' }))
    const { store, board } = await setup({ requestJoin })
    await boardOps.settings(owner, store, { board, visibility: 'private' })
    expect(await boardOps.join(reader, store, { board: 'Research', narrative: 'Help research' })).toStrictEqual({ interruptId: 'int_private' })
    await expect(boardOps.show(reader, store, { board })).rejects.toMatchObject({ code: 'not-participant' })
    await expect(acceptJoin(owner, store, { board, actor: reader.actor.id, interruptId: 'int_private' })).rejects.toMatchObject({ code: 'human-only' })
    await acceptJoin(human, store, { board, actor: reader.actor.id, interruptId: 'int_private' })
    await acceptJoin(human, store, { board, actor: reader.actor.id, interruptId: 'int_private' })
    expect(store.resolveBoard(board).read().board.participants.filter(id => id === reader.actor.id)).toHaveLength(1)
    expect((await boardOps.show(reader, store, { board })).board.visibility).toBe('private')
    expect((await boardOps.list(reader, store, {})).boards[0]).toMatchObject({ access: 'participant', owner: owner.actor.id })
    await boardOps.archiveBoard(human, store, { board })
    await expect(acceptJoin(human, store, { board, actor: 'agent:pi:late', interruptId: 'int_late' })).rejects.toMatchObject({ code: 'bad-args' })
 })

it('join name resolution includes private collisions while explicit IDs remain usable', async () => {
  const { store, board } = await setup({ requestJoin: async () => ({ interruptId: 'join_exact' }) })
  await boardOps.create(human, store, { name: 'Research', at: 'other-research', visibility: 'private' })
  await expect(boardOps.join(reader, store, { board: 'Research', narrative: 'Help' })).rejects.toMatchObject({ code: 'ambiguous-board' })
  expect(await boardOps.join(reader, store, { board, narrative: 'Help' })).toMatchObject({ interruptId: 'join_exact' })
})

it('private board reads and writes return actionable identity without exposing content or changing state', async () => {
  const requestJoin = vi.fn()
  const { store, board } = await setup({ requestJoin })
  const card = await added(store, board, 'Confidential card')
  await boardOps.settings(owner, store, { board, visibility: 'private', description: 'Confidential description' })
  const low = store.resolveBoard(board)
  const before = JSON.stringify(low.read()); const history = await readHistory(low)
  const cardBytes = await fs.readFile(path.join(low.folder, card.filename), 'utf8')
  const configBytes = await fs.readFile(path.join(low.folder, 'board.yaml'), 'utf8')
  const failure = { ok: false, code: 'not-participant', message: `Board "Research" (${board}) is private; request access with board_join (CLI: cooperate board join) and provide a narrative. Access requires human approval.` }
  for (const reference of [board, 'rEsEaRcH']) {
    for (const verb of ['show', 'history', 'changes'] as const) expect(await executeBoardOperation(reader, store, verb, { board: reference })).toStrictEqual(failure)
    expect(await executeBoardOperation(reader, store, 'add', { board: reference, title: 'Denied' })).toStrictEqual(failure)
  }
  expect(await executeBoardOperation(reader, store, 'readCard', { card: 'Confidential card' })).toMatchObject({ code: 'no-such-card' })
  expect(await executeBoardOperation(reader, store, 'readCard', { card: card.id })).toStrictEqual(failure)
  expect(JSON.stringify(low.read())).toBe(before); expect(await readHistory(low)).toStrictEqual(history)
  expect(await fs.readFile(path.join(low.folder, card.filename), 'utf8')).toBe(cardBytes)
  expect(await fs.readFile(path.join(low.folder, 'board.yaml'), 'utf8')).toBe(configBytes)
  expect(requestJoin).not.toHaveBeenCalled()
})

it('board discovery preserves readable matches, missing IDs and archived names, and safely disambiguates private names', async () => {
  const { store, board } = await setup()
  const twin = (await boardOps.create(owner, store, { name: 'Research', at: 'secret-folder', visibility: 'private' })).board!
  expect((await boardOps.show(reader, store, { board: 'Research' })).board.id).toBe(board)
  await boardOps.settings(owner, store, { board, visibility: 'private' })
  const ambiguous = await executeBoardOperation(reader, store, 'show', { board: 'Research' })
  expect(ambiguous).toStrictEqual({ ok: false, code: 'ambiguous-board', message: `Ambiguous board Research: ${board} (Research), ${twin.id} (Research)` })
  await expect(boardOps.join(reader, store, { board: 'Research', narrative: 'Help' })).rejects.toMatchObject({ message: (ambiguous as { message: string }).message })
  await boardOps.archiveBoard(owner, store, { board: twin.id })
  expect(await executeBoardOperation(reader, store, 'show', { board: 'Research' })).toMatchObject({ code: 'not-participant', message: expect.stringContaining(board) })
  await boardOps.archiveBoard(owner, store, { board })
  expect(await executeBoardOperation(reader, store, 'show', { board: 'Research' })).toMatchObject({ code: 'no-such-board' })
  expect(await executeBoardOperation(reader, store, 'show', { board })).toMatchObject({ code: 'not-participant' })
  await boardOps.create(owner, store, { name: 'brd_ffffff', at: 'id-shaped-name', visibility: 'private' })
  expect(await executeBoardOperation(reader, store, 'show', { board: 'brd_ffffff' })).toMatchObject({ code: 'no-such-board' })
})

it('removes the addressed board comment, journals it, rejects shifted positions and shifts unread marks', async () => {
  const { store, board, advance } = await setup()
  const card = await added(store, board)
  const { markRead, readMarks, firstUnreadIndex } = await import('../nodes/readMark')
  await boardOps.comment(owner, store, { card: card.id, text: 'First' }); advance(1)
  const second = await boardOps.comment(participant, store, { card: card.id, text: 'Second' })
  const [a, b] = second.card!.comments
  const found = store.resolveBoard(board)
  await markRead(found.folder, human.actor.id, card.id, 0)
  const result = await boardOps.uncomment(human, store, { card: card.id, index: 0, timestamp: a.timestamp })
  expect(result.card!.comments).toStrictEqual([{ author: participant.actor.id, text: 'Second', timestamp: b.timestamp }])
  expect((await readHistory(found)).at(-1)).toMatchObject({ action: 'comment-removed', card: card.id, index: 0 })
  expect(firstUnreadIndex(await readMarks(found.folder, human.actor.id), card.id, 1)).toBe(0)
  await expect(boardOps.uncomment(human, store, { card: card.id, index: 0, timestamp: a.timestamp })).rejects.toMatchObject({ code: 'stale-comment' })
  await expect(boardOps.uncomment(human, store, { card: card.id, index: 0 })).rejects.toMatchObject({ code: 'stale-comment' })
  expect((await boardOps.readCard(human, store, { card: card.id })).card.comments).toStrictEqual([b])
  await markRead(found.folder, human.actor.id, card.id, 0)
  await boardOps.uncomment(human, store, { card: card.id, index: 0, timestamp: b.timestamp })
  advance(1); await boardOps.comment(owner, store, { card: card.id, text: 'New unread' })
  expect(firstUnreadIndex(await readMarks(found.folder, human.actor.id), card.id, 1)).toBe(0)
})

it('board can distinguish comments sharing a timestamp by expected author and text', async () => {
  const { store, board } = await setup()
  const card = await added(store, board)
  const first = (await boardOps.comment(owner, store, { card: card.id, text: 'First' })).card!.comments[0]
  const second = (await boardOps.comment(participant, store, { card: card.id, text: 'Second' })).card!.comments[1]
  expect(first.timestamp).toBe(second.timestamp)
  await expect(boardOps.uncomment(human, store, { card: card.id, index: 0, timestamp: first.timestamp })).rejects.toMatchObject({ code: 'stale-comment' })
  await boardOps.uncomment(human, store, { card: card.id, index: 0, timestamp: first.timestamp, author: first.author, text: first.text })
  expect((await boardOps.readCard(human, store, { card: card.id })).card.comments).toStrictEqual([second])
  await expect(boardOps.uncomment(human, store, { card: card.id, index: 0, timestamp: first.timestamp, author: first.author, text: first.text })).rejects.toMatchObject({ code: 'stale-comment' })
})

describe('Phase 15a column order', () => {
  it('T-U-029 / T-U-031 / T-U-035: owner and human reorder atomically with one event that timing consumers tolerate', async () => {
    const { store, board } = await setup()
    const card = await added(store, board)
    const original = store.resolveBoard(board).read().board.columns.map(column => column.id)
    const columns = [...original].reverse()
    const result = await executeBoardOperation(human, store, 'columnReorder', { board, columns })
    expect(result).toMatchObject({ ok: true })
    expect(store.resolveBoard(board).read().board.columns.map(column => [column.id, column.order])).toStrictEqual(columns.map((id, order) => [id, order]))
    const events = (await readHistory(store.resolveBoard(board))).filter(event => event.action === 'column-reordered')
    expect(events).toHaveLength(1); expect(events[0]).toMatchObject({ from: original, to: columns })
    const history = await readHistory(store.resolveBoard(board))
    const config = store.resolveBoard(board).read().board
    const at = Date.parse(card.created_at) + 60_000
    expect(deriveCardTiming(config, card, history, at)).toStrictEqual(deriveCardTiming(config, card, history.filter(event => event.action !== 'column-reordered'), at))
    expect(await executeBoardOperation(participant, store, 'columnReorder', { board, columns: original })).toMatchObject({ ok: false, code: 'owner-only' })
    expect(store.resolveBoard(board).read().board.columns.map(column => column.id)).toStrictEqual(columns)
    expect(await executeBoardOperation(owner, store, 'columnReorder', { board, columns: original })).toMatchObject({ ok: true })
  })
  it('T-U-030: missing, extra, duplicate and malformed orders leave board unchanged', async () => {
    const { store, board } = await setup()
    const before = store.resolveBoard(board).read().board
    const ids = before.columns.map(column => column.id)
    for (const columns of [ids.slice(1), [...ids, 'extra'], [ids[0], ids[0], ids[2]], 'not-an-array', [null]]) {
      expect(await executeBoardOperation(human, store, 'columnReorder', { board, columns } as never)).toMatchObject({ ok: false, code: 'bad-args' })
      expect(store.resolveBoard(board).read().board).toStrictEqual(before)
    }
  })
  it('T-U-032: concurrent reorders serialize and each event sees the previous order', async () => {
    const { store, board } = await setup()
    const original = store.resolveBoard(board).read().board.columns.map(column => column.id)
    const reverse = [...original].reverse()
    await Promise.all([executeBoardOperation(human, store, 'columnReorder', { board, columns: reverse }), executeBoardOperation(human, store, 'columnReorder', { board, columns: original })])
    const events = (await readHistory(store.resolveBoard(board))).filter(event => event.action === 'column-reordered')
    expect(events.map(event => ({ from: event.from, to: event.to }))).toStrictEqual([{ from: original, to: reverse }, { from: reverse, to: original }])
  })
})

it('T-U-032: adding a column makes an earlier permutation stale and leaves the new set intact', async () => {
  const { store, board } = await setup()
  const original = store.resolveBoard(board).read().board.columns.map(column => column.id)
  await boardOps.columnAdd(owner, store, { board, name: 'Review' })
  const before = store.resolveBoard(board).read().board
  const history = await readHistory(store.resolveBoard(board))
  expect(await executeBoardOperation(owner, store, 'columnReorder', { board, columns: original })).toMatchObject({ ok: false, code: 'bad-args' })
  expect(store.resolveBoard(board).read().board).toStrictEqual(before)
  expect(await readHistory(store.resolveBoard(board))).toStrictEqual(history)
})

describe('positional board groups', () => {
  it('inserts in request order after removing selected cards and keeps single responses', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B'); const c = await added(store, board, 'C'); const d = await added(store, board, 'D')
    const result = await boardOps.move(owner, store, { cards: [c.id, a.id], position: 2 })
    expect(result.cards!.map(card => card.id)).toStrictEqual([c.id, a.id])
    expect(store.snapshot(board).columns[0].cards.map(card => card.id)).toStrictEqual([b.id, c.id, a.id, d.id])
    const single = await boardOps.move(owner, store, { card: a.id, position: 'top' }); expect(single.card!.id).toBe(a.id)
    expect((await readHistory(store.resolveBoard(board))).slice(-3).map(row => row.action)).toStrictEqual(['card-reordered', 'card-reordered', 'card-reordered'])
  })
  it('gathers mixed columns into an empty destination and appends by default', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B')
    await boardOps.move(owner, store, { card: b.id, column: 'In-flight' })
    await expect(boardOps.move(owner, store, { cards: [b.id, a.id], position: 'top' })).rejects.toMatchObject({ code: 'bad-args' })
    await boardOps.move(owner, store, { cards: [b.id, a.id], column: 'Done' })
    expect(store.snapshot(board).columns[2].cards.map(card => card.id)).toStrictEqual([b.id, a.id])
  })
  it('a denied card or cross-board selection does not move earlier cards', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A', participant.actor.id); const b = await added(store, board, 'B')
    const found = store.resolveBoard(board); const before = found.read(); const history = await readHistory(found)
    await expect(boardOps.move(participant, store, { cards: [a.id, b.id], column: 'Done' })).rejects.toMatchObject({ code: 'not-card-holder' })
    const other = (await boardOps.create(owner, store, { name: 'Other' })).board!.id; const c = await added(store, other, 'C')
    await expect(boardOps.move(owner, store, { cards: [a.id, c.id], column: 'Done' })).rejects.toMatchObject({ code: 'bad-args' })
    expect(found.read()).toStrictEqual(before); expect(await readHistory(found)).toStrictEqual(history)
  })
  it('same-column moves preserve workflow entry and escalation state', async () => {
    const { store, board, advance } = await setup(); const a = await added(store, board)
    const found = store.resolveBoard(board)
    await found.write(a.id, card => ({ ...card, blocked_on: 'human' }), { actor: owner.actor.id, action: 'escalation-raised', card: a.id })
    advance(1000)
    const result = await boardOps.move(owner, store, { card: a.id, column: a.status, position: 'top' })
    expect(result.card).toMatchObject({ blocked_on: 'human', entered_column_at: a.entered_column_at, work_started_at: a.work_started_at })
    expect((await readHistory(found)).at(-1)!.action).toBe('card-reordered')
    const moved = await boardOps.move(owner, store, { card: a.id, column: 'Done' })
    expect(moved.card!.blocked_on).toBeNull()
    expect((await readHistory(found)).slice(-3).map(row => row.action)).toStrictEqual(['card-moved', 'escalation-resolved', 'blocked-cleared'])
  })
  it('invalid selectors and positions reject the whole group', async () => {
    const { store, board } = await setup(); const a = await added(store, board); const found = store.resolveBoard(board); const before = found.read()
    for (const args of [{ cards: [], column: 'Done' }, { cards: [a.id, a.id], position: 'top' }, { card: a.id, cards: [a.id], column: 'Done' }, { card: a.id }, { cards: [a.id], position: 2 }]) {
      expect(await executeBoardOperation(owner, store, 'move', args as never)).toMatchObject({ ok: false, code: 'bad-args' })
    }
    expect(found.read()).toStrictEqual(before)
  })
  it('history failure rolls back all card files, history, and published state', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B'); const found = store.resolveBoard(board)
    const before = found.read(); const history = await readHistory(found)
    const files = async () => Object.fromEntries(await Promise.all((await fs.readdir(found.folder)).filter(name => name.endsWith('.card.md')).map(async name => [name, await fs.readFile(path.join(found.folder, name), 'utf8') ])))
    const bytes = await files(); const append = fs.appendFile; let count = 0
    vi.spyOn(fs, 'appendFile').mockImplementation(async (...args) => { if (++count === 2) throw new Error('injected history failure'); return append(...args) })
    await expect(boardOps.move(owner, store, { cards: [b.id, a.id], column: 'Done' })).rejects.toThrow('injected history failure')
    expect(found.read()).toStrictEqual(before); expect(await files()).toStrictEqual(bytes); expect(await readHistory(found)).toStrictEqual(history)
  })
})

describe('group move transaction boundaries', () => {
  it('file write failure restores card filenames and history without publishing a partial snapshot', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B'); const found = store.resolveBoard(board)
    const before = found.read(); const history = await readHistory(found); const files = await fs.readdir(found.folder)
    const { writeTextAtomic } = await import('../writeJsonAtomic'); const atomic = await import('../writeJsonAtomic'); let writes = 0
    const published: unknown[] = []; const unsubscribe = found.subscribe(() => published.push(found.read()))
    vi.spyOn(atomic, 'writeTextAtomic').mockImplementation(async (...args) => { if (++writes === 2) throw new Error('injected file failure'); return writeTextAtomic(...args) })
    await expect(boardOps.move(owner, store, { cards: [b.id, a.id], column: 'Done' })).rejects.toThrow('injected file failure')
    expect(found.read()).toStrictEqual(before); expect((await fs.readdir(found.folder)).sort()).toStrictEqual(files.sort()); expect(await readHistory(found)).toStrictEqual(history)
    expect(published).toStrictEqual([]); unsubscribe()
  })
  it('revalidates holders after waiting for the ordering lock', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A', participant.actor.id); const b = await added(store, board, 'B', participant.actor.id)
    let enter!: () => void; let release!: () => void
    const entered = new Promise<void>(resolve => { enter = resolve }); const waiting = new Promise<void>(resolve => { release = resolve })
    const held = store.operationMutex.run(`order:${board}`, async () => { enter(); await waiting })
    await entered
    const move = boardOps.move(participant, store, { cards: [a.id, b.id], column: 'Done' })
    await boardOps.assign(owner, store, { card: b.id, actor: owner.actor.id }); release(); await held
    await expect(move).rejects.toMatchObject({ code: 'not-card-holder' })
    expect(store.snapshot(board).columns[0].cards.map(card => card.id)).toStrictEqual([a.id, b.id])
  })
})

it.each(movePlacementCases)('board move placement matrix: $name', async ({ initial, outside = [], selected, position, expected }) => {
  const { store, board, advance } = await setup(); const found = store.resolveBoard(board)
  const ids: Record<string, string> = {}
  for (const title of initial) ids[title] = (await added(store, board, title)).id
  for (const title of outside) ids[title] = (await boardOps.add(owner, store, { board, title, column: 'In-flight' })).card!.id
  const before = await Promise.all(found.read().cards.map(card => found.readCard(card.id)))
  const beforeBytes = Object.fromEntries(await Promise.all(before.map(async card => [card.id, await fs.readFile(path.join(found.folder, card.filename), 'utf8')])))
  const history = await readHistory(found); advance(1000)
  const result = await boardOps.move(owner, store, { cards: selected.map(title => ids[title]), ...(outside.length || position === undefined ? { column: 'To-do' } : {}), ...(position === undefined ? {} : { position }) })
  expect(result.cards!.map(card => card.title)).toStrictEqual(selected)
  expect(store.snapshot(board).columns[0].cards.map(card => card.title)).toStrictEqual(expected)
  expect(store.snapshot(board).columns[1].cards.map(card => card.title)).toStrictEqual(outside.filter(title => !selected.includes(title)))
  for (const card of before.filter(card => !selected.some(title => ids[title] === card.id))) expect(await fs.readFile(path.join(found.folder, card.filename), 'utf8')).toBe(beforeBytes[card.id])
  for (const card of result.cards!.filter(card => !outside.includes(card.title))) {
    const original = before.find(value => value.id === card.id)!
    expect(card.entered_column_at).toBe(original.entered_column_at); expect(card.work_started_at).toBe(original.work_started_at)
  }
  const addedEvents = (await readHistory(found)).slice(history.length)
  expect(addedEvents.map(event => event.card)).toStrictEqual(selected.map(title => ids[title]))
  expect(addedEvents.map(event => event.action)).toStrictEqual(selected.map(title => outside.includes(title) ? 'card-moved' : 'card-reordered'))
  await found.reload()
  expect(store.snapshot(board).columns[0].cards.map(card => card.title)).toStrictEqual(expected)
})

it.each(invalidMovePositions)('board group rejects malformed position %j atomically', async position => {
  const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B'); const found = store.resolveBoard(board)
  const before = found.read(); const history = await readHistory(found)
  expect(await executeBoardOperation(owner, store, 'move', { cards: [b.id, a.id], column: 'Done', position } as never)).toMatchObject({ ok: false, code: 'bad-args' })
  expect(found.read()).toStrictEqual(before); expect(await readHistory(found)).toStrictEqual(history)
})

it.each([
  { position: 'top' as const, expected: ['Y', 'X', 'A', 'C', 'E'] },
  { position: 'bottom' as const, expected: ['A', 'C', 'E', 'Y', 'X'] },
  { position: 2, expected: ['A', 'Y', 'X', 'C', 'E'] },
])('board group insertion around archived siblings: $position', async ({ position, expected }) => {
  const { store, board } = await setup(); const ids: Record<string, string> = {}; const found = store.resolveBoard(board)
  for (const title of ['A', 'B', 'C', 'D', 'E']) ids[title] = (await added(store, board, title)).id
  for (const title of ['X', 'Y']) ids[title] = (await boardOps.add(owner, store, { board, title, column: 'In-flight' })).card!.id
  for (const title of ['B', 'D']) await boardOps.archive(owner, store, { card: ids[title] })
  const archived = await Promise.all(['B', 'D'].map(title => found.readCard(ids[title])))
  await boardOps.move(owner, store, { cards: [ids.Y, ids.X], column: 'To-do', position })
  expect(store.snapshot(board).columns[0].cards.map(card => card.title)).toStrictEqual(expected)
  expect(await Promise.all(['B', 'D'].map(title => found.readCard(ids[title])))).toStrictEqual(archived)
})

it('board selectors that are different references to the same card are rejected atomically', async () => {
  const { store, board } = await setup(); const a = await added(store, board, 'Unique title'); const found = store.resolveBoard(board)
  const before = found.read(); const history = await readHistory(found)
  await expect(boardOps.move(owner, store, { cards: [a.id, 'Unique title'], position: 'top' })).rejects.toMatchObject({ code: 'bad-args' })
  expect(found.read()).toStrictEqual(before); expect(await readHistory(found)).toStrictEqual(history)
})

it('board group ordering exhaustion after partial key allocation leaves files and history unchanged', async () => {
  const { store, board } = await setup(); const a = await added(store, board, 'L'); const b = await added(store, board, 'R'); const found = store.resolveBoard(board); const selected: string[] = []
  for (let index = 0; index < 8; index++) selected.push((await boardOps.add(owner, store, { board, title: `S${index}`, column: 'In-flight' })).card!.id)
  await found.write(a.id, card => ({ ...card, order: 'a#zzzz0' }), { actor: owner.actor.id, action: 'card-edited', card: a.id })
  await found.write(b.id, card => ({ ...card, order: 'a0' }), { actor: owner.actor.id, action: 'card-edited', card: b.id })
  const before = found.read(); const beforeSnapshot = store.snapshot(board); const history = await readHistory(found)
  const bytes = Object.fromEntries(await Promise.all(before.cards.map(async card => [card.filename, await fs.readFile(path.join(found.folder, card.filename), 'utf8')])))
  await expect(boardOps.move(owner, store, { cards: selected, column: 'To-do', position: 2 })).rejects.toThrow('Ordering interval exhausted')
  expect(found.read().board).toStrictEqual(before.board)
  expect(found.read().cards.sort((a, b) => a.id.localeCompare(b.id))).toStrictEqual(before.cards.sort((a, b) => a.id.localeCompare(b.id)))
  expect(store.snapshot(board)).toStrictEqual(beforeSnapshot); expect(await readHistory(found)).toStrictEqual(history)
  for (const [filename, text] of Object.entries(bytes)) expect(await fs.readFile(path.join(found.folder, filename), 'utf8')).toBe(text)
})

it('overlapping concurrent board groups serialize and publish only complete moves', async () => {
  const { store, board } = await setup(); const cards = []
  for (const title of ['A', 'B', 'C', 'D', 'E']) cards.push(await added(store, board, title))
  const [a, b, c] = cards; const found = store.resolveBoard(board); const history = await readHistory(found)
  const completed: string[][] = []; const unsubscribe = found.subscribe(() => completed.push(store.snapshot(board).columns[0].cards.map(card => card.title)))
  await Promise.all([boardOps.move(owner, store, { cards: [c.id, a.id], position: 'top' }), boardOps.move(owner, store, { cards: [a.id, b.id], position: 'bottom' })])
  expect(completed).toStrictEqual([['C', 'A', 'B', 'D', 'E'], ['C', 'D', 'E', 'A', 'B']])
  expect(store.snapshot(board).columns[0].cards.map(card => card.title)).toStrictEqual(['C', 'D', 'E', 'A', 'B'])
  expect((await readHistory(found)).slice(history.length).map(event => event.card)).toStrictEqual([c.id, a.id, a.id, b.id])
  unsubscribe()
})

it.each([null, '', 'A', [null], [''], ['   '], [123], [{}]].map(cards => ({ cards })))('board rejects malformed group selector $cards', async ({ cards }) => {
  const { store, board } = await setup(); await added(store, board); const found = store.resolveBoard(board); const before = found.read()
  expect(await executeBoardOperation(owner, store, 'move', { cards, column: 'Done' } as never)).toMatchObject({ ok: false, code: 'bad-args' })
  expect(found.read()).toStrictEqual(before)
})

describe('chat-facing result details', () => {
  it('move and reorder report per-card from/to columns', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'B')
    expect((await boardOps.move(owner, store, { card: a.id, column: 'In-flight' })).moves).toStrictEqual([{ card: a.id, from: 'to-do', to: 'in-flight' }])
    expect((await boardOps.move(owner, store, { cards: [a.id, b.id], column: 'Done' })).moves).toStrictEqual([{ card: a.id, from: 'in-flight', to: 'done' }, { card: b.id, from: 'to-do', to: 'done' }])
    expect((await boardOps.reorder(owner, store, { card: b.id, position: 1 })).moves).toStrictEqual([{ card: b.id, from: 'done', to: 'done' }])
  })
  it('edit reports previous values only for changed fields', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A')
    expect((await boardOps.edit(owner, store, { card: a.id, title: 'A', description: 'New' })).previous).toStrictEqual({ description: '' })
    expect((await boardOps.edit(owner, store, { card: a.id, title: 'B' })).previous).toStrictEqual({ title: 'A' })
    expect(await boardOps.edit(owner, store, { card: a.id, title: 'B' })).not.toHaveProperty('previous')
  })
  it('link and unlink name the other card', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A'); const b = await added(store, board, 'Blocker')
    expect((await boardOps.link(owner, store, { card: a.id, waitsFor: b.id })).other).toStrictEqual({ id: b.id, title: 'Blocker' })
    expect((await boardOps.unlink(owner, store, { card: a.id, waitsFor: b.id })).other).toStrictEqual({ id: b.id, title: 'Blocker' })
  })
  it('assign names the assignee through the actor resolver', async () => {
    const actors = { [participant.actor.id]: participant.actor }
    const { store, board } = await setup({ resolveActor: reference => actors[reference] }); const a = await added(store, board, 'A')
    expect((await boardOps.assign(owner, store, { card: a.id, actor: participant.actor.id })).assignee).toStrictEqual({ id: participant.actor.id, name: 'Participant' })
    expect((await boardOps.assign(owner, store, { card: a.id, actor: null })).assignee).toBeNull()
  })
  it('read, next, changes and history carry the board columns', async () => {
    const { store, board } = await setup(); const a = await added(store, board, 'A')
    const summary = { id: board, name: 'Research', columns: store.resolveBoard(board).read().board.columns }
    expect((await boardOps.readCard(owner, store, { card: a.id })).board).toStrictEqual(summary)
    expect((await boardOps.next(owner, store, { board })).board).toStrictEqual(summary)
    expect(await boardOps.next(owner, store, { board })).toStrictEqual({ card: null, board: summary })
    expect((await boardOps.changes(owner, store, { board })).board).toStrictEqual(summary)
    expect((await boardOps.history(owner, store, { board })).board).toStrictEqual(summary)
  })
})

it('edits an attached private card without participation and checks both cards before linking', async () => {
  const { store, board } = await setup()
  await boardOps.settings(owner, store, { board, visibility: 'private' })
  const card = await added(store, board, 'Selected')
  const other = await added(store, board, 'Other')
  const caller: BoardCaller = { ...reader, selectedBoard: (boardId, cardId) => boardId === board && cardId === card.id }

  expect((await boardOps.readCard(caller, store, { card: card.id })).card.title).toBe('Selected')
  expect((await boardOps.edit(caller, store, { card: card.id, title: 'Edited' })).card?.title).toBe('Edited')
  await expect(boardOps.show(caller, store, { board })).rejects.toMatchObject({ code: 'not-participant' })
  await expect(boardOps.edit(caller, store, { card: other.id, title: 'Refused' })).rejects.toMatchObject({ code: 'not-participant' })
  await expect(boardOps.link(caller, store, { card: card.id, blocks: other.id })).rejects.toMatchObject({ code: 'not-participant' })

  const found = store.resolveBoard(board)
  expect((await found.readCard(card.id)).blocks).toStrictEqual([])
  expect((await found.readCard(other.id)).waits_for).toStrictEqual([])
  expect(found.read().board.participants).not.toContain(reader.actor.id)
  expect((await readHistory(found, {})).at(-1)).toMatchObject({ actor: reader.actor.id, action: 'card-edited' })
})


it('T-I-24.1.10 journals a human edit of an agent-held card without card content', async () => {
  const { store, board } = await setup({
    resolveActor: id => [owner, participant, human].find(caller => caller.actor.id === id)?.actor
  })
  const write = vi.spyOn(capture, 'recordJournalEvent')
  const held = await added(store, board, 'Synthetic held work', participant.actor.id)
  const unassigned = await added(store, board)
  await boardOps.edit(participant, store, { card: held.id, title: 'Synthetic agent change' })
  await boardOps.edit(human, store, { card: unassigned.id, title: 'Synthetic free card' })
  await boardOps.edit(human, store, { card: held.id, title: 'Synthetic person change' })
  await boardOps.edit(human, store, { card: held.id, title: 'Synthetic person change' })
  expect(write.mock.calls).toStrictEqual([[{
    kind: 'user.edit', ws: 'ws', actor: participant.actor.id, data: { item: 'card' }
  }]])
})
