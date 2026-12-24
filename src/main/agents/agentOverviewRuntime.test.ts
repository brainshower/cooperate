import { afterEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Actor, Chat, WindowPanelInfo } from '../../shared/types'

const fixture = vi.hoisted(() => ({
  rootPath: '/repo',
  watch: vi.fn(() => ({ on: vi.fn(), add: vi.fn(), unwatch: vi.fn(), close: vi.fn(async () => {}) })),
  listeners: new Map<string, () => void>(),
  removed: undefined as undefined | ((panel: any) => void),
  ended: undefined as undefined | ((actor: Actor) => void),
  recordClose: vi.fn(async () => {}),
  error: vi.fn(),
  warn: vi.fn(),
  actors: [] as Actor[],
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  broadcast: vi.fn(),
  remoteStat: vi.fn(),
  lifecycle: 'settled',
  loadChats: vi.fn(async (): Promise<Chat[]> => []),
  panels: [] as WindowPanelInfo[],
  sessions: [] as Array<{ actorId: string; panelId: string }>,
  terminalActors: new Map<string, { id: string }>(),
  userData: '/tmp/cate-overview-broadcast-test',
}))
vi.mock('chokidar', () => ({ watch: fixture.watch }))
vi.mock('./chatEventRecording', () => ({ recordClose: fixture.recordClose }))
const hydrate = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('./agentSkillHistoryRuntime', () => ({ hydrateAgentSkills: hydrate }))
vi.mock('./workerResults', () => ({ hasWorkerRun: () => false }))
vi.mock('../logger', () => ({ default: { error: fixture.error, warn: fixture.warn } }))
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => fixture.handlers.set(name, handler) },
  app: { getPath: () => fixture.userData },
}))
vi.mock('../actorStore', () => ({ actorStore: {
  subscribe: (fn: () => void) => { fixture.listeners.set('actors', fn); return () => { fixture.listeners.delete('actors') } },
  onActorEnded: (fn: (actor: Actor) => void) => { fixture.ended = fn; return () => {} },
  listActors: () => fixture.actors,
  getActor: (id: string) => fixture.actors.find(actor => actor.id === id),
} }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => ({ listAllPending: () => [], subscribe: (fn: () => void) => { fixture.listeners.set('interrupts', fn); return () => { fixture.listeners.delete('interrupts') } } }), humanWindowSessionKey: () => 'human:process' }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: fixture.broadcast }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => fixture.panels, subscribeWindowPanelRemoved: (fn: (panel: any) => void) => { fixture.removed = fn; return () => {} }, subscribeWindowPanels: (fn: () => void) => { fixture.listeners.set('panels', fn); return () => { fixture.listeners.delete('panels') } } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { subscribeLifecycle: (fn: () => void) => { fixture.listeners.set('lifecycle', fn); return () => { fixture.listeners.delete('lifecycle') } }, getLifecycle: () => ({ state: fixture.lifecycle }), panelCloseSessions: () => fixture.sessions } }))
vi.mock('./pauseStore', () => ({ pauseStore: { subscribe: (fn: () => void) => { fixture.listeners.set('pause', fn); return () => { fixture.listeners.delete('pause') } }, isPaused: () => false } }))
vi.mock('./actorWorking', () => ({ terminalActivity: () => 'idle', subscribeTerminalActivity: (fn: () => void) => { fixture.listeners.set('terminal', fn); return () => { fixture.listeners.delete('terminal') } } }))
vi.mock('./agentHistoryRuntime', () => ({ agentHistory: { get: () => ({ resources: [], files: [] }), closePanel: vi.fn(), setFailure: vi.fn(), reconcileResources: vi.fn(), subscribe: () => () => {} } }))
vi.mock('./costs', async original => { const actual = await original<typeof import('./costs')>(); return { ...actual, costs: actual.createCosts() } })
vi.mock('../projectChatsStore', () => ({ loadChats: fixture.loadChats, subscribeChats: (fn: () => void) => { fixture.listeners.set('chats', fn); return () => { fixture.listeners.delete('chats') } } }))
vi.mock('../runtime/runtimeManager', () => ({ resolveLocator: (locator: string) => ({ runtime: { file: { stat: fixture.remoteStat } }, path: locator.replace('cooperate-runtime://ssh-box', '') }) }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: fixture.rootPath }) }))
vi.mock('../ipc/terminal', () => ({ terminalActorForPanel: (workspaceId: string, panelId: string) => fixture.terminalActors.get(`${workspaceId}/${panelId}`) }))

