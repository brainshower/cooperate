// Test Plans: phase-5-multi-agent-research §4.2, phase-5-multi-agent-research §4.3, remote-works-like-local §4.1.3
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
const state = vi.hoisted(() => ({ root: '', tracked: new Set<string>(), panels: [] as Array<{ workspaceId: string; panelId: string; type: string; ownerWindowId: number; ownerWindowType?: string }>, sent: [] as Array<[number, string, unknown]>,
  placed: [] as unknown[][] }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.root }) }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn(), getActiveMainWindow: () => undefined, getWindow: (id: number) => ({ id, webContents: { id: id * 10 } }),
  sendToWindow: (id: number, channel: string, payload: unknown) => { state.sent.push([id, channel, payload]) } }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => state.panels, closeWindowPanel: vi.fn() }))
// With no window showing the workspace, the board goes into the layout the server app holds (recorded here).
vi.mock('../workspaceModel/windowless', () => ({ openViewerWithoutWindow: async (workspaceId: string, viewer: unknown, options?: { creatorActorId?: string }) => { state.placed.push([workspaceId, viewer, ...(options?.creatorActorId ? [options.creatorActorId] : [])]); return { panelId: 'placed', alreadyOpen: false } } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => ({ list: () => [] }), flushBoardInterrupts: async () => {} }))
vi.mock('../agents/workerResults', () => ({ hasWorkerRun: (id: string) => state.tracked.has(id) }))
vi.mock('../actorStore', async original => {
  const actual = await original<typeof import('../actorStore')>()
  return { ...actual, actorStore: actual.createActorStore({ dir: '/tmp/cate-round3-board-service-actors' }) }
})
import { actorStore } from '../actorStore'
import log from '../logger'
import * as working from '../agents/actorWorking'
import { observeStalled } from './stalled'
import { connectBoardInterrupts } from './boardInterrupts'
import { createInterruptStore } from '../interrupts/interruptStore'
import { boardOps } from './boardOps'
import { announceBoardOpened, boardState, getWorkspaceBoards, closeWorkspaceBoards, runBoardOperation } from './boardService'
import { resetAgentDrawingForTests, windowChangeOrigin } from '../workspaceModel/agentDrawing'
import { BOARD_OPENED } from '../../shared/ipc-channels'
import { readHistory } from './history'
import { makeTestTemp } from '../../test/testTempFolder'
const workspaces: string[] = []
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const id of workspaces.splice(0)) await closeWorkspaceBoards(id)
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
  state.tracked.clear()
  state.panels = []
  state.sent = []
  state.placed = []
  resetAgentDrawingForTests()
})
async function fixture() {
  state.root = makeTestTemp('board-service-'); roots.push(state.root)
  const id = path.basename(state.root); workspaces.push(id)
  actorStore.initializeProcess('Human')
  const human = { actor: actorStore.actorForSession('human:process')!, sessionKey: 'human:process' }
  const actor = actorStore.registerPi(id, 'agent', 'Researcher'); actorStore.bind(actor.id, actor.id)
  const store = await getWorkspaceBoards(id)
  const board = (await boardOps.create(human, store, { name: 'Research' })).board!
  const card = (await boardOps.add(human, store, { board: board.id, title: 'Work', assign: actor.id })).card!
  return { id, human, actor, store, board: store.resolveBoard(board.id), card }
}
test('records a board as live only after its operation gate accepts the actor', async () => {
  const f = await fixture()
  const seen = vi.fn()
  const visible = await runBoardOperation(f.id, { actor: f.actor, sessionKey: f.actor.id }, 'show', { board: f.board.read().board.id }, { recordAccess: seen })
  expect(visible).toMatchObject({ board: { id: f.board.read().board.id } })
  expect(seen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: f.board.read().board.id, name: 'Research' }))
  seen.mockClear()
  await expect(runBoardOperation(f.id, { actor: f.actor, sessionKey: f.actor.id }, 'invite', { board: f.board.read().board.id, actor: f.actor.id }, { recordAccess: seen })).resolves.toMatchObject({ ok: false, code: 'owner-only' })
  expect(seen).not.toHaveBeenCalled()
  const boardId = f.board.read().board.id
  await expect(runBoardOperation(f.id, f.human, 'archiveBoard', { board: boardId })).resolves.toMatchObject({ ok: true })
  await expect(runBoardOperation(f.id, f.human, 'settings', { board: boardId, unarchive: true }, { recordAccess: seen })).resolves.toMatchObject({ ok: true })
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({ id: boardId }))
})
test('private board service denials agree with and without access recording', async () => {
  const f = await fixture()
  const board = f.board.read().board.id
  await boardOps.settings(f.human, f.store, { board, visibility: 'private' })
  const stranger = { actor: { ...f.actor, id: 'agent:pi:stranger' }, sessionKey: 'stranger' }
  const before = JSON.stringify(f.board.read()); const history = await readHistory(f.board)
  const seen = vi.fn()
  for (const reference of [board, 'Research']) {
    for (const operation of ['show', 'history', 'changes'] as const) {
      const ordinary = await runBoardOperation(f.id, stranger, operation, { board: reference })
      expect(ordinary).toStrictEqual({ ok: false, code: 'not-participant', message: `Board "Research" (${board}) is private; request access with board_join (CLI: cooperate board join) and provide a narrative. Access requires human approval.` })
      await expect(runBoardOperation(f.id, stranger, operation, { board: reference }, { recordAccess: seen })).resolves.toStrictEqual(ordinary)
    }
    const args = { board: reference, title: 'Denied' }
    await expect(runBoardOperation(f.id, stranger, 'add', args, { recordAccess: seen })).resolves.toStrictEqual(await runBoardOperation(f.id, stranger, 'add', args))
  }
  expect(seen).not.toHaveBeenCalled()
  expect(JSON.stringify(f.board.read())).toBe(before); await expect(readHistory(f.board)).resolves.toStrictEqual(history)
})
test('production listener leaves a registered run to its worker-result owner', async () => {
  const f = await fixture(); state.tracked.add(f.actor.id)
  actorStore.endActor(f.actor.id)
  await closeWorkspaceBoards(f.id)
  const reopened = await getWorkspaceBoards(f.id)
  expect((await reopened.resolveCard(f.card.id).readCard(f.card.id)).assignee).toBe(f.actor.id)
})
test('production listener releases an ended actor without a run', async () => {
  const f = await fixture(); actorStore.updateMetadata(f.actor.id, { outcome: 'aborted' }); actorStore.endActor(f.actor.id)
  await vi.waitFor(() => expect(f.board.read().cards[0].assignee).toBeNull())
  expect((await f.board.readCard(f.card.id)).comments.at(-1)?.text).toContain('exited (aborted).')
})
test('production load sweep preserves pre-5.2 terminal cards and releases unfinished cards', async () => {
  const f = await fixture()
  await boardOps.move(f.human, f.store, { card: f.card.id, column: 'Done' })
  const done = await f.board.readCard(f.card.id)
  const card = (await boardOps.add(f.human, f.store, { board: f.board.read().board.id, title: 'Unfinished', assign: f.actor.id })).card!
  const history = await readHistory(f.board)
  await closeWorkspaceBoards(f.id); actorStore.endActor(f.actor.id)
  const reopened = await getWorkspaceBoards(f.id)
  await expect(reopened.resolveCard(f.card.id).readCard(f.card.id)).resolves.toStrictEqual(done)
  expect((await reopened.resolveCard(card.id).readCard(card.id)).assignee).toBeNull()
  expect((await readHistory(reopened.resolveCard(f.card.id))).filter(row => row.card === f.card.id)).toStrictEqual(history.filter(row => row.card === f.card.id))
})
test('a failed sweep logs the error and keeps the production store available', async () => {
  const f = await fixture(); await closeWorkspaceBoards(f.id); actorStore.endActor(f.actor.id)
  const { createWorkspaceBoardStore } = await import('./boardRegistry')
  const { getWorkspaceLockStore } = await import('../locks/lockStore')
  const registry = await import('./boardRegistry')
  const store = createWorkspaceBoardStore({ workspaceId: f.id, workspacePath: state.root, locks: getWorkspaceLockStore(f.id) })
  await store.load()
  vi.spyOn(store.resolveCard(f.card.id), 'write').mockRejectedValue(new Error('permission denied'))
  vi.spyOn(registry, 'createWorkspaceBoardStore').mockReturnValue(store)
  await expect(getWorkspaceBoards(f.id)).resolves.toBe(store)
  expect(log.error).toHaveBeenCalledWith('[boards] ended actor sweep failed', f.actor.id, expect.objectContaining({ message: 'permission denied' }))
  expect(store.list()).toHaveLength(1)
})

