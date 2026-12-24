// Kanban agent tools — a real agent process works a board through its board tools and the app's reverse API
// Test Plans: phase-5-multi-agent-research §4.1, map-panel §4.1.20, map-panel §4.3.4
//
// The agent (Pi) runs as a real process through the test harness (`src/test/piHarness`) with a
// scripted fake model and the `cooperate-kanban` extension. Its tool calls reach the real reverse
// API endpoint (`createCateApiReverse`) over a local socket, and the real board service writes the
// boards in a temp workspace folder; the tests read the outcome back from the card files and the
// board history.
//
// Real: the board service and operations, the actor store and capability store (saved in a temp
// folder standing for the app's data folder), settings, the interrupt store and its IPC handlers,
// the window panel list, the logger, and the extension modules.
// Faked: Electron (the data folder and IPC registration); the window registry (Electron windows:
// one window whose events stand for the human's); the workspace manager (a workspace only enters it
// by being opened through the app; this one points the test's workspace id at its temp folder); the
// coding manager (it starts agent processes; the harness starts this agent itself, so the coding
// manager holds no session for it and the join-accepted notice has no one to reach).
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  userData: '',
  roots: new Map<string, string>(),
  ipc: new Map<string, (...args: any[]) => any>(),
  // A focused window: the person is looking, so no OS notification is shown.
  window: { id: 1, webContents: {}, isDestroyed: () => false, isFocused: () => true },
}))
vi.mock(import('electron'), () => ({
  app: { on: vi.fn<(event: string, listener: () => void) => void>(), getPath: () => h.userData, getAppPath: () => process.cwd() } as never,
  ipcMain: { on: vi.fn<(channel: string) => void>(), handle: (channel: string, handler: (...args: any[]) => any) => { h.ipc.set(channel, handler) } } as never,
}))
vi.mock(import('../../main/windowRegistry'), () => ({
  getActiveMainWindow: () => h.window as never,
  getWindow: (id: number) => (id === h.window.id ? h.window : undefined) as never,
  getWindowType: (id: number) => (id === h.window.id ? 'main' : undefined),
  onWindowClosed: vi.fn<(handler: (windowId: number) => void) => void>(),
  focusWindow: vi.fn<(win: unknown) => void>(),
  broadcastToAll: vi.fn<(channel: string, ...args: unknown[]) => void>(),
  sendToWindow: vi.fn<(windowId: number, channel: string, ...args: unknown[]) => void>(),
  listWindows: () => [h.window as never],
  windowFromEvent: () => h.window as never,
}))
vi.mock(import('../../main/workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => (h.roots.has(id) ? { id, rootPath: h.roots.get(id)! } : undefined) as never,
}))
vi.mock(import('./codingManager'), () => ({
  codingManager: { hasActorSession: () => false } satisfies Pick<CodingManager, 'hasActorSession'> as never,
}))

import { startPi, getActivePiPids, type PiHarness } from '../../test/piHarness/harness'
import type { FauxStep } from '../../test/piHarness/fauxExtension'
import { createCateApiReverse } from '../../main/extensions/extensionHostReverse'
import { getWorkspaceBoards, closeWorkspaceBoards } from '../../main/boards/boardService'
import { boardOps } from '../../main/boards/boardOps'
import { readHistory } from '../../main/boards/history'
import { getInterruptStore, registerInterruptHandlers, flushBoardInterrupts } from '../../main/interrupts/ipcInterrupts'
import { actorStore } from '../../main/actorStore'
import { cateAgentEndpointKey } from '../../shared/actorIds'
import { INTERRUPT_RESPOND } from '../../shared/ipc-channels'
import type { Actor } from '../../shared/types'
import type { CodingManager } from './codingManager'
import { makeTestTemp } from '../../test/testTempFolder'

let base: string
let human: Actor
const cleanups: Array<() => Promise<void>> = []

beforeAll(() => {
  base = fs.realpathSync(makeTestTemp('kanban-pi-'))
  h.userData = path.join(base, 'user-data')
  fs.mkdirSync(h.userData)
  human = actorStore.initializeProcess('tester')
  registerInterruptHandlers(getInterruptStore())
})
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.unstubAllEnvs()
})
afterAll(() => {
  actorStore.flushSync()
  fs.rmSync(base, { recursive: true, force: true })
})

/** A workspace folder with one board ("Research") holding one card, an agent
 *  registered for the workspace's chat panel, and the reverse API endpoint that
 *  panel's agent reaches through COOPERATE_API. */