import { agentActivity } from './agentActivity'
import { agentOverview, registerOverviewHandlers, prepareOverviewForQuit, setJoinedOverviewSource } from './agentOverviewRuntime'
import { runtimeDisposed, runtimeNotRegistered } from '../runtime/runtimeErrors'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
import { idDigest } from '../idDigest'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

afterEach(() => { fixture.rootPath = '/repo'; fixture.watch.mockClear(); fixture.lifecycle = 'settled'; fixture.actors = []; fixture.panels = []; fixture.sessions = []; fixture.terminalActors.clear(); fixture.handlers.clear(); fixture.broadcast.mockClear(); vi.useRealTimers() })

test('T-U-046 coalesces 50 actor changes into one workspace broadcast per coalesced producer burst', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  fixture.actors = [{ id: 'cate-agent:ws:lead', kind: 'agent', host: 'pi', workspaceId: 'ws', displayName: 'Lead', createdAt: '2026-01-01T00:00:00Z', goal: 'Initial' } as Actor]
  const dispose = registerOverviewHandlers()
  try {
    vi.advanceTimersByTime(100)
    expect(fixture.broadcast).toHaveBeenCalledExactlyOnceWith('agentOverview:changed', expect.objectContaining({ workspaceId: 'ws', overviews: [expect.objectContaining({ goal: 'Initial' })] }))
    fixture.broadcast.mockClear()
    for (let n = 1; n <= 50; n++) { fixture.actors[0].goal = `Revision ${n}`; fixture.listeners.get('actors')?.() }
    vi.advanceTimersByTime(99)
    expect(fixture.broadcast).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fixture.broadcast).toHaveBeenCalledExactlyOnceWith('agentOverview:changed', expect.objectContaining({ workspaceId: 'ws', overviews: [expect.objectContaining({ goal: 'Revision 50' })] }))
    vi.advanceTimersByTime(100)
    expect(fixture.broadcast).toHaveBeenCalledTimes(1)
  } finally { dispose() }
})

test('T-U-046 streaming activity does not rebroadcast an unchanged overview each tick', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-09-27T12:00:00Z'))
  const id = 'cate-agent:streaming:lead'
  fixture.lifecycle = 'working'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'streaming', displayName: 'Lead', createdAt: '2026-01-01' } as Actor]
  agentActivity.event(id, { type: 'agent_start' })
  const dispose = registerOverviewHandlers()
  try {
    for (let tick = 0; tick < 10; tick++) {
      agentActivity.event(id, { type: 'message_update', assistantMessageEvent: { type: 'text_delta' } })
      vi.advanceTimersByTime(100)
    }
    expect(fixture.broadcast).toHaveBeenCalledTimes(1)
    expect(agentOverview.get(id).lastActivityAt).toBeUndefined()
    vi.advanceTimersByTime(30 * 60_000)
    expect(fixture.broadcast).toHaveBeenCalledTimes(2)
    expect(agentOverview.get(id)).toMatchObject({ stalled: true, lastActivityAt: '2026-09-27T12:00:00.900Z' })
  } finally { dispose() }
})

test('T-U-044 T-U-117 finds a terminal agent\'s panel through the terminal actor lookup', () => {
  fixture.actors = [
    { id: 'cate-agent:ws:lead', kind: 'agent', host: 'pi', workspaceId: 'ws', displayName: 'Lead', createdAt: '2026-01-01T00:00:00Z' } as Actor,
    { id: 'agent:terminal:claude', kind: 'agent', host: 'terminal', workspaceId: 'ws', displayName: 'Claude', parentActorId: 'cate-agent:ws:lead', createdAt: '2026-01-02T00:00:00Z' } as Actor,
  ]
  // The terminal panel carries no workerIdentity or hostedActorIds: only the
  // terminal branch of the panel lookup can connect it to its actor.
  fixture.panels = [{ panelId: 'term-panel', workspaceId: 'ws', type: 'terminal' } as WindowPanelInfo]
  fixture.terminalActors.set('ws/term-panel', { id: 'agent:terminal:claude' })
  expect(agentOverview.get('agent:terminal:claude').actor).toMatchObject({ host: 'terminal', panelId: 'term-panel' })
  expect(agentOverview.get('cate-agent:ws:lead').subAgents).toStrictEqual([expect.objectContaining({ actor: expect.objectContaining({ id: 'agent:terminal:claude', panelId: 'term-panel' }), windowOpen: true })])
})

