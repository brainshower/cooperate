import { beforeEach, expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), root: undefined as string | undefined }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, dialog: {},
  ipcMain: { handle: (channel: string, callback: (...args: any[]) => any) => h.handlers.set(channel, callback) } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: h.root }), setWorkspaceBoardLifecycle: vi.fn() }))
// A workspace here, never one joined to a server (joinedBoards.test.ts covers those).
vi.mock('../serve/joinedBoards', () => ({ servedBoards: () => null }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn(), windowFromEvent: () => ({ id: 1 }) }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [], closeWindowPanel: vi.fn() }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: () => 'human:window:1', getInterruptStore: () => ({ list: () => [] }), flushBoardInterrupts: async () => {} }))
vi.mock('../actorStore', async original => {
  const actual = await original<typeof import('../actorStore')>()
  return { ...actual, actorStore: actual.createActorStore({ dir: '/tmp/cate-board-thrown-actors' }) }
})
import { actorStore } from '../actorStore'
import { shownText } from '../../shared/i18n/messageError'
import { getWorkspaceBoards, runBoardOperation } from './boardService'
import { registerBoardHandlers } from './ipcBoards'

const caller = { actor: { id: 'agent:one', kind: 'agent', displayName: 'Agent' }, sessionKey: 'cate-agent:ws:panel' } as never
const TAG = '⟪msg:'
/** What Electron hands the renderer for a rejected invoke. */
const wire = (channel: string, error: Error) => `Error invoking remote method '${channel}': ${error}`
const rejection = (channel: string, request: object) => h.handlers.get(channel)!({}, request).then(() => { throw new Error('resolved') }, (error: Error) => error)
beforeEach(() => { h.handlers.clear(); h.root = undefined; actorStore.initializeProcess('Human'); registerBoardHandlers() })

test('a board state rejection a window shows carries its message key; shown, it reads as before', async () => {
  h.root = 'cooperate-runtime://remote/home/project'
  const before = "Error invoking remote method 'board:state': BoardError: Boards require a local workspace folder"
  const tagged = wire('board:state', await rejection('board:state', { workspaceId: 'ws', forDisplay: true }))
  expect(tagged).toContain(TAG)
  expect(shownText(tagged)).toBe(before)
  // A caller that does not say it shows the error gets exactly the old text.
  expect(wire('board:state', await rejection('board:state', { workspaceId: 'ws' }))).toBe(before)
  expect(wire('board:detail', await rejection('board:detail', { workspaceId: 'ws', card: 'crd_000000' }))).toBe("Error invoking remote method 'board:detail': BoardError: Boards require a local workspace folder")
})

test('the tag never reaches the CLI or an agent, even when they wait on the same failed load', async () => {
  const load = getWorkspaceBoards('ws').catch((error: Error) => error)
  const shown = rejection('board:state', { workspaceId: 'ws', forDisplay: true })
  const marks = rejection('board:read-marks', { workspaceId: 'ws', boardId: 'brd_000000' })
  const operation = runBoardOperation('ws', caller, 'list', {})
  expect((await shown).message).toContain(TAG)
  expect((await marks).message).toContain(TAG)
  await expect(operation).resolves.toStrictEqual({ ok: false, code: 'bad-args', message: 'Open a project folder before creating a board' })
  expect((await load as Error).message).toBe('Open a project folder before creating a board')
  await expect(runBoardOperation('ws', caller, 'list', {})).resolves.toStrictEqual({ ok: false, code: 'bad-args', message: 'Open a project folder before creating a board' })
})

test('a refused folder open is rethrown with the refusal\'s message key', async () => {
  const tagged = wire('board:open', await rejection('board:open', { workspaceId: 'ws', path: 'plans' }))
  expect(tagged).toContain(TAG)
  expect(shownText(tagged)).toBe("Error invoking remote method 'board:open': BoardError: Open a project folder before creating a board")
})

test('a guard message with no resource crosses untagged', async () => {
  expect((await rejection('board:state', { forDisplay: true })).message).toBe('A workspace id is required')
})
