// @vitest-environment jsdom
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

const h = vi.hoisted(() => ({ zones: {} as Record<string, unknown>, canvases: {} as Record<string, Record<string, unknown>>, chats: [] as unknown[], coding: {} as Record<string, unknown>, boards: {} as Record<string, unknown>, boardFetch: vi.fn(), cached: new Set<string>() }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), debug: vi.fn() } }))
vi.mock('../workspace/dockRegistry', () => ({ getWorkspaceDockStore: (id: string) => h.zones[id] && ({ getState: () => ({ zones: h.zones[id] }) }) }))
vi.mock('../../stores/canvasStore', () => ({ peekCanvasStoreForPanel: (id: string) => h.canvases[id] && ({ getState: () => ({ nodes: h.canvases[id] }) }) }))
vi.mock('../../stores/appStore', async () => { const { create } = await import('zustand'); return { useAppStore: create(() => ({ selectedWorkspaceId: 'ws', workspaces: [] as unknown[] })) } })
vi.mock('../../stores/chatsStore', () => ({ useChatsStore: { getState: () => ({ loadChats: async () => {}, getChats: () => h.chats }) }, isPanelChat: (chat: { hostPanelId: string }, id: string) => chat.hostPanelId === id }))
vi.mock('../../../agent/renderer/codingStore', () => ({ useCodingStore: { getState: () => ({ panels: h.coding }) } }))
vi.mock('../../../agent/renderer/directChatSession', () => ({ directAgentKey: (id: string) => `key:${id}` }))
vi.mock('../../kanban/boardStore', () => ({ useBoardStore: { getState: () => ({ workspaces: h.boards }) }, subscribeToBoardState: (ws: string, on: { onReady: () => void }) => { h.boardFetch(ws); h.boards[ws] = {}; on.onReady(); return () => {} } }))
vi.mock('../../map/mapStore', () => ({ useMapStore: { getState: () => ({ workspaces: {} }) }, subscribeToMapState: (_: string, on: { onError: (e: unknown) => void }) => { on.onError(new Error('no map')); return () => {} } }))
vi.mock('../editor/modelCache', () => ({ getCachedModel: (path: string) => h.cached.has(path) ? {} : undefined }))
import { useAppStore } from '../../stores/appStore'
import { __resetLoadQueueForTest, QUIET_MS, noteInput, STILL_MS } from './loadQueue'
import { __resetReadAheadForTest, takeChatReadAhead, takeFileReadAhead } from './readAheadStore'
import { readPanelAhead, startReadAhead, unshownPanels } from './readAhead'
import type { PanelState } from '../../../shared/types'

const tabs = (panelIds: string[], activeIndex = 0) => ({ type: 'tabs', id: panelIds.join(), panelIds, activeIndex })
const zone = (position: string, layout: unknown = null, visible = true) => ({ position, visible, layout })
const node = (...ids: string[]) => ({ dockLayout: tabs(ids) })
const setPanels = (types: Record<string, string>, rootPath = '/root') => useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', rootPath, panels: Object.fromEntries(Object.entries(types).map(([id, type]) => [id, { id, type, ...(type === 'editor' ? { filePath: `/${id}.md` } : {}) }])) }] } as never)
const version = vi.fn(), load = vi.fn(), readFile = vi.fn(), create = vi.fn()
beforeEach(() => {
  vi.useFakeTimers(); __resetLoadQueueForTest(); __resetReadAheadForTest()
  for (const mock of [version, load, readFile, create, h.boardFetch]) mock.mockReset()
  version.mockResolvedValue({ bytes: 10, version: 'v' }); load.mockResolvedValue(['message']); readFile.mockImplementation(async path => `text of ${path}`)
  h.zones = {}; h.canvases = {}; h.chats = []; h.coding = {}; h.boards = {}; h.cached.clear(); document.body.innerHTML = ''
  window.electronAPI = { agentSessionVersion: version, agentLoadSessionMessages: load, fsReadFile: readFile, agentCreate: create } as never
})
afterEach(() => { __resetLoadQueueForTest(); vi.useRealTimers() })

const scene = () => {
  h.zones.ws = { center: zone('center', { type: 'split', children: [tabs(['A', 'B', 'loose']), tabs(['C'])] }), left: zone('left', tabs(['tucked']), false), right: zone('right'), bottom: zone('bottom') }
  h.canvases = { A: { n1: node('a1', 'a2') }, B: { n2: node('b1') }, C: { n3: node('c1') } }
  setPanels({ A: 'canvas', B: 'canvas', C: 'canvas', a1: 'editor', a2: 'editor', b1: 'editor', c1: 'editor', loose: 'editor', tucked: 'editor' })
  document.body.innerHTML = '<div data-panel-host="a1"></div>'
}

test('puts what is out of view on each showing canvas first, then hidden canvases and tabs; what is mounted is left out', () => {
  scene()
  expect(unshownPanels('ws').map(({ panelId, tier }) => `${panelId} ${tier}`)).toStrictEqual(['a2 open', 'c1 open', 'b1 hidden', 'loose hidden', 'tucked hidden'])
  expect(unshownPanels('another')).toStrictEqual([])
})