test('T-U-079 T-U-123 a closed worker reopens only while its saved session exists', async () => {
  const dir = makeTestTemp('reopen-')
  const sessionFile = path.join(dir, 'worker.jsonl')
  const parent = 'cate-agent:ws:lead'
  const child = 'cate-agent:ws:child'
  fixture.actors = [
    { id: parent, kind: 'agent', host: 'pi', workspaceId: 'ws', displayName: 'Lead', createdAt: '2026-01-01' } as Actor,
    { id: child, kind: 'agent', host: 'pi', workspaceId: 'ws', parentActorId: parent, displayName: 'Child', createdAt: '2026-01-01', endedAt: '2026-01-02' } as Actor,
  ]
  fixture.loadChats.mockResolvedValue([{ id: 'chat', sessionFile, workerIdentity: { actorId: child } } as Chat])
  const dispose = registerOverviewHandlers()
  try {
    await fixture.handlers.get('agentOverview:get')!({}, 'ws')
    expect(agentOverview.get(parent).subAgents[0].canReopen).toBe(false)
    await fs.writeFile(sessionFile, '{}')
    expect(agentOverview.get(parent).subAgents[0].canReopen).toBe(true)
    await fs.unlink(sessionFile)
    expect(agentOverview.get(parent).subAgents[0].canReopen).toBe(false)
  } finally { dispose(); fixture.loadChats.mockResolvedValue([]); await fs.rm(dir, { recursive: true, force: true }) }
})

test('T-U-079 T-U-123 checks remote sessions through the runtime and caches them between refreshes', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const parent = 'cate-agent:remote:lead'
  const child = 'cate-agent:remote:child'
  fixture.actors = [
    { id: parent, kind: 'agent', host: 'pi', workspaceId: 'remote', displayName: 'Lead', createdAt: '2026-01-01' } as Actor,
    { id: child, kind: 'agent', host: 'pi', workspaceId: 'remote', parentActorId: parent, displayName: 'Child', createdAt: '2026-01-01', endedAt: '2026-01-02' } as Actor,
  ]
  fixture.loadChats.mockResolvedValue([{ id: 'remote-chat', sessionFile: 'cooperate-runtime://ssh-box/work/worker.jsonl', workerIdentity: { actorId: child } } as Chat])
  fixture.remoteStat.mockResolvedValue({ isFile: true, isDirectory: false })
  const dispose = registerOverviewHandlers()
  try {
    await fixture.handlers.get('agentOverview:get')!({}, 'remote')
    expect(agentOverview.get(parent).subAgents[0].canReopen).toBe(true)
    expect(fixture.remoteStat).toHaveBeenCalledExactlyOnceWith('/work/worker.jsonl', { scopeId: 'remote' })
    vi.advanceTimersByTime(1000)
    expect(fixture.remoteStat).toHaveBeenCalledTimes(1)
    fixture.remoteStat.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    await fixture.handlers.get('agentOverview:get')!({}, 'remote')
    expect(agentOverview.get(parent).subAgents[0].canReopen).toBe(false)
    // RuntimeRpcClient transports only the message, not the Node error code.
    fixture.remoteStat.mockRejectedValue(new Error("ENOENT: no such file or directory, lstat '/work/worker.jsonl'"))
    await fixture.handlers.get('agentOverview:get')!({}, 'remote')
    expect(agentOverview.get(parent).subAgents[0].canReopen).toBe(false)
    fixture.remoteStat.mockRejectedValue(new Error('disconnected'))
    await fixture.handlers.get('agentOverview:get')!({}, 'remote')
    expect(agentOverview.get(parent).subAgents[0].canReopen).toBe(true)
  } finally { dispose(); fixture.loadChats.mockResolvedValue([]); fixture.remoteStat.mockReset() }
})

