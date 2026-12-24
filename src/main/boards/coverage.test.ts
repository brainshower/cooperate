// Test Plans: panel-consistency §4.5.3, phase-5-multi-agent-research §4.1, map-panel §4.2.5
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { boardOps, executeBoardOperation, recordInterruptRaised, recordInterruptResolved, declineJoin } from './boardOps'
import { createWorkspaceBoardStore } from './boardRegistry'
import { parseBoard } from './boardStore'
import { createLockStore } from '../locks/lockStore'
import { appendHistory, readHistory } from './history'
import * as atomic from '../writeJsonAtomic'
import type { BoardHistoryAction, BoardOperation } from '../../shared/boards'
const human = { actor: { id: 'human:one', kind: 'human' as const, displayName: 'Human' }, sessionKey: 'human:process' }
const actor = { actor: { id: 'agent:pi:reader', kind: 'agent' as const, displayName: 'Reader' }, sessionKey: 'reader' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); while (cleanups.length) await cleanups.pop()!() })
async function fixture() {
  const root = makeTestTemp('board-coverage-'); let time = Date.parse('2026-09-14T00:00:00Z')
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, clock: () => time, locks: createLockStore(), requestJoin: async () => ({ interruptId: 'int_join' }) })
  cleanups.push(async () => { await store.close(); await fs.rm(root, { recursive: true, force: true }) }); await store.load()
  const board = (await boardOps.create(human, store, { name: 'Research', at: 'research' })).board!.id
  const card = (await boardOps.add(human, store, { board, title: 'A' })).card!.id
  const other = (await boardOps.add(human, store, { board, title: 'B' })).card!.id
  return { root, store, board, card, other, tick: () => new Date(time += 1000).toISOString() }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
