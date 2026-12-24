// Test Plan: map-panel §4.2.22, map-panel §4.3.4, map-panel §4.3.5
import { afterEach, expect, it, vi, test } from 'vitest'
import type { ActorStore } from '../../main/actorStore'
import type { ActorCapabilityStore } from '../../main/actorCapabilityStore'
import type { CodingManager } from './codingManager'
import type { createTeamHarness } from './teamHarness.test-support'

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; args: unknown; result: any }>,
  maps: undefined as import('../../main/maps/mapOps').MapOperationStore | undefined,
  models: [] as Array<{ provider: string; id: string; label: string }>,
  h: undefined as Awaited<ReturnType<typeof createTeamHarness>> | undefined,
  actors: undefined as ActorStore | undefined,
  caps: undefined as ActorCapabilityStore | undefined,
  manager: undefined as CodingManager | undefined,
  ipc: new Map<string, (...args: any[]) => any>(),
  unnamedPanels: [] as string[],
  panels: [] as Array<Record<string, unknown>>,
  forwarded: [] as Array<Record<string, unknown>>,
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null }, ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => state.ipc.set(channel, handler) }, app: { getPath: () => state.h?.userData ?? '/tmp/cate-team-uninitialized', getAppPath: () => process.cwd() } }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./authManager', () => ({ authManager: { setOnChange: vi.fn(), listAvailableModels: async () => state.models } }))
vi.mock('../../main/actorActivity', () => ({ actorActivity: { arm: vi.fn(), clear: vi.fn() } }))
vi.mock('../../main/actorStore', async original => ({ ...await original<typeof import('../../main/actorStore')>(),
  actorStore: new Proxy({}, { get: (_, key) => {
    const value = state.actors?.[key as keyof ActorStore]
    return typeof value === 'function' ? value.bind(state.actors) : value
  } }),
}))
vi.mock('../../main/actorCapabilityStore', async original => ({ ...await original<typeof import('../../main/actorCapabilityStore')>(),
  actorCapabilityStore: new Proxy({}, { get: (_, key) => {
    const value = state.caps?.[key as keyof ActorCapabilityStore]
    return typeof value === 'function' ? value.bind(state.caps) : value
  } }),
}))
vi.mock('../../main/actorOperations', () => ({ actorOperations: {
  requireSpawn: (actor: { id: string }) => state.caps!.requireCapability(actor as never, 'spawn'),
  requireTerminate: (actor: { id: string }, target: { id: string }) => state.caps!.requireCapability(actor as never, 'terminate', target as never),
} }))
vi.mock('./codingManager', async original => ({ ...await original<typeof import('./codingManager')>(),
  codingManager: new Proxy({}, { get: (_, key) => {
    const value = state.manager?.[key as keyof CodingManager]
    return typeof value === 'function' ? value.bind(state.manager) : value
  } }),
}))
vi.mock('../../main/workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.h!.workspacePath }) }))
vi.mock('../../main/workspaceStateStore', () => ({ isProjectTrusted: () => false }))
vi.mock('../../main/worktreeContext', () => ({ resolveWorktreeContext: () => null }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: () => state.h!.runtime } }))
vi.mock('../../main/boards/boardService', () => ({ getWorkspaceBoards: async () => state.h!.boards }))
vi.mock('../../main/interrupts/ipcInterrupts', () => ({ getInterruptStore: () => state.h!.interrupts, humanWindowSessionKey: (event: { sender: unknown }) => { if (event.sender !== sender) throw new Error('Only a Cate window'); return 'human:window:4' }, resolveInterruptPanel: () => undefined }))
vi.mock('../../main/ipc/terminal', () => ({ prepareTerminalWorker: vi.fn(), waitForTerminalWorker: vi.fn(), writeTerminal: vi.fn(), terminateTerminalActorProcess: vi.fn() }))
vi.mock('../../main/windowRegistry', () => ({ broadcastToAll: vi.fn(), getWindow: () => ({ webContents: sender }), getActiveMainWindow: () => ({ id: 4, isDestroyed: () => false, webContents: sender }) }))
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => state.panels, closeWindowPanel: vi.fn(), upsertWindowPanel: (windowId: number, panel: Record<string, unknown>) => state.panels.push({ ...panel, ownerWindowId: windowId }) }))
vi.mock('../../main/extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission: vi.fn(), forwardToOwner: vi.fn(), dispatchCateInvoke: (_scope: unknown, method: string, args: unknown) => dispatch('human', method, args) }))
vi.mock('../../main/extensions/extensionHostReverse', () => ({ actorPanelTarget: () => undefined, claimWorkerHost: async () => ({ ok: true }) }))
vi.mock('../../main/extensions/workspaceHostApi', () => ({ workspaceCateApi: {
  ensureCateAgentEndpoint: (workspaceId: string, panelId: string) => state.h!.endpoint(workspaceId, panelId),
  claimCateAgentPanel: async () => ({ ok: true }), disposeCateAgentEndpoint: (workspaceId: string, panelId: string) => releaseSessionLocks(`cate-agent:${workspaceId}:${panelId}`),
} }))
vi.mock('./installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
vi.mock('./installFileObservation', () => ({ installFileObservationExtension: vi.fn() }))
vi.mock('./installCanvasMode', () => ({ installCanvasModeExtension: vi.fn() }))
vi.mock('./installAskUser', () => ({ installAskUserExtension: vi.fn() }))
vi.mock('./installLock', () => ({ installLockExtension: vi.fn() }))
vi.mock('./installKanban', () => ({ installKanbanExtension: vi.fn() }))
vi.mock('./installTeam', () => ({ installTeamExtension: vi.fn(), installWorkerTeamExtension: vi.fn() }))
vi.mock('./installAgentWait', () => ({ installAgentWaitExtension: vi.fn() }))
vi.mock('./installBrowser', () => ({ installBrowserExtension: vi.fn() }))
vi.mock('./installWorkspace', () => ({ installWorkspaceExtension: vi.fn() }))
vi.mock('./installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('./installOrchestrator', () => ({ installOrchestratorExtension: vi.fn() }))
vi.mock('./customModels', () => ({ mirrorModelsToWorkspace: vi.fn() }))
vi.mock('../../skills/main/skillsMirror', () => ({ syncWorkspaceSkills: vi.fn() }))
vi.mock('./codingDir', () => ({ hostCodingDir: (_runtime: string, cwd: string) => `${cwd}/.cooperate/agent`, prepareCodingDir: vi.fn(), watchWorkspaceAuth: () => () => {}, pushSharedToWorkspace: vi.fn(), CODING_AGENT_DIR: 'cate-agent', hostJoin: (_runtime: string, ...segments: string[]) => segments.join('/') }))

import fs from 'node:fs/promises'
import path from 'node:path'
import { createActorStore } from '../../main/actorStore'
import { createActorCapabilityStore } from '../../main/actorCapabilityStore'
import { CodingManager as RealCodingManager } from './codingManager'
import { createTeamHarness as harness } from './teamHarness.test-support'
import { seedMap, readMapFiles } from '../../../e2e/fixtures/map'
import { getWorkspaceMaps, closeWorkspaceMaps, runMapOperation } from '../../main/maps/mapService'
import { boardOps } from '../../main/boards/boardOps'
import { releaseDependencies } from '../../main/nodes/handoffRuntime'
import { forwardToOwner } from '../../main/extensions/extensionHostHandlers'
import { mapOps } from '../../main/maps/mapOps'
import { releaseSessionLocks } from '../../main/locks/lockStore'
import { PiRpcClient } from './piRpcClient'
import { profileFolder } from './profileSeed'
import type { FauxStep } from '../../test/piHarness/fauxExtension'
import type { BoardOperationMap } from '../../shared/boards'
import type { MapOperation, MapOperationMap } from '../../shared/maps'

const sender = { id: 4, isDestroyed: () => false, send: vi.fn() }
async function dispatch(panelId: string, method: string, args: unknown) {
  const sessionKey = `cate-agent:${state.h!.workspaceId}:${panelId}`
  const actor = state.actors!.actorForSession(sessionKey)
  if (!actor) throw new Error('Unauthenticated map caller')
  // Phase 12: cooperate-kanban asks for the to-do board each turn to name it in its
  // prompt section. That is not a model tool call, so it is not recorded.
  if (method === 'cate.board.todo') return { ok: true, board: null, scope: 'chat', created: false, message: 'No to-do board yet.' }
  // Phase 12.2 R6: the board and map list each turn is not a model tool call either.
  if (method === 'cate.board.resources') return { ok: true, items: [], total: 0 }
  const result = method === 'cate.board.changes'
    ? await boardOps.changes({ actor, sessionKey }, state.h!.boards, args as BoardOperationMap['changes'])
    : method === 'cate.board.readCard'
      ? await boardOps.readCard({ actor, sessionKey }, state.h!.boards, args as BoardOperationMap['readCard'])
      : await runMapOperation(state.h!.workspaceId, { actor, sessionKey }, method.slice('cate.map.'.length) as MapOperation, args as MapOperationMap[MapOperation])
  state.calls.push({ method, args, result })
  return result
}
afterEach(async () => { if (state.h) await closeWorkspaceMaps(state.h.workspaceId); await state.h?.cleanup(); state.h = undefined; state.calls = []; vi.restoreAllMocks() })
async function fixture(script: FauxStep[], handoffScript?: FauxStep[]) {
  state.panels = []
  state.h = await harness({ scripts: { 'Map-session': script, ...(handoffScript ? { 'Handoff-session': handoffScript } : {}) }, extensions: ['src/agent/extensions/cooperate-map/index.ts', 'src/agent/extensions/cooperate-kanban/index.ts', 'src/agent/extensions/cooperate-team/index.ts'],
    createActors(userData) {
      state.caps = createActorCapabilityStore({ dir: userData })
      state.actors = createActorStore({ dir: userData, capabilityStore: state.caps }); state.actors.initializeProcess('Human'); return state.actors
    },
    createManager(interrupts) { state.manager = new RealCodingManager({ setOnChange() {} } as never, interrupts); return state.manager },
    human: actors => ({ actor: actors.actorForSession('human:process')!, sessionKey: 'human:process' }), dispatch,
  })
  const h = state.h
  const seeded = await seedMap(h.workspacePath, { owner: h.human.actor.id })
  state.maps = await getWorkspaceMaps(h.workspaceId)
  Object.assign(h.runtime, { file: {
    readFile: (file: string) => fs.readFile(file, 'utf8'),
    writeFile: async (file: string, text: string) => { await fs.writeFile(file, text); return file },
    mkdir: async (dir: string) => { await fs.mkdir(dir, { recursive: true }) }, remove: (file: string) => fs.rm(file),
  } })
  await fs.cp(path.resolve('src/agent/profile'), profileFolder(h.userData), { recursive: true })
  const opened = await runMapOperation(h.workspaceId, h.human, 'open', { path: seeded.folder }, { announceOpen: false })
  if (!opened.ok || !('map' in opened) || !opened.map) throw new Error('Seeded map failed to open')
  const map = opened.map
  await h.manager.create({ panelId: 'Map-session', actorDisplayName: 'Mapper', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  const actor = h.actors.actorForSession(`cate-agent:${h.workspaceId}:Map-session`)!
  await mapOps.invite(h.human, state.maps, { map: map.id, actor: actor.id })
  return { h, map }
}

test.each(['researcher', 'planner', 'writer'])('map release creates a %s owner with usable map tools and no board tools', async role => {
  const { h, map } = await fixture([], [
    { type: 'handoff', kind: 'map', then: 'handoff-finished' },
    { type: 'tool', name: 'map_apply', args: { ops: [{ op: 'add', parent: null, title: 'Reviewed evidence' }] }, resultIncludes: 'applied', then: 'write-finished' },
  ])
  vi.mocked(forwardToOwner).mockResolvedValue({ panelId: 'Handoff-panel', sessionId: 'Handoff-session' })
  const node = (await mapOps.add(h.human, state.maps!, { map: map.id, parent: null, title: 'Evidence to review' })).node!
  expect(h.boards.list()).toStrictEqual([])
  const release = await mapOps.release(h.human, state.maps!, { map: map.id, role, model: 'faux/faux-1' })
  await vi.waitFor(() => expect(h.wire.get('Handoff-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('handoff-finished'))).toBe(true), { timeout: 15000 })
  const startup = h.startup.get('Handoff-session')!
  const tools: string[] = JSON.parse(await fs.readFile(path.join(startup.scriptDir, 'faux-active-tools.json'), 'utf8'))
  expect(tools).toStrictEqual(expect.arrayContaining(['map_read', 'map_search', 'map_changes']))
  expect(tools).toContain('map_apply')
  expect(tools.filter(name => name.startsWith('board_'))).toStrictEqual([])
  expect(state.calls.map(call => call.method).sort()).toStrictEqual(['cate.map.changes', 'cate.map.read'])
  expect(state.calls.find(call => call.method === 'cate.map.read')?.result.nodes[0].id).toBe(node.id)
  expect(state.maps!.resolveMap(map.id).read().map.owner).toBe(release.to)
  await h.manager.prompt('Handoff-session', 'Add the reviewed evidence if your role permits it.')
  await vi.waitFor(() => expect(h.wire.get('Handoff-session')?.filter(event => event.type === 'tool_execution_end' && event.toolName === 'map_apply')).toHaveLength(1), { timeout: 15000 })
  const files = await readMapFiles(state.maps!.resolveMap(map.id).folder)
  expect(files.nodes.some(node => node.frontmatter.title === 'Reviewed evidence')).toBe(true)
  expect(state.calls.some(call => call.method === 'cate.map.apply')).toBe(true)
}, 25000)

test('board release creates a role-restricted owner whose card reads still work', async () => {
  const { h } = await fixture([], [{ type: 'handoff', kind: 'board', then: 'handoff-finished' }])
  vi.mocked(forwardToOwner).mockResolvedValue({ panelId: 'Handoff-panel', sessionId: 'Handoff-session' })
  h.boards.handoff = releaseDependencies(h.workspaceId)
  const board = (await boardOps.create(h.human, h.boards, { name: 'Review board' })).board!.id
  const card = (await boardOps.add(h.human, h.boards, { board, title: 'Evidence' })).card!
  await boardOps.release(h.human, h.boards, { board, role: 'researcher', model: 'faux/faux-1' })
  await vi.waitFor(() => expect(h.wire.get('Handoff-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('handoff-finished'))).toBe(true), { timeout: 15000 })
  const tools: string[] = JSON.parse(await fs.readFile(path.join(h.startup.get('Handoff-session')!.scriptDir, 'faux-active-tools.json'), 'utf8'))
  expect(tools).toStrictEqual(expect.arrayContaining(['board_changes', 'board_read', 'board_comment']))
  expect(tools.filter(name => name.startsWith('map_'))).toStrictEqual([])
  expect(state.calls.find(call => call.method === 'cate.board.readCard')?.result.card.id).toBe(card.id)
}, 25000)

test('a custom role without map permissions fails before creating an owner or consuming the release', async () => {
  const { h, map } = await fixture([], [{ type: 'message', text: 'should-not-start' }])
  vi.mocked(forwardToOwner).mockResolvedValue({ panelId: 'Handoff-panel', sessionId: 'Handoff-session' })
  const custom = '---\nname: custom\ndescription: Restricted reviewer\nspawnTools: [read, board_*]\n---\nOnly inspect documents.\n'
  const rolePath = path.join(profileFolder(h.userData), 'agents/custom.md')
  await fs.writeFile(rolePath, custom)
  await mapOps.add(h.human, state.maps!, { map: map.id, parent: null, title: 'Pending evidence' })
  await expect(runMapOperation(h.workspaceId, h.human, 'release', { map: map.id, role: 'custom', model: 'faux/faux-1' }))
    .resolves.toMatchObject({ ok: false, code: 'bad-args', message: expect.stringMatching(/custom.*map_read.*map_changes/) })
  expect(h.startup.has('Handoff-session')).toBe(false)
  expect(state.maps!.resolveMap(map.id).read().map.owner).toBe(h.human.actor.id)
  expect((await readMapFiles(state.maps!.resolveMap(map.id).folder)).history.some(event => event.action === 'handoff-released')).toBe(false)
  await expect(fs.readFile(rolePath, 'utf8')).resolves.toBe(custom)
}, 25000)
test('T-I-5B.2.01 real CodingManager and PiRpcClient populate a map atomically and read ids and bodies back over authenticated COOPERATE_API', async () => {
  const { h, map } = await fixture([
    { type: 'tool', name: 'map_apply', args: { ops: [{ op: 'add', parent: 'root', title: 'Coordination costs dominate', body: 'Communication grows with the team.' }] }, resultIncludes: 'marker', then: '', continue: true },
    { type: 'tool', name: 'map_read', args: {}, resultIncludes: 'Communication grows', then: 'map-roundtrip-observed' },
  ])
  await h.manager.prompt('Map-session', 'Populate the map and read it back.')
  await vi.waitFor(() => expect(h.wire.get('Map-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('map-roundtrip-observed'))).toBe(true), { timeout: 15000 })
  expect(state.calls.map(call => call.method)).toStrictEqual(['cate.map.apply', 'cate.map.read'])
  expect(state.calls[0].result).toMatchObject({ ok: true, applied: 1, marker: expect.any(String) })
  const applied = h.wire.get('Map-session')!.find(event => event.type === 'tool_execution_end' && event.toolName === 'map_apply')!.result as { content: Array<{ text: string }> }
  expect(JSON.parse(applied.content[0].text)).toMatchObject({ ok: true, applied: 1, marker: expect.any(String) })
  expect(state.calls[1].result.nodes[0]).toMatchObject({ id: expect.stringMatching(/^nod_/), description: 'Communication grows with the team.' })
  const files = await readMapFiles(state.maps!.resolveMap(map.id).folder)
  expect(files.nodes).toHaveLength(1)
  expect(files.nodes[0].frontmatter).toMatchObject({ id: state.calls[1].result.nodes[0].id, parent: null, title: 'Coordination costs dominate' })
  expect(files.nodes[0].body).toContain('Communication grows with the team.')
  expect(files.history.filter(event => event.action === 'handoff-applied')).toHaveLength(1)
  expect(h.startup.get('Map-session')?.requested.env?.COOPERATE_TOKEN).toBeTruthy()
  const installedPath = path.join(h.workspacePath, '.cooperate/agent/extensions/cooperate-map/index.ts')
  await expect(fs.access(installedPath).then(() => true, () => false)).resolves.toBe(true)
  const installed = await fs.readFile(installedPath, 'utf8')
  expect(installed).toContain('const TOOL_MANIFEST =')
  expect(installed).not.toContain("from '../../../shared/toolManifest'")
}, 25000)
test('T-I-5B.2.02 real Pi map_search resolves a title in one call without map_read', async () => {
  const { h, map } = await fixture([{ type: 'tool', name: 'map_search', args: { query: 'coordination' }, resultIncludes: 'Coordination costs dominate', then: 'map-search-observed' }])
  const node = (await mapOps.add(h.human, state.maps!, { map: map.id, parent: null, title: 'Coordination costs dominate' })).node!
  await mapOps.add(h.human, state.maps!, { map: map.id, parent: null, title: 'Other evidence', body: 'coordination appears in body only' })
  await h.manager.prompt('Map-session', 'Find the coordination section.')
  await vi.waitFor(() => expect(h.wire.get('Map-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('map-search-observed'))).toBe(true), { timeout: 15000 })
  expect(state.calls.map(call => call.method)).toStrictEqual(['cate.map.search'])
  expect(state.calls[0].result.nodes.map((row: { id: string }) => row.id)).toStrictEqual([node.id])
  const searched = h.wire.get('Map-session')!.find(event => event.type === 'tool_execution_end' && event.toolName === 'map_search')!.result as { content: Array<{ text: string }> }
  expect(JSON.parse(searched.content[0].text).nodes.map((row: { id: string }) => row.id)).toStrictEqual([node.id])
}, 25000)


test('T-I-5B.3.01 real Pi map_changes uses its own acknowledged marker', async () => {
  const { h, map } = await fixture([{ type: 'tool', name: 'map_changes', args: {}, resultIncludes: 'Only the new comment', then: 'own-delta-observed' }])
  const old = (await mapOps.add(h.human, state.maps!, { map: map.id, parent: null, title: 'Already reviewed' })).node!
  const actor = h.actors.actorForSession(`cate-agent:${h.workspaceId}:Map-session`)!
  const caller = { actor, sessionKey: `cate-agent:${h.workspaceId}:Map-session` }
  const baseline = await mapOps.changes(caller, state.maps!, { map: map.id })
  await mapOps.seen(caller, state.maps!, { map: map.id, id: baseline.cursor })
  await mapOps.comment(h.human, state.maps!, { id: old.id, text: 'Only the new comment' })
  await h.manager.prompt('Map-session', 'Read your changes.')
  await vi.waitFor(() => expect(state.calls).toHaveLength(1), { timeout: 15000 })
  expect(state.calls[0]).toMatchObject({ method: 'cate.map.changes', result: { events: [expect.objectContaining({ action: 'comment-added', node: old.id })], pending: 0 } })
  expect(state.calls[0].result.events).toHaveLength(1)
  expect(state.calls[0].result.cursor).not.toBe(baseline.cursor)
}, 25000)

test('T-I-5B.3.03 T-I-5B.3.04 release starts an idle Pi owner with prompt and fans out brief reads alongside changes', async () => {
  const { h, map } = await fixture([{ type: 'handoff', kind: 'map', then: 'release-fanout-observed' }])
  const actor = h.actors.actorForSession(`cate-agent:${h.workspaceId}:Map-session`)!
  await state.maps!.resolveMap(map.id).writeMap(config => ({ ...config, owner: actor.id }), null)
  const first = (await mapOps.add(h.human, state.maps!, { map: map.id, parent: null, title: 'First touched' })).node!
  const second = (await mapOps.add(h.human, state.maps!, { map: map.id, parent: null, title: 'Second touched' })).node!
  const prompt = vi.spyOn(PiRpcClient.prototype, 'prompt')
  await mapOps.release(h.human, state.maps!, { map: map.id, note: 'Read these together' })
  await vi.waitFor(() => expect(state.calls).toHaveLength(3), { timeout: 15000 })
  expect(prompt).toHaveBeenCalledWith(expect.stringContaining('review-released'))
  expect(state.calls.find(call => call.method === 'cate.map.changes')?.result.events).toHaveLength(2)
  expect(state.calls.filter(call => call.method === 'cate.map.read').map(call => (call.args as { id: string }).id).sort()).toStrictEqual([first.id, second.id].sort())
  for (const call of state.calls.filter(call => call.method === 'cate.map.read')) expect(call.result.nodes.map((node: { id: string }) => node.id)).toStrictEqual([(call.args as { id: string }).id])
  const wire = h.wire.get('Map-session')!
  await vi.waitFor(() => expect(wire.filter(event => event.type === 'tool_execution_end')).toHaveLength(3), { timeout: 15000 })
  const response = wire.find(event => event.type === 'message_end' && (event.message as any)?.role === 'assistant' && (event.message as any)?.content?.filter((part: any) => part.type === 'toolCall').length === 3)
  expect(response, 'one Pi assistant response schedules changes and both brief reads together').toBeDefined()
  const starts = wire.map((event, index) => event.type === 'tool_execution_start' ? index : -1).filter(index => index >= 0)
  const firstEnd = wire.findIndex(event => event.type === 'tool_execution_end')
  expect(starts).toHaveLength(3)
  expect(Math.max(...starts), 'read fanout starts before the delta finishes').toBeLessThan(firstEnd)
}, 25000)


test('T-I-5B.3.03 T-I-5B.3.04 board release also wakes an idle Pi and fans out its card reads', async () => {
  const { h } = await fixture([{ type: 'handoff', kind: 'board', then: 'board-release-observed' }])
  const actor = h.actors.actorForSession(`cate-agent:${h.workspaceId}:Map-session`)!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Handoff board' })).board!.id
  await h.boards.resolveBoard(board).writeBoard(config => ({ ...config, owner: actor.id, participants: [actor.id] }), null)
  h.boards.handoff = releaseDependencies(h.workspaceId)
  const first = (await boardOps.add(h.human, h.boards, { board, title: 'First touched' })).card!
  const second = (await boardOps.add(h.human, h.boards, { board, title: 'Second touched' })).card!
  const prompt = vi.spyOn(PiRpcClient.prototype, 'prompt')
  await boardOps.release(h.human, h.boards, { board })
  await vi.waitFor(() => expect(state.calls).toHaveLength(3), { timeout: 15000 })
  expect(prompt).toHaveBeenCalledWith(expect.stringContaining('review-released'))
  expect(state.calls.find(call => call.method === 'cate.board.changes')?.result.events).toHaveLength(2)
  expect(state.calls.filter(call => call.method === 'cate.board.readCard').map(call => (call.args as { card: string }).card).sort()).toStrictEqual([first.id, second.id].sort())
  for (const call of state.calls.filter(call => call.method === 'cate.board.readCard')) expect(call.result.card.id).toBe((call.args as { card: string }).card)
  const wire = h.wire.get('Map-session')!
  await vi.waitFor(() => expect(wire.filter(event => event.type === 'tool_execution_end')).toHaveLength(3), { timeout: 15000 })
  const starts = wire.map((event, index) => event.type === 'tool_execution_start' ? index : -1).filter(index => index >= 0)
  expect(starts).toHaveLength(3)
  expect(Math.max(...starts)).toBeLessThan(wire.findIndex(event => event.type === 'tool_execution_end'))
}, 25000)