test('T-U-043 T-U-100 reloads complete history from actual runtime state files, omits live markers, and tolerates missing or corrupt files', async () => {
  fixture.userData = makeTestTemp('overview-history-')
  const id = 'cate-agent:ws:persisted'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'ws', displayName: 'Persisted', createdAt: '2026-01-01T00:00:00Z' } as Actor]
  vi.doUnmock('./agentHistoryRuntime')
  vi.resetModules()
  let first: typeof import('./agentHistoryRuntime') | undefined
  let second: typeof import('./agentHistoryRuntime') | undefined
  try {
    first = await import('./agentHistoryRuntime')
    const target = { key: 'panel:browser', panelId: 'browser', type: 'editor', filePath: '/work/source.md', name: 'Source', open: true }
    first.agentHistory.resource(id, target, 'read', { tool: 'browser_read' })()
    first.agentHistory.resource(id, { ...target, name: 'Renamed source' }, 'write', { tool: 'browser_open', detail: 'x'.repeat(90) })
    first.agentHistory.file(id, '/work/new.md', 'write', false, { tool: 'write' })()
    first.agentHistory.rename(id, '/work/new.md', '/work/renamed.md', { tool: 'bash', detail: 'mv new.md renamed.md' })
    first.agentHistory.file(id, '/work/renamed.md', 'delete', true, { tool: 'bash', detail: 'rm renamed.md' })()
    first.agentHistory.skill(id, { name: 'Research', path: '/work/.agents/skills/research/SKILL.md', lastAt: '2026-10-08T12:00:00.000Z' })
    first.agentHistory.closePanel('browser', { tool: 'panel_close' })
    expect(first.agentHistory.get(id).resources[0]).toMatchObject({ access: 'write', live: 'write', open: false, closedAt: expect.any(String) })
    await new Promise(resolve => setTimeout(resolve, 300))
    const dir = path.join(fixture.userData, 'agent-overview', 'ws')
    const persistedFile = path.join(dir, `${idDigest(id)}.json`)
    const disk = JSON.parse(await fs.readFile(persistedFile, 'utf8'))
    expect(JSON.stringify(disk)).not.toContain('"live"')
    disk.files.push({ path: `/work/${TEST_PROJECT_DIR}/workspace.json`, marker: 'edit', writeDeleted: false, lastAt: '', history: [] })
    await fs.writeFile(persistedFile, JSON.stringify(disk))
    vi.resetModules()
    second = await import('./agentHistoryRuntime')
    const restored = second.agentHistory.get(id)
    expect(restored).toStrictEqual({ ...disk, files: disk.files.slice(0, 1) })
    expect(restored.files).toHaveLength(1)
    expect(restored.skills).toStrictEqual([{ name: 'Research', path: '/work/.agents/skills/research/SKILL.md', lastAt: '2026-10-08T12:00:00.000Z' }])
    expect(restored.resources[0]).toMatchObject({ filePath: '/work/source.md', key: 'panel:browser', access: 'write', name: 'Renamed source', open: false, lastAt: expect.any(String), closedAt: expect.any(String), history: [expect.objectContaining({ kind: 'close' }), expect.objectContaining({ kind: 'write', via: { tool: 'browser_open', detail: 'x'.repeat(60) } }), expect.objectContaining({ kind: 'read' })] })
    expect(restored.files).toStrictEqual([expect.objectContaining({ path: '/work/renamed.md', marker: 'write', writeDeleted: true, renamedFrom: '/work/new.md', lastAt: expect.any(String), history: [expect.objectContaining({ kind: 'delete' }), expect.objectContaining({ kind: 'rename' }), expect.objectContaining({ kind: 'write' })] })])
    expect(second.agentHistory.get('cate-agent:ws:missing')).toStrictEqual({ resources: [], files: [], skills: [] })
    const corruptId = 'cate-agent:ws:corrupt'
    await fs.writeFile(path.join(dir, `${idDigest(corruptId)}.json`), '{ invalid json')
    expect(second.agentHistory.get(corruptId)).toStrictEqual({ resources: [], files: [], skills: [] })
    expect((await fs.readdir(dir)).some(name => name.startsWith(`${idDigest(corruptId)}.json.corrupt-`))).toBe(true)
  } finally {
    first?.flushAgentHistory()
    second?.flushAgentHistory()
    vi.doMock('./agentHistoryRuntime', () => ({ agentHistory: { get: () => ({ resources: [], files: [] }), closePanel: vi.fn(), setFailure: vi.fn(), reconcileResources: vi.fn(), subscribe: () => () => {} } }))
    await fs.rm(fixture.userData, { recursive: true, force: true })
  }
})