async function fixture() {
  const root = fs.mkdtempSync(path.join(base, 'workspace-'))
  const workspaceId = path.basename(root)
  h.roots.set(workspaceId, root)
  const owner = { actor: human, sessionKey: 'human:process' }
  const agentSessionKey = cateAgentEndpointKey(workspaceId, 'chat')
  const agent = actorStore.registerPi(workspaceId, 'chat')
  actorStore.bind(agentSessionKey, agent.id)
  const store = await getWorkspaceBoards(workspaceId)
  const board = (await boardOps.create(owner, store, { name: 'Research', at: 'research', visibility: 'workspace' })).board!.id
  const card = (await boardOps.add(owner, store, { board, title: 'Read the paper' })).card!
  const sockets = new Map<string, net.Socket>()
  let sequence = 0
  const endpoint = createCateApiReverse({ extensionId: 'cate-agent', workspaceId, panelId: 'chat', caller: 'cate-agent', grantedScopes: ['coding-agent'], token: 'test-token', runtime: { tunnel: { write: (id: string, data: string) => sockets.get(id)?.write(Buffer.from(data, 'base64')), close: (id: string) => sockets.get(id)?.end() } } as never })
  const server = net.createServer(socket => {
    const id = String(sequence++)
    sockets.set(id, socket)
    const duplex = endpoint.feedConnection(id)
    socket.on('data', data => duplex.push(data))
    socket.on('end', () => duplex.push(null))
    socket.on('close', () => { sockets.delete(id); duplex.destroy() })
    socket.on('error', () => duplex.destroy())
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('COOPERATE_API', `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`)
  vi.stubEnv('COOPERATE_TOKEN', 'test-token')
  cleanups.push(async () => {
    endpoint.dispose()
    for (const socket of sockets.values()) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await closeWorkspaceBoards(workspaceId)
  })
  return { owner, agent, agentSessionKey, store, board, card, low: store.resolveBoard(board) }
}

async function launch(steps: FauxStep[]) {
  const pi = await startPi(steps, { args: ['-e', path.resolve('src/agent/extensions/cooperate-kanban/index.ts')] })
  cleanups.push(async () => {
    await pi.stop()
    expect(getActivePiPids(), 'the agent process is gone after stop').toStrictEqual([])
  })
  return pi
}

function step(name: string, args: Record<string, unknown>): FauxStep {
  return { type: 'tool', name, args, resultIncludes: '', then: 'finished' }
}

/** Prompt the agent for its next scripted tool call and return that call's
 *  outcome: whether the tool reported an error, and the host's JSON reply. */
async function run(pi: PiHarness): Promise<{ isError: boolean, result: any }> {
  const start = pi.events.length
  await pi.client.prompt('Continue the next research step')
  const event = await pi.waitFor('tool_execution_end', candidate => pi.events.indexOf(candidate) >= start)
  await pi.waitFor('agent_settled', candidate => pi.events.indexOf(candidate) >= start)
  return { isError: event.isError === true, result: JSON.parse((event.result as { content: Array<{ text: string }> }).content[0].text) }
}

// Requirement: REQ-024, REQ-014, REQ-007, REQ-009: When a participating agent calls board_next, board_comment and board_move through its board tools, the host shall assign it the card, save the comment in the card file under the agent's name and move the card, recording card-assigned, comment-added and card-moved in the board history; when no unassigned card is left, board_next shall return { card: null }.
test('T-I-5.1.01 real Pi claims, comments on and moves a card through the reverse API and gets no card when none is left', async () => {
  const f = await fixture()
  await boardOps.invite(f.owner, f.store, { board: f.board, actor: f.agent.id })
  const pi = await launch([step('board_next', { board: f.board }), step('board_comment', { card: f.card.id, text: 'Evidence: the paper supports the hypothesis.' }), step('board_move', { card: f.card.id, column: 'Done' }), step('board_next', { board: f.board })])

  const claimed = await run(pi)
  const commented = await run(pi)
  const moved = await run(pi)
  const exhausted = await run(pi)

  expect(claimed.result.card.assignee).toBe(f.agent.id)
  expect(commented.result.card.comments[0].text).toBe('Evidence: the paper supports the hypothesis.')
  expect(moved.result.card.status).toBe('done')
  expect(exhausted.isError).toBe(false)
  expect(exhausted.result.card).toBeNull()
  const card = await f.low.readCard(f.card.id)
  expect(card).toMatchObject({ assignee: f.agent.id, status: 'done' })
  const markdown = fs.readFileSync(path.join(f.low.folder, card.filename), 'utf8')
  expect(markdown).toMatch(new RegExp(`### \\d{4}-\\d{2}-\\d{2}T[^\\n]+ — ${f.agent.id}\\n+Evidence: the paper supports the hypothesis\\.`))
  await expect(readHistory(f.low)).resolves.toStrictEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'card-assigned', actor: f.agent.id, card: f.card.id }),
    expect.objectContaining({ action: 'comment-added', actor: f.agent.id, card: f.card.id }),
    expect.objectContaining({ action: 'card-moved', actor: f.agent.id, card: f.card.id }),
  ]))
}, 20000)

