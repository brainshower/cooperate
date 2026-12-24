import { afterEach, expect, vi, test } from 'vitest'
const mocks = vi.hoisted(() => ({ handle: vi.fn(), authorize: vi.fn(), restore: vi.fn(), broadcast: vi.fn(), state: vi.fn(() => ({ roots: [] })), subscribe: vi.fn(), panels: vi.fn(() => [] as Array<{workspaceId:string;panelId:string}>), attribution: vi.fn(), panelsChanged: vi.fn(), historyChanged: vi.fn(), locksChanged: vi.fn(), actors: vi.fn(() => [{ workspaceId: 'ws' }]) }))
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: mocks.authorize }))
vi.mock('../windowPanels', () => ({ getWindowPanels: mocks.panels, subscribeWindowPanels: mocks.panelsChanged }))
vi.mock('../ipc/panelAttribution', () => ({ readPanelAttribution: mocks.attribution }))
vi.mock('../locks/lockStore', () => ({ subscribeWorkspaceLocks: mocks.locksChanged }))
vi.mock('../panelWriteHistory', () => ({ subscribePanelHistory: mocks.historyChanged }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: mocks.broadcast }))
vi.mock('./teamStore', () => ({ teamStore: { state: mocks.state, subscribe: mocks.subscribe } }))
vi.mock('../actorStore', () => ({ actorStore: { listActors: mocks.actors } }))
vi.mock('../extensions/extensionHostReverse', () => ({ restoreWorkerHostAsHuman: mocks.restore }))
import { registerTeamHandlers } from './ipcTeams'
afterEach(() => vi.clearAllMocks())
test('T-U-5.2.03 authenticates snapshot reads and broadcasts actor changes per workspace', () => {
  registerTeamHandlers()
  const changed = mocks.subscribe.mock.calls[0][0]
  changed()
  expect(mocks.broadcast).toHaveBeenCalledWith('team:state', { workspaceId: 'ws', roots: [], panelAttributions: {} })
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'team:state')![1]
  const event = { sender: {} }
  expect(handler(event, 'ws')).toStrictEqual({ roots: [], panelAttributions: {} })
  expect(mocks.authorize).toHaveBeenCalledWith(event)
  expect(() => handler(event, '')).toThrow('Invalid workspace id')
  mocks.authorize.mockImplementationOnce(() => { throw new Error('Not a human window') })
  expect(() => handler(event, 'ws')).toThrow('Not a human window')
})

test('restores worker ownership only through an authenticated human window and validated request', async () => {
  registerTeamHandlers()
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'team:restoreWorkerPanel')![1]
  const event = { sender: {} }
  mocks.restore.mockReturnValue({ ok: true, changed: true, owner: 'human:owner' })
  await expect(handler(event, { workspaceId: 'ws', panelId: 'worker', parentActorId: 'parent' }))
    .resolves.toStrictEqual({ ok: true, changed: true, owner: 'human:owner' })
  expect(mocks.authorize).toHaveBeenCalledWith(event)
  expect(mocks.restore).toHaveBeenCalledWith('ws', 'worker', 'parent')
  mocks.restore.mockClear()
  for (const request of [undefined, {}, { workspaceId: '', panelId: 'worker' }, { workspaceId: 'ws', panelId: 42 }, { workspaceId: 'ws', panelId: 'worker', parentActorId: 42 }]) {
    await expect(handler(event, request)).rejects.toThrow('Invalid worker panel')
  }
  mocks.authorize.mockImplementationOnce(() => { throw new Error('Not a human window') })
  await expect(handler(event, { workspaceId: 'ws', panelId: 'worker' })).rejects.toThrow('Not a human window')
  expect(mocks.restore).not.toHaveBeenCalled()
})

test('T-I-008 / T-E-004: panel attribution and history changes push immediately without per-panel requests', () => {
  mocks.panels.mockReturnValue([{workspaceId:'ws',panelId:'p'}])
  mocks.attribution.mockReturnValue({ok:true,owner:'agent:a',actors:[],history:[]})
  registerTeamHandlers()
  const panelChanged = mocks.panelsChanged.mock.calls.at(-1)![0]
  panelChanged()
  expect(mocks.broadcast).toHaveBeenLastCalledWith('team:state', expect.objectContaining({panelAttributions:{p:expect.objectContaining({owner:'agent:a'})}}))
  mocks.attribution.mockReturnValue({ok:true,owner:'human',actors:[],history:[{action:'take-over'}]})
  mocks.historyChanged.mock.calls.at(-1)![0]('ws')
  expect(mocks.broadcast).toHaveBeenLastCalledWith('team:state', expect.objectContaining({panelAttributions:{p:expect.objectContaining({owner:'human',history:[{action:'take-over'}]})}}))
  mocks.panels.mockReturnValue([])
})

test('T-I-008 T-E-004 deduplicates unchanged panel reports and pushes lock-driven attribution immediately', () => {
  mocks.panels.mockReturnValue([{ workspaceId: 'ws', panelId: 'p' }])
  mocks.attribution.mockReturnValue({ ok: true, owner: null, actors: [], history: [] })
  const stop = registerTeamHandlers()
  const panelChanged = mocks.panelsChanged.mock.calls.at(-1)![0]
  panelChanged(); mocks.broadcast.mockClear()
  panelChanged()
  expect(mocks.broadcast).not.toHaveBeenCalled()
  mocks.attribution.mockReturnValue({ ok: true, owner: 'agent:a', actors: [], history: [] })
  mocks.locksChanged.mock.calls.at(-1)![0]('ws', [])
  expect(mocks.broadcast).toHaveBeenCalledExactlyOnceWith('team:state', expect.objectContaining({ panelAttributions: { p: expect.objectContaining({ owner: 'agent:a' }) } }))
  stop(); mocks.panels.mockReturnValue([])
})