test('drains accepted close callbacks, skips quit closures, and stops refreshes', async () => {
  vi.useFakeTimers()
  const actor = { id: 'child', kind: 'agent', workspaceId: 'ws' } as Actor
  fixture.actors = [actor]
  let finish!: () => void
  fixture.recordClose.mockReset().mockReturnValue(new Promise(resolve => { finish = resolve }))
  const dispose = registerOverviewHandlers()
  fixture.removed!({ panelId: 'panel', workerIdentity: { actorId: actor.id } })
  // Start draining before the dynamic import's continuation has run.
  const drain = prepareOverviewForQuit(800)
  expect(prepareOverviewForQuit(800)).toBe(drain)
  fixture.removed!({ panelId: 'panel', workerIdentity: { actorId: actor.id } })
  fixture.ended!(actor)
  await vi.advanceTimersByTimeAsync(0)
  await vi.waitFor(() => expect(fixture.recordClose).toHaveBeenCalledTimes(1))
  let completed = false
  void drain.then(() => { completed = true })
  await vi.advanceTimersByTimeAsync(100)
  expect(completed).toBe(false)
  expect(fixture.broadcast).not.toHaveBeenCalled()
  finish()
  await expect(drain).resolves.toBe('complete')
  dispose()
})

test.each([runtimeDisposed(), runtimeNotRegistered('local'), new Error('disk full')].map(error => [error.message, error] as const))(
  'bounds actor-ended writes and handles late rejection: %s', async (message, error) => {
    expect(['Runtime disposed', 'No runtime registered for id "local"', 'disk full']).toContain(message)
    vi.useFakeTimers()
    fixture.error.mockClear(); fixture.warn.mockClear()
    const actor = { id: 'child', kind: 'agent', workspaceId: 'ws' } as Actor
    fixture.actors = [actor]
    let fail!: (error: Error) => void
    fixture.recordClose.mockReset().mockReturnValue(new Promise((_, reject) => { fail = reject }))
    const dispose = registerOverviewHandlers()
    fixture.ended!(actor)
    const drain = prepareOverviewForQuit(800)
    await vi.advanceTimersByTimeAsync(800)
    await expect(drain).resolves.toBe('timeout')
    expect(fixture.warn).toHaveBeenCalledOnce()
    fail(error)
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.error).toHaveBeenCalledTimes(message === 'disk full' ? 1 : 0)
    dispose()
  },
)


test('records ordinary closures and reports runtime failures before a drain timeout', async () => {
  const actor = { id: 'child', kind: 'agent', workspaceId: 'ws' } as Actor
  fixture.actors = [actor]
  fixture.error.mockClear()
  fixture.recordClose.mockReset().mockResolvedValue()
  const dispose = registerOverviewHandlers()
  try {
    fixture.removed!({ panelId: 'panel', workerIdentity: { actorId: actor.id } })
    await vi.waitFor(() => expect(fixture.recordClose).toHaveBeenCalledOnce())
    fixture.recordClose.mockRejectedValue(new Error('Runtime disposed'))
    fixture.ended!(actor)
    await expect(prepareOverviewForQuit(800)).resolves.toBe('complete')
    expect(fixture.error).toHaveBeenCalledOnce()
  } finally { dispose() }
})