// Requirement: REQ-011, REQ-012, REQ-024: When an agent that is not a participant calls board_move, the tool shall fail with the not-participant refusal as its result; when the agent then calls board_join, the host shall raise a pending, non-blocking join-request interrupt, and once the human accepts it through interrupt:respond, the agent's board_move shall succeed.
test('T-I-5.1.02 real Pi is refused as a non-participant, asks to join, and moves the card once the human accepts', async () => {
  const f = await fixture()
  await f.low.write(f.card.id, current => ({ ...current, assignee: f.agent.id }), { action: 'card-assigned', actor: human.id, card: f.card.id })
  const pi = await launch([step('board_move', { card: f.card.id, column: 'Done' }), step('board_join', { board: f.board, narrative: 'I can verify the evidence for this research.' }), step('board_move', { card: f.card.id, column: 'Done' })])

  const refused = await run(pi)
  expect(refused.isError).toBe(true)
  expect(refused.result).toMatchObject({ code: 'not-participant' })
  await expect(f.low.readCard(f.card.id)).resolves.toMatchObject({ status: 'to-do' })

  const joined = await run(pi)
  expect(joined.isError, JSON.stringify(joined.result)).toBe(false)
  expect(getInterruptStore().get(joined.result.interruptId)).toMatchObject({ state: 'pending', blocking: false, reason: 'join-request', actor: { id: f.agent.id } })

  await h.ipc.get(INTERRUPT_RESPOND)!({ sender: h.window.webContents }, { id: joined.result.interruptId, resolution: 'accept' })
  await flushBoardInterrupts()
  const moved = await run(pi)

  expect(moved.isError).toBe(false)
  expect(moved.result.card.status).toBe('done')
  await expect(readHistory(f.low)).resolves.toContainEqual(expect.objectContaining({ action: 'participant-added', actor: f.agent.id, via: 'join-accepted' }))
}, 20000)

// Requirement: REQ-056, REQ-006: When the agent calls board_read for one card through its tools, the result shall be that card with its comments, and no .seen read mark shall be written.
test('T-I-5B.1.01 real Pi reads one full card without streaming the board', async () => {
  const f = await fixture()
  await boardOps.comment(f.owner, f.store, { card: f.card.id, text: 'Detailed evidence for this card only.' })
  const pi = await launch([step('board_read', { card: f.card.id })])

  const { isError, result } = await run(pi)

  expect(isError).toBe(false)
  expect(result.card).toMatchObject({ id: f.card.id, title: 'Read the paper', comments: [expect.objectContaining({ text: 'Detailed evidence for this card only.' })] })
  expect(Object.keys(result).sort()).toStrictEqual(['board', 'card'])
  expect(fs.existsSync(path.join(f.low.folder, '.seen'))).toBe(false)
}, 20000)

// Requirement: REQ-049: When an agent that has acknowledged a board up to its own marker calls board_changes, the result shall hold only the events after that marker.
test('T-I-5B.3.02 real Pi board_changes uses its own acknowledged marker', async () => {
  const f = await fixture()
  await boardOps.invite(f.owner, f.store, { board: f.board, actor: f.agent.id })
  const caller = { actor: f.agent, sessionKey: f.agentSessionKey }
  const baseline = await boardOps.changes(caller, f.store, { board: f.board })
  await boardOps.seen(caller, f.store, { board: f.board, id: baseline.cursor })
  await boardOps.comment(f.owner, f.store, { card: f.card.id, text: 'Only the new comment' })
  const pi = await launch([step('board_changes', { board: f.board })])

  const { isError, result } = await run(pi)

  expect(isError).toBe(false)
  expect(result.events).toStrictEqual([expect.objectContaining({ action: 'comment-added', card: f.card.id })])
  expect(result.cards.map((card: { id: string }) => card.id)).toStrictEqual([f.card.id])
  expect(result.pending).toBe(0)
  expect(result.cursor).not.toBe(baseline.cursor)
}, 25000)

// Requirement: REQ-012: When an agent that already takes part in a board calls board_join, the join shall return already-participant.
test('T-I-5.1.04 refuses a join request from an agent that already takes part in the board', async () => {
  const f = await fixture()
  await boardOps.invite(f.owner, f.store, { board: f.board, actor: f.agent.id })
  const pi = await launch([step('board_join', { board: f.board, narrative: 'I want to help.' })])

  const { isError, result } = await run(pi)

  expect(isError).toBe(true)
  expect(result).toMatchObject({ code: 'already-participant' })
  expect(getInterruptStore().listPending().filter(record => record.actor.id === f.agent.id)).toStrictEqual([])
}, 20000)

// Requirement: REQ-012: When an agent calls board_join again while its join request for that board is pending, the join shall return the pending record's id and not create another.
test('T-I-5.1.05 returns the pending request when an agent asks to join the same board twice', async () => {
  const f = await fixture()
  const pi = await launch([step('board_join', { board: f.board, narrative: 'I can verify the evidence.' }), step('board_join', { board: f.board, narrative: 'Asking again.' })])

  const first = await run(pi)
  const second = await run(pi)

  expect(first.isError).toBe(false)
  expect(second).toStrictEqual({ isError: false, result: { interruptId: first.result.interruptId } })
  expect(getInterruptStore().listPending().filter(record => record.actor.id === f.agent.id).map(record => record.id)).toStrictEqual([first.result.interruptId])
}, 20000)