test.each(['listener', 'sweep'] as const)('T-U-5.2.24 %s releases later work despite a legacy escalate outcome', async route => {
  const f = await fixture()
  await f.board.write(f.card.id, card => ({ ...card, blocked_on: 'human' }), () => [{ actor: f.actor.id, action: 'escalation-raised', card: f.card.id, from: f.actor.id, to: 'human' }])
  const escalated = await f.board.readCard(f.card.id)
  const later = (await boardOps.add(f.human, f.store, { board: f.board.read().board.id, title: 'Later work', assign: f.actor.id })).card!
  actorStore.updateMetadata(f.actor.id, { outcome: 'escalate' })
  if (route === 'sweep') await closeWorkspaceBoards(f.id)
  actorStore.endActor(f.actor.id)
  const store = await getWorkspaceBoards(f.id)
  await vi.waitFor(async () => expect((await store.resolveCard(later.id).readCard(later.id)).assignee).toBeNull())
  await expect(store.resolveCard(f.card.id).readCard(f.card.id)).resolves.toStrictEqual(escalated)
  expect((await store.resolveCard(later.id).readCard(later.id)).comments).toHaveLength(1)
  expect((await readHistory(store.resolveCard(later.id))).filter(row => row.action === 'worker-exited' && row.card === later.id)).toHaveLength(1)
})