test('exposes reopening for an ordinary local saved chat and removes it when the file disappears', async () => {
  const dir = makeTestTemp('native-reopen-')
  const sessionFile = path.join(dir, 'native.jsonl')
  const id = 'cate-agent:native-local:cate-direct:ordinary'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'native-local', displayName: 'Native', createdAt: '2026-01-01', endedAt: '2026-01-02' } as Actor]
  fixture.loadChats.mockResolvedValue([{ id: 'ordinary', sessionFile } as Chat])
  fixture.sessions = [{ actorId: id, panelId: 'cate-direct:ordinary' }]
  const dispose = registerOverviewHandlers()
  try {
    await fs.writeFile(sessionFile, '{}')
    await fixture.handlers.get('agentOverview:get')!({}, 'native-local')
    expect(agentOverview.get(id)).toMatchObject({ windowOpen: false, canReopen: true })
    expect(agentOverview.get(id).actor.panelId).toBeUndefined()
    await fs.unlink(sessionFile)
    expect(agentOverview.get(id)).toMatchObject({ windowOpen: false, canReopen: false, cannotReopenReason: expect.any(String) })
    // Windows get the code beside the English; the CLI and agent copy is the English alone.
    expect(agentOverview.workspace('native-local').find(item => item.actor.id === id)).toMatchObject({ canReopen: false, cannotReopenReason: 'No saved conversation is available', cannotReopenCode: 'noSavedConversation' })
    expect(agentOverview.get(id).cannotReopenReason).toBe('No saved conversation is available')
    expect(agentOverview.get(id)).not.toHaveProperty('cannotReopenCode')
  } finally { dispose(); fixture.loadChats.mockResolvedValue([]); await fs.rm(dir, { recursive: true, force: true }) }
})

test('reads no saved conversation to list the agents; one is read when its agent\'s skills are asked for', async () => {
  const id = 'cate-agent:lazy:cate-direct:ordinary', sessionFile = 'cooperate-runtime://ssh-box/work/native.jsonl'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'lazy', displayName: 'Native', createdAt: '2026-01-01' } as Actor]
  fixture.loadChats.mockResolvedValue([{ id: 'ordinary', sessionFile }, { id: 'unsaved' }] as Chat[])
  fixture.remoteStat.mockResolvedValue({ isFile: true })
  hydrate.mockClear()
  const dispose = registerOverviewHandlers()
  try {
    await fixture.handlers.get('agentOverview:get')!({}, 'lazy')
    expect(hydrate).not.toHaveBeenCalled()
    await fixture.handlers.get('agentOverview:skills')!({}, 'lazy', id)
    expect(hydrate.mock.calls).toStrictEqual([[id, sessionFile, { scopeId: 'lazy' }]])
    await fixture.handlers.get('agentOverview:skills')!({}, 'lazy', 'cate-agent:lazy:cate-direct:unsaved')
    await fixture.handlers.get('agentOverview:skills')!({}, 'elsewhere', id)
    expect(hydrate).toHaveBeenCalledTimes(1)
  } finally { dispose(); fixture.loadChats.mockResolvedValue([]); fixture.remoteStat.mockReset() }
})

test('T-U-23.4.33 a joined workspace\'s skills are asked of its server; this computer reads no conversation for them', async () => {
  const id = 'cate-agent:joined:cate-direct:ordinary', sessionFile = '/repo/.cooperate/sessions/ordinary.jsonl'
  fixture.actors = [id, 'cate-agent:local:cate-direct:ordinary'].map(actorId => ({ id: actorId, kind: 'agent', host: 'pi', workspaceId: actorId.split(':')[1], displayName: 'Native', createdAt: '2026-01-01' } as Actor))
  // This computer happens to hold a saved chat of the same name: it must not be read (REQ-039 AC1).
  fixture.loadChats.mockResolvedValue([{ id: 'ordinary', sessionFile }] as Chat[])
  hydrate.mockClear()
  const asked: Array<[string, string]> = []
  setJoinedOverviewSource({
    joined: workspaceId => workspaceId === 'joined',
    snapshot: async workspaceId => ({ workspaceId, overviews: [] }),
    skills: async (workspaceId, actorId) => { asked.push([workspaceId, actorId]) },
  })
  const dispose = registerOverviewHandlers()
  try {
    await fixture.handlers.get('agentOverview:skills')!({}, 'joined', id)
    expect(asked).toStrictEqual([['joined', id]])
    expect(hydrate).not.toHaveBeenCalled()
    // A local workspace beside it still reads its own conversation.
    await fixture.handlers.get('agentOverview:skills')!({}, 'local', 'cate-agent:local:cate-direct:ordinary')
    expect(hydrate.mock.calls).toStrictEqual([['cate-agent:local:cate-direct:ordinary', sessionFile, { scopeId: 'local' }]])
    expect(asked).toHaveLength(1)
  } finally { dispose(); setJoinedOverviewSource(null); fixture.loadChats.mockResolvedValue([]) }
})

