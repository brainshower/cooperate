import fs from 'node:fs/promises'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({ root: '', panels: [] as Array<{ workspaceId: string; panelId: string; ownerWindowId: number }>, authority: undefined as import('../interrupts/interruptStore').InterruptStore | undefined, send: vi.fn(), handlers: new Map<string, (...args: any[]) => any>(), broadcast: vi.fn(), auth: vi.fn(), lifecycle: vi.fn(), picker: vi.fn(), actor: { id: 'human:matt', kind: 'human', displayName: 'Matt', color: '#fff' } }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => h.handlers.set(name, handler) }, dialog: { showOpenDialog: h.picker } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: h.auth, getInterruptStore: () => h.authority }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: h.root }), setWorkspaceMapLifecycle: h.lifecycle }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: h.broadcast, getActiveMainWindow: () => ({ id: 7, webContents: { id: 70 } }), sendToWindow: h.send, getWindow: (id: number) => ({ id, webContents: { id: id * 10 } }), windowFromEvent: () => ({ id: 1 }) }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => h.panels }))
// With no window showing the workspace, the map goes into the layout the server app holds (recorded here).
const placed = vi.hoisted(() => [] as Array<[string, unknown]>)
vi.mock('../workspaceModel/windowless', () => ({ openViewerWithoutWindow: async (workspaceId: string, viewer: unknown) => { placed.push([workspaceId, viewer]); return { panelId: 'placed', alreadyOpen: false } } }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: (session: string) => session.startsWith('cate-agent:') ? { ...h.actor, id: 'agent:pi:writer', kind: 'agent' } : h.actor, listActors: () => [h.actor], getActor: (id: string) => id === h.actor.id ? h.actor : { ...h.actor, id, kind: 'agent', displayName: 'Writer' } } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { registerMapHandlers } from './ipcMaps'
import { resetAgentDrawingForTests, windowChangeOrigin } from '../workspaceModel/agentDrawing'
import { mapOps } from './mapOps'
import { createInterruptStore } from '../interrupts/interruptStore'
import { closeAllWorkspaceMaps, flushMapInterrupts, closeWorkspaceMaps, getWorkspaceMaps, humanMapCaller, mapState, runMapOperation } from './mapService'
import * as ordering from '../nodes/ordering'
import { makeTestTemp } from '../../test/testTempFolder'
let mapId = ''
beforeEach(async () => {
  vi.clearAllMocks(); h.panels = []; h.handlers.clear(); h.auth.mockReturnValue('human:window:1')
  h.root = makeTestTemp('map-ipc-'); h.authority = createInterruptStore({ userData: h.root }); registerMapHandlers()
  const created = await runMapOperation('ws', humanMapCaller(), 'create', { name: 'First' })
  if (!created.ok || !('map' in created) || !created.map) throw new Error('fixture create failed')
  mapId = created.map.id
})
afterEach(async () => { vi.restoreAllMocks(); resetAgentDrawingForTests(); await closeWorkspaceMaps('ws'); h.authority?.dispose(); await fs.rm(h.root, { recursive: true, force: true }) })
test('dismisses only the displayed map changes and keeps them out of later handoffs', async () => {
  const human = humanMapCaller()
  const agent = { actor: { id: 'agent:pi:writer', kind: 'agent' as const, displayName: 'Writer' }, sessionKey: 'cate-agent:ws:writer' }
  const store = await getWorkspaceMaps('ws')
  const handoff = {
    actor: () => ({ id: agent.actor.id, kind: 'agent' }),
    spawn: vi.fn(async () => agent.actor.id),
    wakeActor: vi.fn<(id: string, text: string) => Promise<void>>(async () => {}),
  }
  store.handoff = handoff
  await mapOps.invite(human, store, { map: mapId, actor: agent.actor.id })
  const kept = (await mapOps.add(human, store, { map: mapId, parent: null, title: 'Keep this', body: 'Saved edit' })).node!
  const snapshot = async () => (await mapState(await getWorkspaceMaps('ws'), mapId)).maps[mapId]
  const displayed = (await snapshot()).handoff!.outgoing!.cursor
  const newer = (await mapOps.add(human, store, { map: mapId, parent: null, title: 'Newer edit' })).node!
  await mapOps.comment(agent, store, { map: mapId, id: kept.id, text: 'Agent reply' })
  const dismiss = (cursor: string) => h.handlers.get('map:dismiss-handoff')!({}, { workspaceId: 'ws', mapId, cursor })
  h.broadcast.mockClear()
  await Promise.all([dismiss(displayed), dismiss(displayed)])
  expect(h.auth).toHaveBeenCalledWith({})
  await vi.waitFor(() => expect(h.broadcast).toHaveBeenCalledWith('map:state', expect.objectContaining({
    maps: { [mapId]: expect.objectContaining({ handoff: expect.objectContaining({ outgoing: expect.objectContaining({ count: 1 }) }) }) },
  })))
  const pending = await snapshot()
  expect(pending.history.filter(event => event.action === 'handoff-dismissed')).toHaveLength(1)
  expect(pending.handoff?.outgoing?.items.map(item => item.id)).toStrictEqual([newer.id])
  expect(pending.handoff?.incoming?.items.map(item => item.id)).toStrictEqual([kept.id])
  await expect(dismiss(pending.handoff!.incoming!.cursor)).rejects.toThrow()
  await dismiss(pending.handoff!.outgoing!.cursor)
  expect(handoff.spawn).not.toHaveBeenCalled()
  expect(handoff.wakeActor).not.toHaveBeenCalled()

  await closeWorkspaceMaps('ws')
  const reopened = await getWorkspaceMaps('ws')
  reopened.handoff = handoff
  const saved = await snapshot()
  expect(saved.handoff?.outgoing).toBeUndefined()
  expect(saved.handoff?.incoming?.count).toBe(1)
  expect(saved.nodes).toStrictEqual(expect.arrayContaining([expect.objectContaining({ id: kept.id, description: 'Saved edit' }), expect.objectContaining({ id: newer.id })]))
  expect(saved.history).toContainEqual(expect.objectContaining({ action: 'node-created', node: kept.id }))

  const fresh = (await mapOps.add(human, reopened, { map: mapId, parent: null, title: 'Send this' })).node!
  expect((await snapshot()).handoff?.outgoing?.count).toBe(1)
  await expect(mapOps.release(human, reopened, { map: mapId, to: agent.actor.id })).resolves.toMatchObject({ released: 1 })
  expect(handoff.wakeActor).toHaveBeenCalledExactlyOnceWith(agent.actor.id, expect.stringContaining(fresh.id))
  expect(handoff.wakeActor.mock.calls[0][1]).not.toContain(kept.id)
  const delta = await mapOps.changes(agent, reopened, { map: mapId })
  expect(delta.events.filter(event => event.actor === human.actor.id).map(event => event.node)).toStrictEqual([fresh.id])
  expect((await mapOps.changes(agent, reopened, { map: mapId, since: displayed })).events.map(event => event.node)).not.toContain(newer.id)
})
test('records an authorized map before execution and excludes owner-only refusals', async () => {
  const seen = vi.fn()
  await expect(runMapOperation('ws', humanMapCaller(), 'show', { map: mapId }, { recordAccess: seen })).resolves.toMatchObject({ ok: true, map: { id: mapId } })
  expect(seen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: mapId, name: 'First' }))
  seen.mockClear()
  const agent = { actor: { id: 'agent:pi:writer', kind: 'agent' as const, displayName: 'Writer' }, sessionKey: 'cate-agent:ws:writer' }
  await expect(runMapOperation('ws', agent, 'settings', { map: mapId, visibility: 'workspace' }, { recordAccess: seen })).resolves.toMatchObject({ ok: false, code: 'not-participant' })
  expect(seen).not.toHaveBeenCalled()
  await expect(runMapOperation('ws', humanMapCaller(), 'archiveMap', { map: mapId })).resolves.toMatchObject({ ok: true })
  await expect(runMapOperation('ws', humanMapCaller(), 'settings', { map: mapId, unarchive: true }, { recordAccess: seen })).resolves.toMatchObject({ ok: true })
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({ id: mapId }))
})
test('T-U-036 an owner-only refusal that reaches the gate records no map access', async () => {
  // Workspace-visible, so mapFor resolves the map for a non-owner agent and
  // the refusal comes from gate(), not from an unresolved reference.
  await expect(runMapOperation('ws', humanMapCaller(), 'settings', { map: mapId, visibility: 'workspace' })).resolves.toMatchObject({ ok: true })
  const agent = { actor: { id: 'agent:pi:reader', kind: 'agent' as const, displayName: 'Reader' }, sessionKey: 'cate-agent:ws:reader' }
  const seen = vi.fn()
  const refused = await runMapOperation('ws', agent, 'settings', { map: mapId, visibility: 'private' }, { recordAccess: seen })
  expect(refused).toMatchObject({ ok: false })
  expect((refused as { code?: string }).code).not.toBe('no-such-map')
  expect(seen).not.toHaveBeenCalled()
})
test('keeps implicit workspace-visible map reads available to a nonparticipant when recording', async () => {
  await expect(runMapOperation('ws', humanMapCaller(), 'settings', { map: mapId, visibility: 'workspace' })).resolves.toMatchObject({ ok: true })
  const agent = { actor: { id: 'agent:pi:reader', kind: 'agent' as const, displayName: 'Reader' }, sessionKey: 'cate-agent:ws:reader' }
  const ordinary = await runMapOperation('ws', agent, 'show', {})
  const seen = vi.fn()
  const recorded = await runMapOperation('ws', agent, 'show', {}, { recordAccess: seen })
  expect(recorded).toStrictEqual(ordinary)
  expect(seen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: mapId }))
  await expect(runMapOperation('ws', agent, 'search', { query: 'miss' }, { recordAccess: seen })).resolves.toMatchObject({ ok: true })
})
test('private map reads stay denied while joining is pending or declined and succeed only after approval', async () => {
  const agent = { actor: { id: 'agent:pi:reader', kind: 'agent' as const, displayName: 'Reader' }, sessionKey: 'cate-agent:ws:reader' }
  const seen = vi.fn()
  const denied = { ok: false, code: 'not-participant', message: `Map "First" (${mapId}) is private; request access with map_join (CLI: cooperate map join) and provide a narrative. Access requires human approval.` }
  for (const reference of [mapId, 'First']) {
    for (const operation of ['read', 'history', 'changes'] as const) {
      await expect(runMapOperation('ws', agent, operation, { map: reference })).resolves.toStrictEqual(denied)
      await expect(runMapOperation('ws', agent, operation, { map: reference }, { recordAccess: seen })).resolves.toStrictEqual(denied)
    }
    await expect(runMapOperation('ws', agent, 'add', { map: reference, parent: null, title: 'Denied' }, { recordAccess: seen })).resolves.toStrictEqual(denied)
  }
  expect(h.authority!.listPending()).toStrictEqual([])
  const request = () => runMapOperation('ws', agent, 'join', { map: mapId, narrative: 'Contribute evidence' })
  await request()
  const declined = h.authority!.listPending()[0]
  await expect(runMapOperation('ws', agent, 'read', { map: mapId }, { recordAccess: seen })).resolves.toStrictEqual(denied)
  h.authority!.resolve(declined.id, 'decline', { answeredBy: 'human:window:1' }); await flushMapInterrupts()
  await expect(runMapOperation('ws', agent, 'read', { map: mapId }, { recordAccess: seen })).resolves.toStrictEqual(denied)
  expect(seen).not.toHaveBeenCalled()
  await request()
  const accepted = h.authority!.listPending()[0]
  await expect(request()).resolves.toMatchObject({ interruptId: accepted.id, existing: true })
  h.authority!.resolve(accepted.id, 'accept', { answeredBy: 'human:window:1' }); await flushMapInterrupts()
  await expect(runMapOperation('ws', agent, 'read', { map: mapId }, { recordAccess: seen })).resolves.toMatchObject({ ok: true, map: { id: mapId } })
  expect(seen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: mapId }))
})
test('T-U-5B.2.87 every actual map channel authenticates the window before reading or writing', async () => {
  expect([...h.handlers.keys()].sort()).toStrictEqual(['map:dismiss-handoff', 'map:mark-read', 'map:op', 'map:open', 'map:read-marks', 'map:state'])
  h.auth.mockImplementation(() => { throw new Error('Only a Cate window') })
  const before = await fs.readdir(h.root)
  for (const handler of h.handlers.values()) await expect(handler({}, { workspaceId: 'ws', mapId, operation: 'create', args: { name: 'Spoof' } })).rejects.toThrow('Only a Cate window')
  expect(h.auth).toHaveBeenCalledTimes(6)
  await expect(fs.readdir(h.root)).resolves.toStrictEqual(before)
})
test('T-U-5B.2.88 changes broadcast only the changed map with full body, history and global actors; marks refresh without history; lifecycle reopens', async () => {
  expect(h.broadcast).toHaveBeenCalledTimes(1) // initial create publishes once
  h.broadcast.mockClear()
  await runMapOperation('ws', humanMapCaller(), 'create', { name: 'Other' })
  expect(h.broadcast).toHaveBeenCalledTimes(1)
  const folder = (await getWorkspaceMaps('ws')).resolveMap(mapId).folder
  h.broadcast.mockClear()
  await runMapOperation('ws', humanMapCaller(), 'open', { path: folder })
  expect(h.broadcast).toHaveBeenCalledTimes(1)
  expect(Object.keys(h.broadcast.mock.calls[0][1].maps)).toStrictEqual([mapId])
  h.broadcast.mockClear()
  const added = await h.handlers.get('map:op')!({}, { workspaceId: 'ws', operation: 'add', args: { map: mapId, parent: null, title: 'Claim', body: 'Short body' } })
  await vi.waitFor(() => expect(h.broadcast).toHaveBeenCalledTimes(1))
  const payload = h.broadcast.mock.calls.at(-1)![1]
  expect(Object.keys(payload.maps)).toStrictEqual([mapId])
  expect(payload.maps[mapId]).toMatchObject({ actorCount: 1, map: { id: mapId }, nodes: [{ id: added.node.id, description: 'Short body' }], history: expect.arrayContaining([expect.objectContaining({ action: 'node-created' })]) })
  await runMapOperation('ws', humanMapCaller(), 'comment', { id: added.node.id, text: 'Evidence' })
  const store = await getWorkspaceMaps('ws'); const before = (await mapState(store, mapId)).maps[mapId].history
  h.broadcast.mockClear()
  await h.handlers.get('map:mark-read')!({}, { workspaceId: 'ws', mapId, node: added.node.id, index: 0 })
  await expect(h.handlers.get('map:read-marks')!({}, { workspaceId: 'ws', mapId })).resolves.toStrictEqual({ [added.node.id]: 0 })
  expect(h.broadcast).toHaveBeenCalled()
  expect(h.broadcast.mock.calls.at(-1)![1].maps[mapId].nodes[0].firstUnreadIndex).toBeNull()
  expect((await mapState(store, mapId)).maps[mapId].history).toStrictEqual(before)
  expect(h.lifecycle).toHaveBeenCalledWith({ load: getWorkspaceMaps, close: closeWorkspaceMaps })
  const oldMap = store.resolveMap(mapId)
  await closeWorkspaceMaps('ws')
  await expect(oldMap.readNode(added.node.id)).rejects.toThrow(/clos/i)
  expect((await mapState(await getWorkspaceMaps('ws'), mapId)).maps[mapId].nodes[0].description).toBe('Short body')
  await runMapOperation('ws', humanMapCaller(), 'deleteMap', { map: mapId })
  expect(h.broadcast.mock.calls.at(-1)![1]).toMatchObject({ maps: {}, removedMapId: mapId })
})
test('T-U-5B.2.86 renderer shares validated host operations and actionable ordering errors', async () => {
  vi.spyOn(ordering, 'keyBetween')
  // Shared ordering normally throws the coded refusal; exercise that precise boundary.
  const { OrderingExhaustedError } = await import('../nodes/errors')
  vi.mocked(ordering.keyBetween).mockImplementation(() => { throw new OrderingExhaustedError() })
  await expect(h.handlers.get('map:op')!({}, { workspaceId: 'ws', operation: 'add', args: { map: mapId, parent: null, title: 'Claim' } })).resolves.toStrictEqual({ ok: false, code: 'bad-args', message: 'This position is too tightly ordered. Choose a different insertion point.', messageRef: { key: 'boards:errors.map.orderingExhausted' } })
  await expect(h.handlers.get('map:op')!({}, { workspaceId: 'ws', operation: 'assign', args: {} })).resolves.toMatchObject({ ok: false, code: 'bad-args' })
  vi.mocked(ordering.keyBetween).mockImplementation(() => { throw new Error('/private/path: disk failed') })
  await expect(h.handlers.get('map:op')!({}, { workspaceId: 'ws', operation: 'add', args: { map: mapId, parent: null, title: 'Claim' } })).resolves.toStrictEqual({ ok: false, code: 'internal-error', message: 'The map operation could not be completed', messageRef: { key: 'boards:errors.map.failed' } })
})

