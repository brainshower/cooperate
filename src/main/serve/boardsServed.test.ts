// The boards of a joined screen's workspace, served by the server's CoOperate
// (Remote Works Like Local, phase 23 sub-phase 4, REQ-001 AC2, AC4–AC6; Spec §7.2).
// Test Plan: remote-works-like-local §4.1.1
//
// T-U-23.4.01: the `boards` service with a hand-made board source: each of the six
// calls answers for the screen's own workspace (never an id the screen sends), a change
// from a screen not in control is refused and reaches nothing, reads still answer, and
// the change event goes to the screens of that workspace only.
// T-I-23.4.01: two screens' services (createScreenServices) on one folder, with the REAL
// control and the REAL board requests over a temporary folder (as boardService.test.ts):
// a card added from the screen in control reaches the other screen as an event and both
// read the same board; the screen in control and the agent on the server adding at once
// both land, in order, and both screens end equal; the watching screen's add is refused.
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.root }) }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn(), getActiveMainWindow: () => undefined, getWindow: () => undefined, sendToWindow: vi.fn() }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [], closeWindowPanel: vi.fn() }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => ({ list: () => [], listPending: () => [], create: (record: object) => ({ id: 'int-1', ...record }) }), flushBoardInterrupts: async () => {}, notifyParticipationResult: vi.fn() }))
vi.mock('../agents/workerResults', () => ({ hasWorkerRun: () => false }))
vi.mock('../actorStore', async original => {
  const actual = await original<typeof import('../actorStore')>()
  const { testTempFolder } = await import('../../test/testTempFolder')
  return { ...actual, actorStore: actual.createActorStore({ dir: path.join(testTempFolder(), 'boards-served-actors') }) }
})

import { createBoardsService, BOARD_READ_OPERATIONS, SERVE_BOARDS_EVENT, type ServedBoards } from './boardsServed'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { createWorkspaceControl } from '../workspaceModel/control'
import type { ServeEvent } from '../runtime/types'
import type { BoardStatePayload } from '../../shared/boardBridge'
import { makeTestTemp } from '../../test/testTempFolder'

const OWN = { id: 'ws-server', rootPath: '/home/sam/website-redesign' }