test('T-U-23.4.33 a server older than the skills feature: nothing is read here or there', async () => {
  const id = 'cate-agent:joined:cate-direct:ordinary'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'joined', displayName: 'Native', createdAt: '2026-01-01' } as Actor]
  fixture.loadChats.mockResolvedValue([{ id: 'ordinary', sessionFile: '/repo/s.jsonl' }] as Chat[])
  hydrate.mockClear()
  setJoinedOverviewSource({ joined: () => true, snapshot: async workspaceId => ({ workspaceId, overviews: [] }) })
  const dispose = registerOverviewHandlers()
  try {
    await expect(fixture.handlers.get('agentOverview:skills')!({}, 'joined', id)).resolves.toBeUndefined()
    expect(hydrate).not.toHaveBeenCalled()
  } finally { dispose(); setJoinedOverviewSource(null); fixture.loadChats.mockResolvedValue([]) }
})

test('checks ordinary remote saved chats and retains availability when the runtime disconnects', async () => {
  const id = 'cate-agent:native-remote:cate-direct:ordinary'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'native-remote', displayName: 'Native', createdAt: '2026-01-01', endedAt: '2026-01-02' } as Actor]
  fixture.loadChats.mockResolvedValue([{ id: 'ordinary', sessionFile: 'cooperate-runtime://ssh-box/work/native.jsonl' } as Chat])
  fixture.remoteStat.mockResolvedValue({ isFile: false })
  const dispose = registerOverviewHandlers()
  try {
    await fixture.handlers.get('agentOverview:get')!({}, 'native-remote')
    expect(agentOverview.get(id)).toMatchObject({ windowOpen: false, canReopen: false })
    fixture.remoteStat.mockResolvedValue({ isFile: true })
    await fixture.handlers.get('agentOverview:get')!({}, 'native-remote')
    expect(agentOverview.get(id).canReopen).toBe(true)
    fixture.remoteStat.mockRejectedValue(new Error('disconnected'))
    await fixture.handlers.get('agentOverview:get')!({}, 'native-remote')
    expect(agentOverview.get(id).canReopen).toBe(true)
    fixture.remoteStat.mockRejectedValue(new Error('ENOENT: missing native session'))
    await fixture.handlers.get('agentOverview:get')!({}, 'native-remote')
    expect(agentOverview.get(id).canReopen).toBe(false)
  } finally { dispose(); fixture.loadChats.mockResolvedValue([]); fixture.remoteStat.mockReset() }
})

test('ignores a reused physical session hint and follows authoritative actor ownership', () => {
  const id = 'cate-agent:ownership:cate-direct:old'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'ownership', displayName: 'Old', createdAt: '2026-01-01' } as Actor]
  fixture.sessions = [{ actorId: id, panelId: 'reused' }]
  fixture.panels = [{ panelId: 'reused', workspaceId: 'ownership', type: 'cateAgent', hostedActorIds: ['other-actor'] } as WindowPanelInfo]
  expect(agentOverview.get(id).actor.panelId).toBeUndefined()
  expect(agentOverview.get(id).windowOpen).toBe(false)
  fixture.panels.push({ panelId: 'actual', workspaceId: 'ownership', type: 'cateAgent', hostedActorIds: [id] } as WindowPanelInfo)
  expect(agentOverview.get(id)).toMatchObject({ actor: { panelId: 'actual' }, windowOpen: true, canReopen: false })
})