test('T-U-5.3.01 Done retains a working assignee without stalled state, interrupts, comments or history', async () => {
  const f = await fixture()
  await boardOps.move(f.human, f.store, { card: f.card.id, column: 'Done' })
  const done = await f.board.readCard(f.card.id)
  const history = await readHistory(f.board)
  const time = Date.parse(done.last_activity_at) + 10 * 60_000
  vi.spyOn(Date, 'now').mockReturnValue(time)
  vi.spyOn(working, 'isActorWorking').mockReturnValue(true)
  const interrupts = createInterruptStore({ userData: state.root, now: () => time })
  const links = connectBoardInterrupts(interrupts, { workspace: async () => f.store, human: () => f.human, logger: console })
  const monitor = observeStalled({ store: f.store, actor: () => f.actor, isWorking: working.isActorWorking,
    interrupts, publish: vi.fn(), now: () => time })
  try {
    monitor.evaluate()
    await links.flush()
    expect(interrupts.list()).toStrictEqual([])
    const snapshot = (await boardState(f.store)).boards[0]
    const summary = snapshot.columns.flatMap(column => column.cards).find(card => card.id === f.card.id)!
    expect(summary.assignee).toBe(f.actor.id)
    expect(summary.stalledIdleMinutes).toBeUndefined()
    await expect(f.board.readCard(f.card.id)).resolves.toStrictEqual(done)
    await expect(readHistory(f.board)).resolves.toStrictEqual(history)
  } finally { monitor.dispose(); await links.flush(); links.dispose(); interrupts.dispose() }
})