function source(): ServedBoards & { calls: Array<[string, ...unknown[]]>; emit(state: { workspaceId: string }): void } {
  const calls: Array<[string, ...unknown[]]> = []
  const listeners = new Set<(state: { workspaceId: string }) => void>()
  return {
    calls,
    emit: value => { for (const listener of listeners) listener(value) },
    state: async (workspaceId, boardId) => { calls.push(['state', workspaceId, boardId]); return { workspaceId } },
    operation: async (workspaceId, operation, args) => { calls.push(['operation', workspaceId, operation, args]); return { ok: true } },
    open: async (workspaceId, folder) => { calls.push(['open', workspaceId, folder]); return { boardId: 'brd_aaaaaa' } },
    detail: async (workspaceId, card) => { calls.push(['detail', workspaceId, card]); return { card: { id: card } } },
    readMarks: async (workspaceId, boardId) => { calls.push(['readMarks', workspaceId, boardId]); return {} },
    markRead: async (workspaceId, request) => { calls.push(['markRead', workspaceId, request]) },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

describe('T-U-23.4.01 the served board service', () => {
  it('answers each of the six calls for the screen\'s own workspace, whatever id the screen names, with its paths and chat ids put in the server\'s terms', async () => {
    const boards = source()
    const service = createBoardsService({ boards, here: async () => OWN, mayChange: () => true, screenFolder: '~/website-redesign' })
    await service.call('state', ['brd_aaaaaa'])
    await service.call('detail', ['crd_aaaaaa'])
    await service.call('readMarks', ['brd_aaaaaa'])
    await service.call('op', ['add', { workspaceId: 'ws-screen', board: 'brd_aaaaaa', title: 'Draft the homepage', assign: 'cate-agent:ws-screen:cate-direct:chat-1' }])
    await service.call('open', ['~/website-redesign/plans'])
    await service.call('markRead', [{ boardId: 'brd_aaaaaa', card: 'crd_aaaaaa', index: 0 }])
    expect(boards.calls).toStrictEqual([
      ['state', OWN.id, 'brd_aaaaaa'],
      ['detail', OWN.id, 'crd_aaaaaa'],
      ['readMarks', OWN.id, 'brd_aaaaaa'],
      ['operation', OWN.id, 'add', { workspaceId: OWN.id, board: 'brd_aaaaaa', title: 'Draft the homepage', assign: `cate-agent:${OWN.id}:cate-direct:chat-1` }],
      ['open', OWN.id, `${OWN.rootPath}/plans`],
      ['markRead', OWN.id, { boardId: 'brd_aaaaaa', card: 'crd_aaaaaa', index: 0 }],
    ])
  })

  it('refuses every change from a screen not in control, and nothing reaches the boards; reads still answer', async () => {
    const boards = source()
    const service = createBoardsService({ boards, here: async () => OWN, mayChange: () => false, screenFolder: OWN.rootPath })
    for (const [method, args] of [['op', ['add', { board: 'brd_aaaaaa', title: 'x' }]], ['op', ['next', { board: 'brd_aaaaaa' }]], ['open', ['/home/sam/website-redesign/plans']], ['markRead', [{ boardId: 'b', card: 'c', index: 0 }]]] as const) {
      await expect(service.call(method, [...args])).rejects.toMatchObject({ code: 'not-in-control' })
    }
    expect(boards.calls).toStrictEqual([])
    await service.call('state', [])
    for (const operation of BOARD_READ_OPERATIONS) await service.call('op', [operation, { board: 'brd_aaaaaa' }])
    expect(boards.calls.map(call => call[0])).toStrictEqual(['state', ...[...BOARD_READ_OPERATIONS].map(() => 'operation')])
  })

  it('refuses a method it doesn\'t know', async () => {
    const service = createBoardsService({ boards: source(), here: async () => OWN, mayChange: () => true, screenFolder: OWN.rootPath })
    await expect(service.call('deleteEverything', [])).rejects.toMatchObject({ code: 'unknown' })
  })

  it('sends the change event to the screens of the workspace only, and stops when the screen leaves', async () => {
    const boards = source()
    const mine: unknown[] = []
    const service = createBoardsService({ boards, here: async () => OWN, mayChange: () => true, screenFolder: OWN.rootPath })
    const stop = service.subscribe(value => mine.push(value))
    await Promise.resolve()
    boards.emit({ workspaceId: 'ws-other' })
    boards.emit({ workspaceId: OWN.id })
    expect(mine).toStrictEqual([{ workspaceId: OWN.id }])
    stop()
    boards.emit({ workspaceId: OWN.id })
    expect(mine).toHaveLength(1)
  })
})

describe('T-I-23.4.01 two screens on one folder, through the server\'s real boards', () => {
  const roots: string[] = []
  const workspaces: string[] = []
  afterEach(async () => {
    const { closeWorkspaceBoards } = await import('../boards/boardService')
    for (const id of workspaces.splice(0)) await closeWorkspaceBoards(id)
    for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
  })

  async function harness() {
    state.root = await fs.realpath(makeTestTemp('boards-served-'))
    roots.push(state.root)
    const workspaceId = path.basename(state.root)
    workspaces.push(workspaceId)
    const { actorStore } = await import('../actorStore')
    actorStore.initializeProcess('Sam')
    const requests = await import('../boards/boardRequests')
    const { subscribeBoardStates, runBoardOperation } = await import('../boards/boardService')
    const boards: ServedBoards = {
      state: (id, boardId) => requests.boardStateFor(id, boardId),
      operation: (id, operation, args) => requests.boardOperation(id, operation, args),
      open: (id, folder) => requests.boardOpen(id, folder),
      detail: (id, card) => requests.boardDetail(id, card),
      readMarks: (id, boardId) => requests.boardReadMarks(id, boardId),
      markRead: (id, request) => requests.boardMarkRead(id, request),
      subscribe: subscribeBoardStates,
    }
    const control = createWorkspaceControl({ serverShows: () => false, serverName: () => 'home-mac' })
    const deps = { chats: { callerForPanel: () => undefined }, control, boards, workspaceFor: async () => ({ id: workspaceId, rootPath: state.root }) } as unknown as ServedDeps
    let slot = 0
    const join = (screenId: string) => {
      const services = createScreenServices({ screenId, slot: ++slot, name: screenId, kind: 'computer', folder: state.root }, deps)
      const events: ServeEvent[] = []
      void services.subscribe(event => events.push(event))
      const call = async (method: string, args: unknown[]) => {
        const answer = await services.call('boards', method, args) as { ok: boolean; value?: unknown; error?: { code?: string } }
        if (!answer.ok) throw Object.assign(new Error('refused'), { code: answer.error?.code })
        return answer.value
      }
      const boardEvents = () => events.filter(event => event.channel === SERVE_BOARDS_EVENT).map(event => event.args[0] as BoardStatePayload)
      return { services, call, boardEvents }
    }
    const agent = actorStore.registerPi(workspaceId, 'agent', 'Planner')
    actorStore.bind(agent.id, agent.id)
    return { workspaceId, join, control, runBoardOperation, agent: { actor: agent, sessionKey: agent.id } }
  }

  const titles = (state: BoardStatePayload) => state.boards.flatMap(board => board.columns.flatMap(column => column.cards.map(card => card.title))).sort()
  const until = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 20)) }

  it('a card added from the screen in control reaches the other screen live, and both read the same board (AC2)', async () => {
    const h = await harness()
    const watching = h.join('laptop')
    const inControl = h.join('desktop')
    const created = await inControl.call('op', ['create', { name: 'Launch' }]) as { board: { id: string } }
    await inControl.call('op', ['add', { board: created.board.id, title: 'Draft the homepage' }])
    await until(() => watching.boardEvents().some(state => titles(state).includes('Draft the homepage')))
    const seen = watching.boardEvents().at(-1)!
    expect(seen.workspaceId).toBe(h.workspaceId)
    expect(titles(seen)).toStrictEqual(['Draft the homepage'])
    const [fromWatching, fromControl] = await Promise.all([watching.call('state', []), inControl.call('state', [])]) as BoardStatePayload[]
    expect(titles(fromWatching)).toStrictEqual(titles(fromControl))
  })

  it('the screen in control and the agent on the server change one board at once: both land, both screens end equal; the watching screen\'s change is refused (AC4, AC6)', async () => {
    const h = await harness()
    const watching = h.join('laptop')
    const inControl = h.join('desktop')
    const created = await inControl.call('op', ['create', { name: 'Launch' }]) as { board: { id: string } }
    const board = created.board.id
    // The agent takes part in the board, so it may add to it.
    await inControl.call('op', ['invite', { board, actor: h.agent.actor.id }])
    const results = await Promise.allSettled([
      inControl.call('op', ['add', { board, title: 'Screen card' }]),
      h.runBoardOperation(h.workspaceId, h.agent, 'add', { board, title: 'Agent card' }),
      inControl.call('op', ['add', { board, title: 'Second screen card' }]),
      watching.call('op', ['add', { board, title: 'Refused card' }]),
    ])
    expect(results.slice(0, 3).map(result => result.status === 'fulfilled' && (result.value as { ok?: unknown }).ok)).toStrictEqual([true, true, true])
    expect(results[3]).toMatchObject({ status: 'rejected', reason: { code: 'not-in-control' } })
    const [fromWatching, fromControl] = await Promise.all([watching.call('state', []), inControl.call('state', [])]) as BoardStatePayload[]
    expect(titles(fromControl)).toStrictEqual(['Agent card', 'Screen card', 'Second screen card'])
    expect(titles(fromWatching)).toStrictEqual(titles(fromControl))
  })
})