test('does no overview work or chat polling for an idle workspace, and stops on quit', async () => {
  vi.useFakeTimers()
  fixture.actors = [{ id: 'cate-agent:quiet:lead', kind: 'agent', host: 'pi', workspaceId: 'quiet', displayName: 'Lead', createdAt: '2026-01-01' } as Actor]
  const dispose = registerOverviewHandlers()
  const pass = vi.spyOn(agentOverview, 'workspace')
  try {
    await vi.advanceTimersByTimeAsync(500)
    pass.mockClear(); fixture.loadChats.mockClear()
    await vi.advanceTimersByTimeAsync(30000)
    expect(pass).not.toHaveBeenCalled()
    expect(fixture.loadChats).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    for (const source of ['actors', 'interrupts', 'lifecycle', 'terminal', 'pause', 'panels']) {
      fixture.listeners.get(source)!()
      await vi.advanceTimersByTimeAsync(100)
      expect(pass).toHaveBeenCalledTimes(1)
      pass.mockClear()
    }
    await prepareOverviewForQuit(100)
    expect(fixture.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally { pass.mockRestore(); dispose() }
})

test('refreshes chats on writes, including a write during an in-flight refresh', async () => {
  vi.useFakeTimers()
  const id = 'cate-agent:chat-race:cate-direct:ordinary'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'chat-race', displayName: 'Saved', createdAt: '2026-01-01', endedAt: '2026-01-02' } as Actor]
  let finish!: (chats: Chat[]) => void
  fixture.loadChats.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  fixture.loadChats.mockResolvedValue([{ id: 'ordinary', sessionFile: 'cooperate-runtime://ssh-box/work/saved.jsonl' } as Chat])
  fixture.remoteStat.mockResolvedValue({ isFile: true })
  const dispose = registerOverviewHandlers()
  try {
    const get = fixture.handlers.get('agentOverview:get')!({}, 'chat-race')
    ;(fixture.listeners.get('chats') as (root: string) => void)('/repo')
    finish([])
    await get
    expect(agentOverview.get(id).canReopen).toBe(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(fixture.broadcast).toHaveBeenCalledWith('agentOverview:changed', expect.objectContaining({ overviews: [expect.objectContaining({ canReopen: true })] }))
  } finally { dispose(); fixture.loadChats.mockResolvedValue([]); fixture.remoteStat.mockReset() }
})

test('an asynchronous chat refresh cannot restart work after quit', async () => {
  vi.useFakeTimers()
  fixture.actors = [{ id: 'cate-agent:quit-race:lead', kind: 'agent', host: 'pi', workspaceId: 'quit-race', displayName: 'Lead', createdAt: '2026-01-01' } as Actor]
  let finish!: (chats: Chat[]) => void
  fixture.loadChats.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const dispose = registerOverviewHandlers()
  try {
    const get = fixture.handlers.get('agentOverview:get')!({}, 'quit-race')
    await prepareOverviewForQuit(100)
    finish([])
    await get
    await vi.advanceTimersByTimeAsync(30000)
    expect(vi.getTimerCount()).toBe(0)
    expect(fixture.broadcast).not.toHaveBeenCalled()
  } finally { dispose(); fixture.loadChats.mockResolvedValue([]) }
})


test('moves chat watchers to a new workspace root and discards the old root refresh', async () => {
  vi.useFakeTimers()
  const id = 'cate-agent:root-switch:cate-direct:ordinary'
  fixture.actors = [{ id, kind: 'agent', host: 'pi', workspaceId: 'root-switch', displayName: 'Saved', createdAt: '2026-01-01', endedAt: '2026-01-02' } as Actor]
  let finish!: (chats: Chat[]) => void
  fixture.loadChats.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  fixture.loadChats.mockResolvedValue([])
  const dispose = registerOverviewHandlers()
  try {
    const old = fixture.handlers.get('agentOverview:get')!({}, 'root-switch')
    fixture.rootPath = '/new-root'
    const next = fixture.handlers.get('agentOverview:get')!({}, 'root-switch')
    finish([{ id: 'ordinary', sessionFile: 'cooperate-runtime://ssh-box/old.jsonl' } as Chat])
    await Promise.all([old, next])
    expect(fixture.watch).toHaveBeenCalledWith(`/new-root/${TEST_PROJECT_DIR}/chats.json`, { ignoreInitial: true })
    expect(fixture.watch.mock.results[0].value.close).toHaveBeenCalled()
    expect(fixture.loadChats).toHaveBeenLastCalledWith('/new-root')
    expect(agentOverview.get(id).canReopen).toBe(false)
  } finally { dispose() }
})