test('REQ-004 actor references use exact identities or unique live names and report all ambiguous candidates', async () => {
  const f = await fixture()
  const first = actorStore.registerPi(f.id, 'first-peer', 'Same name')
  const second = actorStore.registerPi(f.id, 'second-peer', 'Other name')
  const list = vi.spyOn(actorStore, 'listActors').mockReturnValue([first, { ...second, displayName: first.displayName }])
  expect(f.store.resolveActor!(first.id)?.id).toBe(first.id)
  expect(() => f.store.resolveActor!('same NAME')).toThrow(expect.objectContaining({ code: 'ambiguous-actor', message: expect.stringContaining(first.id) }))
  expect(() => f.store.resolveActor!('same name')).toThrow(expect.objectContaining({ message: expect.stringContaining(second.id) }))
  list.mockReturnValue([first])
  expect(f.store.resolveActor!('SAME NAME')?.id).toBe(first.id)
  actorStore.registerPi(f.id, 'misleading-name', 'agent:missing:identity')
  expect(f.store.resolveActor!('agent:missing:identity')).toBeUndefined()
})

// Remote Works Like Local REQ-001 (T-U-23.4.37): `cooperate board open` from a terminal a joined screen
// started is answered on the server; the window told to open the board draws it as the agent's work,
// which goes into the shared layout while the screen holds control.
test('T-U-23.4.37 an agent\'s board open goes to the window showing its terminal, whose drawing is then taken as the agent\'s', () => {
  state.panels = [{ workspaceId: 'ws-open', panelId: 'term-1', type: 'terminal', ownerWindowId: 7 }]
  announceBoardOpened('ws-open', 'board-1', { panelId: 'term-1' })
  expect(state.sent).toStrictEqual([[7, BOARD_OPENED, { workspaceId: 'ws-open', boardId: 'board-1', panelId: 'term-1' }]])
  expect(windowChangeOrigin('view-7', 'agent', 70, false)).toBe('agent:window:view-7')
  expect(windowChangeOrigin('view-4', 'agent', 40, false)).toBeNull()
  expect(windowChangeOrigin('view-7', 'person', 70, false)).toBeNull()
})

// T-U-23.4.38: no window of the server app shows the workspace (Quit and Keep Server Running, a start by
// Connect, or its window on another workspace): the board goes into the workspace's layout, which every
// screen showing the workspace shows; no window is told and none draws as the agent.
test('T-U-23.4.37 T-U-23.4.38 with no window to show it, a board open tells no window and goes into the workspace\'s layout', async () => {
  announceBoardOpened('ws-open', 'board-1', { panelId: 'term-1' })
  expect(state.sent).toStrictEqual([])
  expect(windowChangeOrigin('view-7', 'agent', 70, false)).toBeNull()
  await vi.waitFor(() => expect(state.placed).toStrictEqual([['ws-open', { type: 'kanban', boardId: 'board-1' }]]))
})

test('with no window, an agent\'s board goes into the layout recorded as that agent\'s', async () => {
  announceBoardOpened('ws-open', 'board-1', { actorId: 'agent:lead' })
  await vi.waitFor(() => expect(state.placed).toStrictEqual([['ws-open', { type: 'kanban', boardId: 'board-1' }, 'agent:lead']]))
})

test('T-U-23.4.38 a window showing only another workspace is not told: the board goes into this workspace\'s layout', async () => {
  state.panels = [{ workspaceId: 'ws-other', panelId: 'canvas-1', type: 'canvas', ownerWindowId: 4, ownerWindowType: 'main' }]
  announceBoardOpened('ws-open', 'board-1', { panelId: 'term-1' })
  expect(state.sent).toStrictEqual([])
  await vi.waitFor(() => expect(state.placed).toStrictEqual([['ws-open', { type: 'kanban', boardId: 'board-1' }]]))
})

test('T-U-23.4.38 a window showing the workspace, with no caller\'s panel in it, is told and draws it as the agent\'s; nothing is placed', async () => {
  state.panels = [{ workspaceId: 'ws-open', panelId: 'canvas-1', type: 'canvas', ownerWindowId: 4, ownerWindowType: 'main' }]
  announceBoardOpened('ws-open', 'board-1', { panelId: 'term-1' })
  expect(state.sent).toStrictEqual([[4, BOARD_OPENED, { workspaceId: 'ws-open', boardId: 'board-1' }]])
  expect(windowChangeOrigin('view-4', 'agent', 40, false)).toBe('agent:window:view-4')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(state.placed).toStrictEqual([])
})
