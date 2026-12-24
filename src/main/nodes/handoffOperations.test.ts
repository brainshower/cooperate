// Test Plan: map-panel §4.3.2
import fs from 'fs/promises'
import { afterEach, expect, vi, test } from 'vitest'
import { operationFixture, human, agent } from '../maps/operationFixtures'
import { mapOps } from '../maps/mapOps'
import { boardOps } from '../boards/boardOps'
import { createWorkspaceBoardStore } from './registry'
import { createLockStore } from '../locks/lockStore'
import { releaseHandoff } from './release'
import { appendHistory } from './history'
import { handoffState } from './changes'
import { makeTestTemp } from '../../test/testTempFolder'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })
const deps = () => ({ actor: (id: string) => ({ id, kind: 'agent' }), spawn: vi.fn(async () => agent.actor.id), wakeActor: vi.fn(async () => {}) })
test('T-U-5B.3.11 T-U-5B.3.12 T-U-5B.3.26 map writes accumulate without wake; release wakes once; replaying link/unlink is safe', async () => {
  const f = await operationFixture(); cleanups.push(f.close)
  const handoff = deps(); const store = { ...f.store, handoff }
  await mapOps.invite(human, store, { map: f.map, actor: agent.actor.id })
  await mapOps.seen(human, store, { map: f.map, id: (await mapOps.changes(human, store, { map: f.map })).cursor })
  await mapOps.comment(human, store, { id: f.a, text: 'First' })
  await mapOps.edit(human, store, { id: f.a, body: 'Changed' })
  await mapOps.move(human, store, { id: f.a, parent: null, after: f.b })
  await mapOps.archive(human, store, { id: f.child })
  await mapOps.link(human, store, { a: f.a, b: f.b })
  const before = await f.bytes(); await mapOps.link(human, store, { a: f.a, b: f.b }); await expect(f.bytes()).resolves.toStrictEqual(before)
  expect(handoff.wakeActor).not.toHaveBeenCalled()
  expect((await handoffState(f.found.folder, human.actor.id, human.actor.id, f.found.read().nodes)).outgoing!.count).toBeGreaterThan(0)
  await mapOps.release(human, store, { map: f.map, to: agent.actor.id, note: 'Review this' })
  expect(handoff.wakeActor).toHaveBeenCalledTimes(1)
  expect((await mapOps.changes(agent, store, { map: f.map })).events.some(row => row.action === 'comment-added')).toBe(true)
  expect((await handoffState(f.found.folder, human.actor.id, human.actor.id, f.found.read().nodes)).outgoing).toBeUndefined()
  await mapOps.apply(agent, store, { map: f.map, ops: [{ op: 'comment', id: f.a, text: 'Reply' }, { op: 'edit', id: f.b, body: 'Answer' }] })
  const incoming = (await handoffState(f.found.folder, human.actor.id, human.actor.id, f.found.read().nodes)).incoming!
  expect(incoming.count).toBe(2)
  await mapOps.seen(human, store, { map: f.map, id: incoming.cursor })
  expect((await handoffState(f.found.folder, human.actor.id, human.actor.id, f.found.read().nodes)).incoming).toBeUndefined()
})
test('T-U-5B.3.11 T-U-5B.3.12 T-U-5B.3.41 board changes and release use owner, never assignee; seen clears incoming only', async () => {
  const root = makeTestTemp('board-handoff-')
  const handoff = deps(); const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore(), handoff })
  cleanups.push(async () => { await store.close(); await fs.rm(root, { recursive: true, force: true }) }); await store.load()
  const created = await boardOps.create(agent, store, { name: 'Review', visibility: 'workspace' }); const board = created.board.id
  const card = (await boardOps.add(agent, store, { board, title: 'Evidence' })).card!
  const assignee = 'agent:third-assignee'
  await boardOps.assign(agent, store, { card: card.id, actor: assignee })
  expect(store.resolveBoard(board).read().cards.find(item => item.id === card.id)?.assignee).toBe(assignee)
  const initial = await boardOps.changes(human, store, { board }); await boardOps.seen(human, store, { board, id: initial.cursor })
  await boardOps.comment(human, store, { card: card.id, text: 'Please check' }); await boardOps.edit(human, store, { card: card.id, description: 'Context' })
  expect(handoff.wakeActor).not.toHaveBeenCalled()
  // The public board API rejects `to`; exercise the shared guard with real board data.
  const releaseBoard = store.resolveBoard(board)
  await releaseHandoff({ kind: 'board', folder: releaseBoard.folder, config: releaseBoard.read().board,
    actor: human.actor.id, records: releaseBoard.read().cards, to: assignee,
    append: event => appendHistory(releaseBoard.folder, event) }, handoff)
  await boardOps.release(human, store, { board })
  expect(handoff.wakeActor).not.toHaveBeenCalledWith(assignee, expect.any(String))
  expect(handoff.wakeActor).toHaveBeenCalledTimes(1); expect(handoff.wakeActor).toHaveBeenCalledWith(agent.actor.id, expect.stringContaining('board_changes'))
  const delta = await boardOps.changes(agent, store, { board })
  expect(delta.cards.map(row => row.id)).toStrictEqual([card.id]); expect(delta.events.map(row => row.action)).toContain('comment-added')
  const shown = await boardOps.show(agent, store, { board }); expect(JSON.stringify(shown)).not.toContain('Please check')
  await boardOps.comment(agent, store, { card: card.id, text: 'Reply' })
  const found = store.resolveBoard(board); const pending = await handoffState(found.folder, agent.actor.id, human.actor.id, found.read().cards)
  expect(pending.incoming?.count).toBe(1); expect(pending.outgoing).toBeUndefined()
  await boardOps.seen(human, store, { board, id: pending.incoming!.cursor })
  expect((await handoffState(found.folder, agent.actor.id, human.actor.id, found.read().cards)).incoming).toBeUndefined()
})
