// Phase 12.2: a real writer worker creates a map (and a board) with a
// description; its real Pi parent writes to the map without a join request
// while the worker still runs, sees it in its prompt list, and owns both once
// the worker reports its outcome.
import { afterAll, beforeAll, expect, vi, test } from 'vitest'
import type { ActorStore } from '../../main/actorStore'
import type { ActorCapabilityStore } from '../../main/actorCapabilityStore'
import type { CodingManager } from './codingManager'
import type { createTeamHarness } from './teamHarness.test-support'

const state = vi.hoisted(() => ({
  h: undefined as Awaited<ReturnType<typeof createTeamHarness>> | undefined,
  actors: undefined as ActorStore | undefined,
  caps: undefined as ActorCapabilityStore | undefined,
  manager: undefined as CodingManager | undefined,
  ipc: new Map<string, (...args: any[]) => any>(),
  panels: [] as Array<Record<string, unknown>>,
  calls: [] as Array<{ panelId: string; method: string; args: unknown; result: any }>,
  holdReturn: undefined as Promise<void> | undefined,
  returnReached: false,
}))
vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) }, BrowserWindow: { fromWebContents: () => null }, ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => state.ipc.set(channel, handler) }, app: { getPath: () => state.h?.userData ?? '/tmp/cate-team-uninitialized', getAppPath: () => process.cwd() } }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./authManager', () => ({ authManager: { setOnChange: vi.fn(), listAvailableModels: async () => [{ provider: 'faux', id: 'faux-1', name: 'Faux' }] } }))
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
vi.mock('../../main/boards/boardRegistry', async original => {
  const actual = await original<typeof import('../../main/boards/boardRegistry')>()
  return { ...actual, createWorkspaceBoardStore: (...args: Parameters<typeof actual.createWorkspaceBoardStore>) => state.h?.boards ?? actual.createWorkspaceBoardStore(...args) }
})
vi.mock('../../main/interrupts/ipcInterrupts', () => ({ getInterruptStore: () => state.h!.interrupts, flushBoardInterrupts: async () => {}, notifyParticipationResult: vi.fn(), humanWindowSessionKey: () => 'human:window:4', resolveInterruptPanel: () => undefined }))
vi.mock('../../main/ipc/terminal', () => ({ prepareTerminalWorker: vi.fn(), waitForTerminalWorker: vi.fn(), writeTerminal: vi.fn(), terminateTerminalActorProcess: vi.fn() }))
vi.mock('../../main/windowRegistry', () => ({ onWindowClosed: () => () => {}, broadcastToAll: vi.fn(), sendToWindow: vi.fn(), getWindow: () => ({ id: 4, isDestroyed: () => false, webContents: sender }), getActiveMainWindow: () => ({ id: 4, isDestroyed: () => false, webContents: sender }) }))
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => state.panels, subscribeWindowPanelRemoved: () => () => {}, closeWindowPanel: vi.fn(() => false), upsertWindowPanel: (windowId: number, panel: Record<string, unknown>) => { state.panels.push({ ...panel, ownerWindowId: windowId }) } }))
vi.mock('../../main/extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission: vi.fn(), authorizeCateInvoke: () => null, forwardToActiveWindow: () => Promise.resolve({ ok: true }), forwardToOwner: (_sender: unknown, payload: unknown) => forward(payload), dispatchCateInvoke: vi.fn() }))
vi.mock('../../main/extensions/extensionHostReverse', async original => ({ ...await original<typeof import('../../main/extensions/extensionHostReverse')>(), actorPanelTarget: () => undefined }))
vi.mock('../../main/extensions/workspaceHostApi', () => ({ workspaceCateApi: {
  ensureCateAgentEndpoint: (workspaceId: string, panelId: string) => state.h!.endpoint(workspaceId, panelId),
  claimCateAgentPanel: async () => ({ ok: true }), disposeCateAgentEndpoint: (workspaceId: string, panelId: string) => releaseSessionLocks(`cate-agent:${workspaceId}:${panelId}`),
} }))
vi.mock('./installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
vi.mock('./installFileObservation', () => ({ installFileObservationExtension: vi.fn() }))
vi.mock('./installMap', () => ({ installMapExtension: vi.fn() }))
vi.mock('./installArtifact', () => ({ installArtifactExtension: vi.fn() }))
vi.mock('./installData', () => ({ installDataExtension: vi.fn() }))
vi.mock('./installExtensions', () => ({ installExtensionsExtension: vi.fn() }))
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
import { runBoardOperation } from '../../main/boards/boardService'
import { readHistory } from '../../main/boards/history'
import { closeWorkspaceMaps, getWorkspaceMaps, runMapOperation } from '../../main/maps/mapService'
import { agentResourceList } from '../../main/agents/workerResourcesRuntime'
import { dispatchTeamMethod } from '../../main/agents/teamApi'
import { getWorkerResults } from '../../main/agents/workerResults'
import { releaseSessionLocks } from '../../main/locks/lockStore'
import { profileFolder } from './profileSeed'
import { setSetting } from '../../main/settingsFile'
import type { FauxStep } from '../../test/piHarness/fauxExtension'
import type { BoardOperation, BoardOperationMap } from '../../shared/boards'
import type { MapHistoryEvent, MapOperation, MapOperationMap } from '../../shared/maps'
import type { InvokeScope } from '../../main/extensions/extensionHostHandlers'

const sender = { id: 4, isDestroyed: () => false, send: vi.fn() }
const scripts: Record<string, FauxStep[]> = {}
async function forward(raw: unknown) {
  const payload = raw as { method: string; args: { name?: string } }
  if (payload.method === 'cate.panel.updateOwner' || payload.method === 'cate.team.updateWorkerIdentity') return { ok: true }
  if (payload.method !== 'cate.team.createWorkerPanel') throw new Error(`Unexpected renderer action ${payload.method}`)
  const panelId = `${payload.args.name}-panel`
  state.panels.push({ panelId, type: 'cateAgent', ownerWindowId: 4, workspaceId: state.h!.workspaceId })
  return { panelId, sessionId: `${payload.args.name}-session` }
}
function scope(panelId: string): InvokeScope {
  const h = state.h!
  return { extensionId: 'cate-agent', workspaceId: h.workspaceId, panelId, actorSessionKey: `cate-agent:${h.workspaceId}:${panelId}`,
    caller: 'cate-agent', ownerWebContents: sender as never, forward }
}
/** The production host routes for the methods this test exercises. */
async function dispatch(panelId: string, method: string, args: unknown): Promise<unknown> {
  const h = state.h!
  const current = scope(panelId)
  const actor = h.actors.actorForSession(current.actorSessionKey!)!
  const caller = { actor, sessionKey: current.actorSessionKey! }
  let result: unknown
  if (method === 'cate.board.todo') return { ok: true, board: null, scope: actor.parentActorId ? 'inherited' : 'chat', created: false, message: 'No to-do board yet.' }
  if (method === 'cate.board.resources') result = await agentResourceList(h.workspaceId, caller)
  else if (method.startsWith('cate.board.')) result = await runBoardOperation(h.workspaceId, caller, method.slice('cate.board.'.length) as BoardOperation, args as BoardOperationMap[BoardOperation])
  else if (method.startsWith('cate.map.')) result = await runMapOperation(h.workspaceId, caller, method.slice('cate.map.'.length) as MapOperation, args as MapOperationMap[MapOperation])
  else {
    // Hold the worker's report_outcome until the parent has written to its map.
    if (method === 'cate.agent.return' && state.holdReturn) { state.returnReached = true; await state.holdReturn }
    result = await dispatchTeamMethod(current, method, args)
  }
  state.calls.push({ panelId, method, args, result })
  return result
}

beforeAll(async () => {
  state.h = await harness({ scripts, preserveFauxModel: true,
    extensions: ['src/agent/extensions/cooperate-kanban/index.ts', 'src/agent/extensions/cooperate-map/index.ts', 'src/agent/extensions/cooperate-team/index.ts'],
    createActors(userData) {
      state.caps = createActorCapabilityStore({ dir: userData })
      state.actors = createActorStore({ dir: userData, capabilityStore: state.caps })
      state.actors.initializeProcess('Human')
      return state.actors
    },
    createManager(interrupts) { state.manager = new RealCodingManager({ setOnChange() {} } as never, interrupts); return state.manager },
    closeBoards: async () => { await closeWorkspaceMaps(state.h!.workspaceId); await (await import('../../main/boards/boardService')).closeWorkspaceBoards(state.h!.workspaceId) },
    human: actors => ({ actor: actors.actorForSession('human:process')!, sessionKey: 'human:process' }), dispatch,
  })
  const h = state.h
  await (await import('../../main/boards/boardService')).getWorkspaceBoards(h.workspaceId)
  setSetting('agentDefaultModel', { provider: 'faux', model: 'faux-1' })
  Object.assign(h.runtime, { file: {
    readFile: (file: string) => fs.readFile(file, 'utf8'),
    writeFile: async (file: string, text: string) => { await fs.writeFile(file, text); return file },
    mkdir: async (dir: string) => { await fs.mkdir(dir, { recursive: true }) },
    remove: (file: string) => fs.rm(file),
  } })
  await fs.cp(path.resolve('src/agent/profile'), profileFolder(h.userData), { recursive: true })
}, 20_000)
afterAll(async () => { await state.h?.cleanup() })

test('T-I-12.2.01 a writer worker creates a described map; its parent applies to it without a join and owns it once the worker reports', async () => {
  const h = state.h!
  const lead = h.actors.registerPi(h.workspaceId, 'Lead-session', 'Lead')
  h.actors.bind(lead.id, lead.id)
  state.caps!.grantCapability(lead.id, 'spawn')
  scripts['Scribe-session'] = [
    { type: 'tool', name: 'map_create', args: { name: 'Outline', description: 'Report outline for the lead' }, resultIncludes: 'Report outline', then: '', continue: true },
    { type: 'tool', name: 'board_create', args: { name: 'Scribe sources', description: 'Sources the scribe checked' }, resultIncludes: 'Sources the scribe checked', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Created the outline map and a sources board.' }, resultIncludes: '', then: 'Scribe finished' },
  ]
  scripts['Lead-session'] = [
    { type: 'tool', name: 'map_apply', args: { map: 'Outline', ops: [{ op: 'add', parent: null, title: 'Lead section' }] }, resultIncludes: 'applied', then: 'lead-applied' },
  ]
  let release!: () => void
  state.holdReturn = new Promise<void>(resolve => { release = resolve })
  await h.manager.create({ panelId: 'Lead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  const spawned = dispatch('Lead-session', 'cate.agent.spawnMany', { workers: [{ goal: 'Draft the outline', name: 'Scribe', role: 'writer', task: 'Create a map for the outline.' }] }) 

  // The worker has created both and is about to report.
  await vi.waitFor(() => expect(state.returnReached).toBe(true), { timeout: 20000 })
  const worker = h.actors.actorForSession(`cate-agent:${h.workspaceId}:Scribe-session`)!
  expect(worker.parentActorId).toBe(lead.id)
  const tools: string[] = JSON.parse(await fs.readFile(path.join(h.startup.get('Scribe-session')!.scriptDir, 'faux-active-tools.json'), 'utf8'))
  expect(tools).toStrictEqual(expect.arrayContaining(['map_create', 'map_apply', 'board_create']))
  const maps = await getWorkspaceMaps(h.workspaceId)
  const map = maps.list().find(found => found.read().map.name === 'Outline')!.read().map
  const board = h.boards.list().find(found => found.read().board.name === 'Scribe sources')!.read().board
  expect(map).toMatchObject({ owner: worker.id, created_by: worker.id, description: 'Report outline for the lead', participants: [worker.id, lead.id] })
  expect(board).toMatchObject({ owner: worker.id, description: 'Sources the scribe checked', participants: [lead.id] })

  // The parent's prompt lists the map with its description, and its map_apply needs no join.
  await h.manager.prompt('Lead-session', 'Add your section to the outline.')
  await vi.waitFor(() => expect(h.wire.get('Lead-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('lead-applied'))).toBe(true), { timeout: 15000 })
  const applied = state.calls.find(call => call.panelId === 'Lead-session' && call.method === 'cate.map.apply')!
  expect(applied.result).toMatchObject({ ok: true, applied: 1 })
  expect(state.calls.some(call => call.method === 'cate.map.join')).toBe(false)
  expect(h.interrupts.listPending().filter(record => record.reason === 'join-request')).toStrictEqual([])
  expect(maps.resolveMap(map.id).read().map.owner).toBe(worker.id)
  const leadPrompt = await fs.readFile(path.join(h.startup.get('Lead-session')!.scriptDir, 'faux-final-system-prompt.txt'), 'utf8')
  expect(leadPrompt).toContain(`- Map: Outline (${map.id}): Report outline for the lead`)
  expect(leadPrompt).toContain(`- Board: Scribe sources (${board.id}): Sources the scribe checked`)
  expect(leadPrompt).toContain('Use `board_list` or `map_list` for others.')

  // The worker reports; ownership moves to the parent.
  release()
  // Prompting the lead yielded its spawn wait to the human, so read the settled result directly.
  await spawned
  const results = await getWorkerResults()
  await vi.waitFor(() => expect(results.result(worker.id)?.outcome).toBe('done'), { timeout: 15000 })
  expect(maps.resolveMap(map.id).read().map).toMatchObject({ owner: lead.id, participants: expect.arrayContaining([lead.id]) })
  expect(h.boards.resolveBoard(board.id).read().board).toMatchObject({ owner: lead.id, participants: [lead.id] })
  const mapHistory = await readHistory<MapHistoryEvent>(maps.resolveMap(map.id))
  expect(mapHistory.find(row => row.action === 'participant-added')).toMatchObject({ participant: lead.id, via: 'worker-created' })
  expect(mapHistory.at(-1)).toMatchObject({ action: 'map-settings-changed', fields: ['owner'], from: worker.id, to: lead.id, via: 'worker-finished' })
  expect(h.actors.getActor(worker.id)?.endedAt).toBeTruthy()
  const nodes = (await runMapOperation(h.workspaceId, h.human, 'read', { map: map.id })) as { nodes: Array<{ title: string }> }
  expect(nodes.nodes.map(node => node.title)).toStrictEqual(['Lead section'])
}, 45_000)
