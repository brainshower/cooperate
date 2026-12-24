// Test Plan: phase-5-multi-agent-research §4.1
import { beforeEach, expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(),
  caller: { actor: { id: 'human', kind: 'human', displayName: 'Human' }, sessionKey: 'human:process' },
  store: { workspaceId: 'ws' }, run: vi.fn(), load: vi.fn(), close: vi.fn(), lifecycle: vi.fn(), auth: vi.fn(),
  state: { workspaceId: 'ws', boards: [{ board: { id: 'brd_one' } }, { board: { id: 'brd_two' } }], actors: [], humanActorId: 'human' },
  picker: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, callback: (...args: any[]) => any) => h.handlers.set(channel, callback) }, dialog: { showOpenDialog: h.picker } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: h.auth, getInterruptStore: () => ({ list: () => [] }) }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/project' }), setWorkspaceBoardLifecycle: h.lifecycle }))
// A workspace here, never one joined to a server (joinedBoards.test.ts covers those).
vi.mock('../serve/joinedBoards', () => ({ servedBoards: () => null }))
vi.mock('../windowRegistry', () => ({ windowFromEvent: () => ({ id: 1 }) }))
vi.mock('./boardService', () => ({ boardState: () => structuredClone(h.state), getWorkspaceBoards: h.load,
  closeWorkspaceBoards: h.close, humanBoardCaller: () => h.caller, runBoardOperation: h.run }))
import { registerBoardHandlers } from './ipcBoards'
beforeEach(() => { vi.clearAllMocks(); h.handlers.clear(); h.auth.mockReturnValue('human:window:1'); h.load.mockResolvedValue(h.store); registerBoardHandlers() })
test('T-U-5.1.25 renderer mutations enter the same operation service with authenticated human identity', async () => {
  h.run.mockResolvedValue({ ok: true })
  const request = { workspaceId: 'ws', operation: 'comment', args: { card: 'crd_one', text: 'Finding' } }
  await expect(h.handlers.get('board:op')!({}, request)).resolves.toStrictEqual({ ok: true })
  expect(h.run).toHaveBeenCalledExactlyOnceWith('ws', h.caller, 'comment', request.args, { announceOpen: false, forDisplay: true })
  h.auth.mockImplementation(() => { throw new Error('Only a Cate window') })
  await expect(h.handlers.get('board:op')!({}, request)).rejects.toThrow('Only a Cate window')
  expect(h.run).toHaveBeenCalledTimes(1)
})
test('registers awaited board loading and teardown with workspace lifecycle', () => {
  expect(h.lifecycle).toHaveBeenCalledExactlyOnceWith({ load: h.load, close: h.close })
})
test('state returns all boards by default and an explicitly selected board without mutating the broadcast snapshot', async () => {
  expect((await h.handlers.get('board:state')!({}, { workspaceId: 'ws' })).boards).toHaveLength(2)
  expect((await h.handlers.get('board:state')!({}, { workspaceId: 'ws', boardId: 'brd_two' })).boards).toStrictEqual([{ board: { id: 'brd_two' } }])
  expect(h.state.boards).toHaveLength(2)
})
test('folder picker cancellation does not mutate boards; explicit folder uses the same open operation', async () => {
  h.picker.mockResolvedValue({ canceled: true, filePaths: [] })
  await expect(h.handlers.get('board:open')!({}, { workspaceId: 'ws' })).resolves.toBeNull()
  expect(h.run).not.toHaveBeenCalled()
  h.run.mockResolvedValue({ ok: true, board: { id: 'brd_one' } })
  await expect(h.handlers.get('board:open')!({}, { workspaceId: 'ws', path: 'docs/plan' })).resolves.toStrictEqual({ boardId: 'brd_one' })
  expect(h.run).toHaveBeenCalledWith('ws', h.caller, 'open', { path: 'docs/plan' }, { announceOpen: false, forDisplay: true })
})