test('works with tabs only, and leaves the panels of other workspaces alone', async () => {
  h.zones.ws = { center: zone('center', tabs(['one', 'two'])), left: zone('left'), right: zone('right'), bottom: zone('bottom') }
  h.zones.other = { center: zone('center', tabs(['x', 'y'])), left: zone('left'), right: zone('right'), bottom: zone('bottom') }
  setPanels({ one: 'editor', two: 'editor' })
  useAppStore.setState(state => ({ workspaces: [...state.workspaces, { id: 'other', rootPath: '/other', panels: { x: { id: 'x', type: 'editor', filePath: '/x.md' }, y: { id: 'y', type: 'editor', filePath: '/y.md' } } }] }) as never)
  document.body.innerHTML = '<div data-panel-host="one"></div>'
  const stop = startReadAhead()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(readFile.mock.calls.map(([path]) => path)).toStrictEqual(['/two.md'])
  stop()
})

test('reads one after another, pauses while the user works, and skips what was selected or closed meanwhile', async () => {
  scene()
  const stop = startReadAhead()
  await vi.advanceTimersByTimeAsync(QUIET_MS)
  expect(readFile.mock.calls.map(([path]) => path)).toStrictEqual(['/a2.md'])
  await vi.advanceTimersByTimeAsync(QUIET_MS); noteInput()
  expect(readFile).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(STILL_MS - 1)
  expect(readFile).toHaveBeenCalledTimes(2)
  // B is selected; the loose tab is closed.
  document.body.innerHTML += '<div data-panel-host="b1"></div>'
  useAppStore.setState(state => ({ workspaces: state.workspaces.map(workspace => ({ ...workspace, panels: Object.fromEntries(Object.entries(workspace.panels).filter(([id]) => id !== 'loose')) })) }) as never)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(readFile.mock.calls.map(([path]) => path)).toStrictEqual(['/a2.md', '/c1.md', '/tucked.md'])
  expect(takeFileReadAhead('c1', '/c1.md')).toBe('text of /c1.md')
  stop()
})

test('one that cannot be read does not stop the others, and is not tried again', async () => {
  scene()
  readFile.mockImplementation(async path => { if (path === '/a2.md') throw new Error('unreadable'); return 'text' })
  const stop = startReadAhead()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(readFile.mock.calls.map(([path]) => path)).toStrictEqual(['/a2.md', '/c1.md', '/b1.md', '/loose.md', '/tucked.md'])
  stop()
})

test('stopped, it reads nothing more', async () => {
  scene(); startReadAhead()()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(readFile).not.toHaveBeenCalled()
})

const panel = (fields: Partial<PanelState>) => ({ id: 'p', title: '', isDirty: false, ...fields }) as PanelState
test('reads a chat without starting its agent, and not one already loaded or never saved', async () => {
  setPanels({ p: 'cateAgent' })
  h.chats = [{ id: 'c', hostPanelId: 'p', sessionFile: '/chat.jsonl' }]
  await readPanelAhead('ws', panel({ type: 'cateAgent' }))
  await expect(takeChatReadAhead('/chat.jsonl', 'ws')).resolves.toStrictEqual({ messages: ['message'] })
  expect(create).not.toHaveBeenCalled()
  load.mockClear()
  h.coding = { 'key:c': { transcriptLoaded: true } }; await readPanelAhead('ws', panel({ type: 'cateAgent' }))
  h.coding = { 'key:c': { sessionReady: true } }; await readPanelAhead('ws', panel({ type: 'cateAgent' }))
  h.coding = {}; h.chats = [{ id: 'c', hostPanelId: 'p', sessionFile: null }]; await readPanelAhead('ws', panel({ type: 'cateAgent' }))
  h.chats = []; await readPanelAhead('ws', panel({ type: 'cateAgent' }))
  expect(load).not.toHaveBeenCalled()
})

test('a remote chat too large for its connection waits until it is shown', async () => {
  setPanels({ p: 'cateAgent' }, 'cooperate-runtime://srv_1/root')
  h.chats = [{ id: 'c', hostPanelId: 'p', sessionFile: 'cooperate-runtime://srv_1/chat.jsonl' }]
  version.mockResolvedValue({ bytes: 9_000_000, version: 'v' }); await readPanelAhead('ws', panel({ type: 'cateAgent' }))
  expect(load).not.toHaveBeenCalled()
  version.mockResolvedValue({ bytes: 7_000_000, version: 'v' }); await readPanelAhead('ws', panel({ type: 'cateAgent' }))
  expect(load).toHaveBeenCalledTimes(1)
})

test('fetches a workspace\'s boards once; leaves running things, diffs and open files alone', async () => {
  setPanels({ p: 'kanban' })
  await readPanelAhead('ws', panel({ type: 'kanban', boardId: 'b1' })); await readPanelAhead('ws', panel({ type: 'kanban', boardId: 'b2' }))
  expect(h.boardFetch).toHaveBeenCalledTimes(1)
  h.cached.add('/open.md')
  for (const fields of [{ type: 'terminal' }, { type: 'browser' }, { type: 'extension' }, { type: 'artifact' }, { type: 'editor', filePath: '/d.md', diffMode: 'working' }, { type: 'editor', filePath: '/open.md' }, { type: 'document', filePath: '/v.mp4', documentType: 'video' }] as Partial<PanelState>[]) await readPanelAhead('ws', panel(fields))
  expect(readFile).not.toHaveBeenCalled(); expect(load).not.toHaveBeenCalled()
  await expect(readPanelAhead('ws', panel({ type: 'map', mapId: 'm' }))).rejects.toThrow('no map')
})