const rows: Array<[BoardHistoryAction, (f: Fixture) => Promise<unknown>, (f: Fixture) => Record<string, unknown>]> = [
  ['board-created', async () => {}, () => ({})],
  ['board-renamed', f => boardOps.rename(human, f.store, { board: f.board, name: 'New' }), () => ({ from: 'Research', to: 'New' })],
  ['board-relocated', f => boardOps.relocate(human, f.store, { board: f.board, path: 'moved' }), () => ({ from: 'research', to: 'moved', visibility: 'workspace' })],
  ['board-settings-changed', f => boardOps.settings(human, f.store, { board: f.board, stalledAfter: 7 }), () => ({ fields: ['stalled_after_minutes'] })],
  ['column-added', f => boardOps.columnAdd(human, f.store, { board: f.board, name: 'Review' }), () => ({ column: 'review' })],
  ['column-renamed', f => boardOps.columnRename(human, f.store, { board: f.board, column: 'Done', name: 'Finished' }), () => ({ column: 'done', from: 'Done', to: 'Finished' })],
  ['column-reordered', f => boardOps.columnReorder(human, f.store, { board: f.board, columns: ['done', 'in-flight', 'to-do'] }), () => ({ from: ['to-do', 'in-flight', 'done'], to: ['done', 'in-flight', 'to-do'] })],
  ['column-removed', f => boardOps.columnRemove(human, f.store, { board: f.board, column: 'Done' }), () => ({ column: 'done' })],
  ['participant-added', f => boardOps.invite(human, f.store, { board: f.board, actor: actor.actor.id }), () => ({ actor: actor.actor.id, via: 'invite' })],
  ['participant-removed', async f => { await boardOps.invite(human, f.store, { board: f.board, actor: actor.actor.id }); await boardOps.remove(human, f.store, { board: f.board, actor: actor.actor.id }) }, () => ({ actor: actor.actor.id })],
  ['participant-requested', f => boardOps.join(actor, f.store, { board: f.board, narrative: 'Research help' }), () => ({ actor: actor.actor.id, interrupt: 'int_join' })],
  ['participant-request-declined', f => declineJoin(human, f.store, { board: f.board, actor: actor.actor.id, interruptId: 'int_join' }), () => ({ actor: actor.actor.id, interrupt: 'int_join' })],
  ['card-created', async () => {}, f => ({ card: f.card, status: 'to-do' })],
  ['card-edited', f => boardOps.edit(human, f.store, { card: f.card, title: 'New' }), f => ({ card: f.card, fields: ['title'] })],
  ['card-moved', f => boardOps.move(human, f.store, { card: f.card, column: 'Done' }), f => ({ card: f.card, from: 'to-do', to: 'done', order: expect.any(String) })],
  ['card-reordered', f => boardOps.reorder(human, f.store, { card: f.card, position: 'bottom' }), f => ({ card: f.card, order: expect.any(String) })],
  ['card-assigned', f => boardOps.assign(human, f.store, { card: f.card, actor: actor.actor.id }), f => ({ card: f.card, from: null, to: actor.actor.id })],
  ['card-linked', f => boardOps.link(human, f.store, { card: f.card, blocks: f.other }), f => ({ card: f.card, kind: 'blocks', other: f.other })],
  ['card-unlinked', async f => { await boardOps.link(human, f.store, { card: f.card, blocks: f.other }); await boardOps.unlink(human, f.store, { card: f.card, blocks: f.other }) }, f => ({ card: f.card, kind: 'blocks', other: f.other })],
  ['comment-removed', async f => { const added = await boardOps.comment(human, f.store, { card: f.card, text: 'Finding' }); await boardOps.uncomment(human, f.store, { card: f.card, index: 0, timestamp: added.card!.comments[0].timestamp }) }, f => ({ card: f.card, index: 0, timestamp: expect.any(String) })],
  ['comment-added', f => boardOps.comment(human, f.store, { card: f.card, text: 'Finding' }), f => ({ card: f.card, index: 0 })],
  ['interrupt-raised', f => recordInterruptRaised(actor, f.store, { cardId: f.card, interruptId: 'int_one', text: 'Which?' }), f => ({ card: f.card, interrupt: 'int_one' })],
  ['interrupt-resolved', f => recordInterruptResolved(human, f.store, { cardId: f.card, interruptId: 'int_one', resolution: 'accept' }), f => ({ card: f.card, interrupt: 'int_one', resolution: 'accept' })],
  ['blocked-set', f => boardOps.setBlocked(human, f.store, { card: f.card, blockedOn: 'human' }), f => ({ card: f.card, blocked_on: 'human' })],
  ['blocked-cleared', f => boardOps.setBlocked(human, f.store, { card: f.card, blockedOn: null }), f => ({ card: f.card })],
  ['card-archived', f => boardOps.archive(human, f.store, { card: f.card }), f => ({ card: f.card })],
  ['card-restored', async f => { await boardOps.archive(human, f.store, { card: f.card }); await boardOps.restore(human, f.store, { card: f.card }) }, f => ({ card: f.card, to: 'to-do' })],
  ['card-deleted', async f => { await boardOps.archive(human, f.store, { card: f.card }); await boardOps.delete(human, f.store, { card: f.card }) }, f => ({ card: f.card })],
  ['board-archived', f => boardOps.archiveBoard(human, f.store, { board: f.board }), f => ({ board: f.board, name: 'Research', path: 'research' })],
  ['board-deleted', async f => { await boardOps.archiveBoard(human, f.store, { board: f.board }); await boardOps.deleteBoard(human, f.store, { board: f.board }) }, f => ({ board: f.board, name: 'Research', path: 'research' })],
]
const reserved = { 'escalation-raised': { reason: 'unclear', from: 'worker', to: 'owner' }, 'escalation-resolved': { by: 'owner', outcome: 'continue' }, 'worker-exited': { actor: 'worker', outcome: 'complete', panelsKept: 2, heldMinutes: 3 } }
test.each(rows)('T-U-033 / T-U-5.1.19 producer writes %s with its required fields', async (action, run, fields) => {
  const f = await fixture(); if (action === 'interrupt-raised') await boardOps.invite(human, f.store, { board: f.board, actor: actor.actor.id })
  await run(f)
  const folder = action === 'board-archived' || action === 'board-deleted' ? path.join(f.root, '.cooperate/boards') : f.store.resolveBoard(f.board).folder
  await expect(readHistory(folder)).resolves.toContainEqual(expect.objectContaining({ action, ts: expect.stringMatching(/^2026-09-14T.*Z$/), actor: expect.any(String), ...fields(f) }))
})
test.each(Object.entries(reserved))('T-U-5.1.19 reserved later-phase %s retains its history contract', async (action, fields) => {
  const f = await fixture(); const low = f.store.resolveBoard(f.board)
  await appendHistory(low.folder, { action: action as BoardHistoryAction, actor: 'system:cate', card: f.card, ...fields }, f.store.clock)
  expect((await readHistory(low)).at(-1)).toMatchObject({ action, card: f.card, ...fields })
})
test('T-U-5.1.19 the history vocabulary has exactly the prescribed current and reserved actions', () => {
  const source = readFileSync(new URL('../../shared/boards.ts', import.meta.url), 'utf8').split('export type BoardHistoryAction =')[1].split('export interface BoardHistoryEvent')[0]
  expect([...source.matchAll(/'([^']+)'/g)].map(match => match[1]).sort()).toStrictEqual([...rows.map(row => row[0]), ...Object.keys(reserved), 'handoff-released', 'handoff-applied', 'seen'].sort() /* REQ049 handoff vocabulary */)
})
test.each(['card', 'board'] as const)('T-U-5.1.17/19 %s write commits atomically then appends history before resolving', async target => {
  const f = await fixture(); const order: string[] = []; const original = atomic.writeTextAtomic; const append = fs.appendFile
  vi.spyOn(atomic, 'writeTextAtomic').mockImplementation(async (...args) => { await original(...args); order.push('file') })
  vi.spyOn(fs, 'appendFile').mockImplementation(async (...args) => { await append(...args); order.push('history') })
  await (target === 'card' ? boardOps.edit(human, f.store, { card: f.card, title: 'New' }) : boardOps.rename(human, f.store, { board: f.board, name: 'New' })).then(() => order.push('resolved'))
  expect(order).toStrictEqual(['file', 'history', 'resolved'])
})
test('T-U-5.1.10 every board.yaml field survives serialization and restart', async () => {
  const f = await fixture(); const low = f.store.resolveBoard(f.board)
  const changed = await low.writeBoard(config => ({ ...config, name: 'Changed', visibility: 'private', visibility_explicit: true, participants: [actor.actor.id], stalled_after_minutes: 8, long_running_after_minutes: 90, columns: config.columns.map(column => ({ ...column, wip_limit: 2 })) }), null)
  expect(parseBoard(stringify(changed))).toStrictEqual(changed)
  expect(parse(await fs.readFile(path.join(low.folder, 'board.yaml'), 'utf8'))).toStrictEqual(changed)
  await f.store.detach(f.board); expect((await f.store.register('research')).read().board).toStrictEqual(changed)
})
test.each(['comment', 'move', 'reorder', 'assign', 'link', 'interrupt-raised'] as const)('T-U-5.1.16 %s advances activity and updated clocks', async operation => {
  const f = await fixture(); const at = f.tick()
  if (operation === 'interrupt-raised') await recordInterruptRaised(human, f.store, { cardId: f.card, interruptId: 'int_one', text: 'Ask' })
  if (operation !== 'interrupt-raised') {
    const args = { comment: { card: f.card, text: 'Finding' }, move: { card: f.card, column: 'Done' }, reorder: { card: f.card, position: 'bottom' as const }, assign: { card: f.card, actor: human.actor.id }, link: { card: f.card, blocks: f.other } }[operation]
    await expect(executeBoardOperation(human, f.store, operation, args)).resolves.not.toMatchObject({ ok: false })
  }
  await expect(f.store.resolveCard(f.card).readCard(f.card)).resolves.toMatchObject({ updated_at: at, last_activity_at: at })
})
test('T-U-5.1.31 next honors reordered columns and explicit column while claiming lowest card order', async () => {
  const f = await fixture(); await boardOps.move(human, f.store, { card: f.other, column: 'In-flight' })
  const low = f.store.resolveBoard(f.board); await low.writeBoard(config => ({ ...config, columns: config.columns.map(column => ({ ...column, order: column.id === 'in-flight' ? -1 : column.order })) }), null)
  expect((await boardOps.next(human, f.store, { board: f.board })).card!.id).toBe(f.other)
  expect((await boardOps.next(human, f.store, { board: f.board, column: 'To-do' })).card!.id).toBe(f.card)
})
test('T-U-5.1.57 relocation never reads or writes gitignore and records resulting fields', async () => {
  const f = await fixture(); await fs.writeFile(path.join(f.root, '.gitignore'), 'keep\n')
  const read = vi.spyOn(fs, 'readFile'); const write = vi.spyOn(fs, 'writeFile'); const append = vi.spyOn(fs, 'appendFile')
  await boardOps.relocate(human, f.store, { board: f.board, path: '.cooperate/boards/moved' })
  for (const spy of [read, write, append]) expect(spy.mock.calls.some(args => String(args[0]).includes('.gitignore'))).toBe(false)
  await expect(readHistory(f.store.resolveBoard(f.board))).resolves.toContainEqual(expect.objectContaining({ action: 'board-relocated', from: 'research', to: '.cooperate/boards/moved', visibility: 'private' }))
})
test('T-U-5.1.17 a move touches one card path and rename without rewriting any sibling', async () => {
  const f = await fixture(); const low = f.store.resolveBoard(f.board); const other = await low.readCard(f.other)
  const before = await fs.readFile(path.join(low.folder, other.filename), 'utf8')
  const writes = vi.spyOn(atomic, 'writeTextAtomic'); const unlink = vi.spyOn(fs, 'unlink'); const rename = vi.spyOn(fs, 'rename')
  const moved = (await boardOps.move(human, f.store, { card: f.card, column: 'Done' })).card!
  expect(writes.mock.calls.map(args => args[0])).toStrictEqual([path.join(low.folder, moved.filename)])
  expect(rename).toHaveBeenCalledTimes(1)
  expect(rename.mock.calls[0][1]).toBe(path.join(low.folder, moved.filename))
  expect(unlink.mock.calls.every(args => String(args[0]) !== path.join(low.folder, other.filename))).toBe(true)
  await expect(fs.readFile(path.join(low.folder, other.filename), 'utf8')).resolves.toBe(before)
})
const archivedVerbs: BoardOperation[] = ['add', 'edit', 'move', 'reorder', 'assign', 'comment', 'link', 'unlink', 'setBlocked', 'archive', 'restore', 'delete', 'next', 'relocate', 'invite', 'remove', 'join', 'rename', 'columnAdd', 'columnRename', 'columnRemove', 'columnReorder', 'settings', 'archiveBoard']
test.each(archivedVerbs)('T-U-033 / T-U-5.1.34 an archived board rejects %s without touching disk', async operation => {
  const f = await fixture(); await boardOps.archiveBoard(human, f.store, { board: f.board })
  const args: Record<string, unknown> = {
    add: { board: f.board, title: 'New' }, edit: { card: f.card, title: 'New' }, move: { card: f.card, column: 'Done' }, reorder: { card: f.card, position: 'top' }, assign: { card: f.card, actor: null }, comment: { card: f.card, text: 'No' }, link: { card: f.card, blocks: f.other }, unlink: { card: f.card, blocks: f.other }, setBlocked: { card: f.card, blockedOn: null }, archive: { card: f.card }, restore: { card: f.card }, delete: { card: f.card }, next: { board: f.board }, relocate: { board: f.board, path: 'moved' }, invite: { board: f.board, actor: actor.actor.id }, remove: { board: f.board, actor: actor.actor.id }, join: { board: f.board, narrative: 'Join' }, rename: { board: f.board, name: 'New' }, columnAdd: { board: f.board, name: 'Review' }, columnRename: { board: f.board, column: 'Done', name: 'Finished' }, columnRemove: { board: f.board, column: 'Done' }, columnReorder: { board: f.board, columns: ['done', 'in-flight', 'to-do'] }, settings: { board: f.board, stalledAfter: 9 }, archiveBoard: { board: f.board },
  }
  const write = vi.spyOn(atomic, 'writeTextAtomic'); const append = vi.spyOn(fs, 'appendFile'); const unlink = vi.spyOn(fs, 'unlink')
  await expect(executeBoardOperation(human, f.store, operation, args[operation] as never)).resolves.toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('Research') })
  expect(write).not.toHaveBeenCalled(); expect(append).not.toHaveBeenCalled(); expect(unlink).not.toHaveBeenCalled()
})
test('T-U-5.1.27 participant cannot assign a peer or clear an assignment', async () => {
  const f = await fixture(); await boardOps.invite(human, f.store, { board: f.board, actor: actor.actor.id })
  for (const target of [human.actor.id, null]) await expect(boardOps.assign(actor, f.store, { card: f.card, actor: target })).rejects.toMatchObject({ code: 'owner-only', message: 'Only the board owner or the human may assign' })
})
test('T-U-5.1.32 waits-for link is the mirror of blocks and unlink clears both ends', async () => {
  const f = await fixture(); await boardOps.link(human, f.store, { card: f.card, waitsFor: f.other })
  const low = f.store.resolveBoard(f.board)
  expect((await low.readCard(f.card)).waits_for).toStrictEqual([f.other]); expect((await low.readCard(f.other)).blocks).toStrictEqual([f.card])
  await boardOps.unlink(human, f.store, { card: f.card, waitsFor: f.other })
  expect((await low.readCard(f.card)).waits_for).toStrictEqual([]); expect((await low.readCard(f.other)).blocks).toStrictEqual([])
})
test('T-U-5.1.36 creation assignment starts once and unassigned non-first entry wins over later assignment', async () => {
  const f = await fixture(); const low = f.store.resolveBoard(f.board)
  expect(low.read().board).toMatchObject({ stalled_after_minutes: 5, long_running_after_minutes: 60 })
  const created = (await boardOps.add(human, f.store, { board: f.board, title: 'Assigned', assign: human.actor.id })).card!
  expect(created.work_started_at).toBe(created.created_at)
  const at = f.tick(); const moved = (await boardOps.move(human, f.store, { card: f.card, column: 'In-flight' })).card!
  expect(moved.work_started_at).toBe(at); expect(moved.entered_column_at).toBe(at)
  f.tick(); expect((await boardOps.assign(human, f.store, { card: f.card, actor: human.actor.id })).card!.work_started_at).toBe(at)
  await boardOps.settings(human, f.store, { board: f.board, stalledAfter: 8, longRunningAfter: 90 })
  expect(low.read().board).toMatchObject({ stalled_after_minutes: 8, long_running_after_minutes: 90 })
  for (const key of ['stalledAfter', 'longRunningAfter']) for (const value of [0, -1, 1.5]) await expect(boardOps.settings(human, f.store, { board: f.board, [key]: value })).rejects.toMatchObject({ code: 'bad-args' })
})
test('T-U-5.1.11/23/32/34/35/38 structural boundaries stay explicit', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
  const registry = source('../nodes/registry.ts' /* REQ-001: registry now lives in the shared contract. */); expect(registry).toContain('createJsonStateFile'); expect(registry).not.toMatch(/glob\(|walk\(|readdir\([^)]*\{[^}]*recursive:\s*true/)
  const cli = source('../../cli/workspaceCli.ts'); expect(cli).not.toMatch(/group\s*===\s*['"]todo['"]|case ['"]todo['"]|cmd\s*===\s*['"]todo['"]/)
  expect(source('../../renderer/interrupts/NeedsInputSection.tsx')).not.toMatch(/(?:blocks|waits_for)[^\n]*\.sort\(/)
  const operations = source('./boardOps.ts'); expect(operations).not.toMatch(/panelClaim|claimPanel|requireClaim|\.gitignore/)
  expect(operations).not.toMatch(/prun|setInterval|setTimeout/)
  expect(source('./templates.ts')).not.toMatch(/readFile|readdir|glob|fetch\(/)
})

test('T-U-5.1.28 participant writes are confined to addParticipant, creation, removal and owner replacement', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
  const operations = source('./boardOps.ts')
  const additions = operations.slice(operations.indexOf('async function addParticipant('), operations.indexOf('const operations ='))
  const creation = operations.slice(operations.indexOf('async create('), operations.indexOf('async open('))
  const removal = operations.slice(operations.indexOf('async remove('), operations.indexOf('async join('))
  for (const section of [additions, creation, removal]) expect(section.match(/participants:/g)).toHaveLength(1)
  // REQ052: the replacement owner becomes a participant.
  const replacement = operations.slice(operations.indexOf('async release('), operations.indexOf('async seen('))
  expect(replacement.match(/participants:/g)).toHaveLength(1)
  expect(operations.match(/participants:/g)).toHaveLength(4)
  for (const file of ['./boardService.ts', '../extensions/extensionHostHandlers.ts', './boardInterrupts.ts', './ipcBoards.ts']) {
    expect(source(file)).not.toMatch(/participants\s*:|\.participants\s*=|\.participants\.(?:push|splice|unshift)\(/)
  }
})

// REQ-013 AC7: extend the shipped enumeration with the map vocabulary.
import { mapHistoryCases, reservedMapHistory } from '../maps/historyCases'
import { operationFixture as mapFixture, human as mapHuman } from '../maps/operationFixtures'
import { mapOps } from '../maps/mapOps'
import { makeTestTemp } from '../../test/testTempFolder'
test.each(mapHistoryCases)('T-U-5B.2.23 map producer writes %s with required fields', async (action, run, fields) => {
  const f = await mapFixture()
  try { await run(f); expect((await mapOps.history(mapHuman, f.store, { map: f.map })).events).toContainEqual(expect.objectContaining({ action, ts: expect.any(String), actor: expect.any(String), ...fields(f) })) } finally { await f.close() }
})
test('T-U-5B.2.23 map vocabulary includes only active producers and two reserved handoff shapes', () => {
  const source = readFileSync(new URL('../../shared/maps.ts', import.meta.url), 'utf8')
  const declaration = source.split('export type MapHistoryAction =')[1].split('export interface')[0]
  expect([...declaration.matchAll(/'([^']+)'/g)].map(match => match[1]).sort()).toStrictEqual([...mapHistoryCases.map(([action]) => action), ...Object.keys(reservedMapHistory)].sort())
})