test('T-U-5B.2.86 map joins use nonblocking Phase 4 forms and accepted membership is idempotent; agent create opens once and informs', async () => {
  const agent = { actor: { id: 'agent:pi:writer', kind: 'agent' as const, displayName: 'Writer' }, sessionKey: 'cate-agent:ws:writer' }
  await runMapOperation('ws', humanMapCaller(), 'settings', { map: mapId, visibility: 'workspace' })
  const joined = await runMapOperation('ws', agent, 'join', { map: mapId, narrative: 'I can contribute evidence.' })
  expect(joined).toMatchObject({ ok: true, interruptId: expect.any(String) })
  const record = h.authority!.listPending()[0]
  expect(record).toMatchObject({ reason: 'join-request', blocking: false, payload: { mapId, mapName: 'First' }, affordances: { accept: true, decline: true, cancel: true } })
  await expect(runMapOperation('ws', agent, 'join', { map: mapId, narrative: 'Retry' })).resolves.toMatchObject({ interruptId: record.id, existing: true })
  h.authority!.resolve(record.id, 'accept', { answeredBy: 'human:window:1' }); await flushMapInterrupts()
  const store = await getWorkspaceMaps('ws')
  expect(store.resolveMap(mapId).read().map.participants).toStrictEqual([humanMapCaller().actor.id, agent.actor.id])
  expect((await mapState(store, mapId)).maps[mapId].history.filter(event => event.action === 'participant-added')).toHaveLength(1)
  h.send.mockClear(); resetAgentDrawingForTests()
  h.panels = [{ workspaceId: 'ws', panelId: 'writer-panel', ownerWindowId: 9 }]
  const created = await runMapOperation('ws', agent, 'create', { name: 'Agent map' })
  expect(created).toMatchObject({ ok: true, map: { created_by: agent.actor.id } })
  expect(h.send).toHaveBeenCalledExactlyOnceWith(9, 'map:opened', expect.objectContaining({ actorId: agent.actor.id, workspaceId: 'ws', panelId: 'writer-panel' }))
  // T-U-23.4.37: what that window draws for it is the agent's work, kept while a joined screen is in control.
  expect(windowChangeOrigin('view-9', 'agent', 90, false)).toBe('agent:window:view-9')
  expect(windowChangeOrigin('view-7', 'agent', 70, false)).toBeNull()
  expect(h.authority!.list().filter(record => record.reason === 'inform')).toStrictEqual([expect.objectContaining({ source: 'notify', blocking: false, narrative: 'Created map Agent map' })])
  if (!created.ok || !('map' in created) || !created.map) throw new Error('agent create failed')
  const other = { actor: { ...agent.actor, id: 'agent:pi:reader' }, sessionKey: 'cate-agent:ws:reader' }
  const agentMap = created.map.id
  await expect(runMapOperation('ws', agent, 'settings', { map: agentMap, visibility: 'workspace' })).resolves.toMatchObject({ ok: true })
  // REQ-044 AC 3 (amended): the human may run structure verbs on a map they do not own.
  const third = { actor: { ...agent.actor, id: 'agent:pi:third' }, sessionKey: 'cate-agent:ws:third' }
  await expect(runMapOperation('ws', humanMapCaller(), 'invite', { map: agentMap, actor: third.actor.id })).resolves.toMatchObject({ ok: true })
  expect(store.resolveMap(agentMap).read().map.participants).toStrictEqual([agent.actor.id, third.actor.id])
  const requested = await runMapOperation('ws', other, 'join', { map: agentMap, narrative: 'Contribute to the agent-owned map' })
  expect(requested).toMatchObject({ ok: true, interruptId: expect.any(String) })
  const pending = h.authority!.listPending().find(item => item.reason === 'join-request')!
  expect(store.resolveMap(agentMap).read().map.participants).toStrictEqual([agent.actor.id, third.actor.id])
  h.authority!.resolve(pending.id, 'accept', { answeredBy: 'human:window:1' }); await flushMapInterrupts()
  expect(store.resolveMap(agentMap).read().map.participants).toStrictEqual([agent.actor.id, third.actor.id, other.actor.id])
  expect((await mapState(store, agentMap)).maps[agentMap].history.filter(event => event.action === 'participant-added')).toHaveLength(2)
  await closeAllWorkspaceMaps()
  expect((await getWorkspaceMaps('ws')).list()).toHaveLength(2)
})
test('a map state rejection a window shows carries its message key; the agent path stays plain English', async () => {
  const { shownText } = await import('../../shared/i18n/messageError')
  await closeWorkspaceMaps('ws')
  const local = h.root
  h.root = 'cooperate-runtime://remote/home/project'
  try {
    const error: Error = await h.handlers.get('map:state')!({}, { workspaceId: 'ws' }).then(() => { throw new Error('resolved') }, (reason: Error) => reason)
    const wire = `Error invoking remote method 'map:state': ${error}`
    expect(wire).toContain('⟪msg:')
    expect(shownText(wire)).toBe("Error invoking remote method 'map:state': BoardError: Maps require a local workspace folder")
    const agent = { actor: { id: 'agent:pi:writer', kind: 'agent' as const, displayName: 'Writer' }, sessionKey: 'cate-agent:ws:writer' }
    await expect(runMapOperation('ws', agent, 'list', {})).resolves.toStrictEqual({ ok: false, code: 'bad-args', message: 'Maps require a local workspace folder' })
  } finally { h.root = local }
})

// Remote Works Like Local REQ-002 (T-U-23.4.38): no window of the server app shows the workspace (Quit and
// Keep Server Running, a start by Connect, or its window on another workspace): the agent's map goes into
// the workspace's layout, which every screen showing the workspace shows; no window is told.
test('T-U-23.4.38 with no window showing the workspace, the map the agent makes and opens goes into its layout and no window is told', async () => {
  const agent = { actor: { id: 'agent:pi:writer', kind: 'agent' as const, displayName: 'Writer' }, sessionKey: 'cate-agent:ws:writer' }
  h.send.mockClear(); placed.length = 0; resetAgentDrawingForTests()
  // The only window shows another workspace.
  h.panels = [{ workspaceId: 'ws-other', panelId: 'canvas-other', ownerWindowId: 7, ownerWindowType: 'main' } as never]
  const created = await runMapOperation('ws', agent, 'create', { name: 'Agent map' })
  if (!created.ok || !('map' in created) || !created.map) throw new Error('agent create failed')
  expect(h.send).not.toHaveBeenCalled()
  expect(placed).toStrictEqual([['ws', { type: 'map', mapId: created.map.id }]])
  expect(windowChangeOrigin('view-7', 'agent', 70, false)).toBeNull()
})
