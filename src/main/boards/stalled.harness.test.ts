// Test Plan: phase-5-multi-agent-research §4.3
import { afterEach, expect, vi, test } from 'vitest'
import type { ActorStore } from '../actorStore'
import type { ActorCapabilityStore } from '../actorCapabilityStore'
import type { CodingManager } from '../../agent/main/codingManager'
import type { createTeamHarness } from '../../agent/main/teamHarness.test-support'

const state = vi.hoisted(() => ({
  h: undefined as Awaited<ReturnType<typeof createTeamHarness>> | undefined,
  actors: undefined as ActorStore | undefined,
  caps: undefined as ActorCapabilityStore | undefined,
  manager: undefined as CodingManager | undefined,
  ipc: new Map<string, (...args: any[]) => any>(),
  unnamedPanels: [] as string[],
  panels: [] as Array<Record<string, unknown>>,
  forwarded: [] as Array<Record<string, unknown>>,
}))
vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) }, BrowserWindow: { fromWebContents: () => null }, ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => state.ipc.set(channel, handler) }, app: { getPath: () => state.h?.userData ?? '/tmp/cate-team-uninitialized', getAppPath: () => process.cwd() } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../../agent/main/authManager', () => ({ authManager: { setOnChange: vi.fn(), listAvailableModels: async () => [{ provider: 'faux', id: 'faux-1', name: 'Faux' }, { provider: 'faux', id: 'faux-basic', name: 'Basic' }] } }))
vi.mock('../actorActivity', () => ({ actorActivity: { arm: vi.fn(), clear: vi.fn() } }))
vi.mock('../actorStore', async original => ({ ...await original<typeof import('../actorStore')>(),
  actorStore: new Proxy({}, { get: (_, key) => {
    const value = state.actors?.[key as keyof ActorStore]
    return typeof value === 'function' ? value.bind(state.actors) : value
  } }),
}))
vi.mock('../actorCapabilityStore', async original => ({ ...await original<typeof import('../actorCapabilityStore')>(),
  actorCapabilityStore: new Proxy({}, { get: (_, key) => {
    const value = state.caps?.[key as keyof ActorCapabilityStore]
    return typeof value === 'function' ? value.bind(state.caps) : value
  } }),
}))
vi.mock('../actorOperations', () => ({ actorOperations: {
  requireSpawn: (actor: { id: string }) => state.caps!.requireCapability(actor as never, 'spawn'),
  requireTerminate: (actor: { id: string }, target: { id: string }) => state.caps!.requireCapability(actor as never, 'terminate', target as never),
} }))
vi.mock('../../agent/main/codingManager', async original => ({ ...await original<typeof import('../../agent/main/codingManager')>(),
  codingManager: new Proxy({}, { get: (_, key) => {
    const value = state.manager?.[key as keyof CodingManager]
    return typeof value === 'function' ? value.bind(state.manager) : value
  } }),
}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.h!.workspacePath }) }))
vi.mock('../workspaceStateStore', () => ({ isProjectTrusted: () => false }))
vi.mock('../worktreeContext', () => ({ resolveWorktreeContext: () => null }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => state.h!.runtime } }))
vi.mock('./boardRegistry', async original => {
  const actual = await original<typeof import('./boardRegistry')>()
  return { ...actual, createWorkspaceBoardStore: (...args: Parameters<typeof actual.createWorkspaceBoardStore>) => state.h?.boards ?? actual.createWorkspaceBoardStore(...args) }
})
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => state.h!.interrupts, humanWindowSessionKey: (event: { sender: unknown }) => { if (event.sender !== sender) throw new Error('Only a Cate window'); return 'human:window:4' }, resolveInterruptPanel: () => undefined }))
vi.mock('../ipc/terminal', () => ({ prepareTerminalWorker: vi.fn(), waitForTerminalWorker: vi.fn(), writeTerminal: vi.fn(), terminateTerminalActorProcess: vi.fn() }))
vi.mock('../windowRegistry', () => ({ onWindowClosed: () => () => {}, broadcastToAll: vi.fn(), getWindow: () => ({ isDestroyed: () => false, webContents: sender }), getActiveMainWindow: () => ({ id: 4, isDestroyed: () => false, webContents: sender }) }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => state.panels, subscribeWindowPanelRemoved: () => () => {}, closeWindowPanel: vi.fn((id: string) => { const index = state.panels.findIndex(panel => panel.panelId === id); if (index < 0) return false; state.panels.splice(index, 1); return true }), upsertWindowPanel: (windowId: number, panel: Record<string, unknown>) => { const i = state.panels.findIndex(p => p.panelId === panel.panelId); const next = { ...panel, ownerWindowId: windowId }; if (i < 0) state.panels.push(next); else state.panels[i] = next } }))
vi.mock('../extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission: vi.fn(), authorizeCateInvoke: () => null, forwardToActiveWindow: () => Promise.resolve({ ok: true }), forwardToOwner: (_sender: unknown, payload: unknown) => forward(payload), dispatchCateInvoke: () => Promise.resolve({ ok: true }) }))
vi.mock('../extensions/extensionHostReverse', async original => ({ ...await original<typeof import('../extensions/extensionHostReverse')>(), actorPanelTarget: () => undefined }))
vi.mock('../extensions/workspaceHostApi', () => ({ workspaceCateApi: {
  ensureCateAgentEndpoint: (workspaceId: string, panelId: string) => state.h!.endpoint(workspaceId, panelId),
  claimCateAgentPanel: async () => ({ ok: true }), disposeCateAgentEndpoint: (workspaceId: string, panelId: string) => releaseSessionLocks(`cate-agent:${workspaceId}:${panelId}`),
} }))
vi.mock('../../agent/main/installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
vi.mock('../../agent/main/installCanvasMode', () => ({ installCanvasModeExtension: vi.fn() }))
vi.mock('../../agent/main/installAskUser', () => ({ installAskUserExtension: vi.fn() }))
vi.mock('../../agent/main/installLock', () => ({ installLockExtension: vi.fn() }))
vi.mock('../../agent/main/installKanban', () => ({ installKanbanExtension: vi.fn() }))
vi.mock('../../agent/main/installTeam', () => ({ installTeamExtension: vi.fn(), installWorkerTeamExtension: vi.fn() }))
vi.mock('../../agent/main/installAgentWait', () => ({ installAgentWaitExtension: vi.fn() }))
vi.mock('../../agent/main/installBrowser', () => ({ installBrowserExtension: vi.fn() }))
vi.mock('../../agent/main/installWorkspace', () => ({ installWorkspaceExtension: vi.fn() }))
vi.mock('../../agent/main/installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('../../agent/main/installOrchestrator', () => ({ installOrchestratorExtension: vi.fn() }))
vi.mock('../../agent/main/customModels', () => ({ mirrorModelsToWorkspace: vi.fn() }))
vi.mock('../../skills/main/skillsMirror', () => ({ syncWorkspaceSkills: vi.fn() }))
vi.mock('../../agent/main/codingDir', () => ({ hostCodingDir: (_runtime: string, cwd: string) => `${cwd}/.cooperate/agent`, prepareCodingDir: vi.fn(), watchWorkspaceAuth: () => () => {}, pushSharedToWorkspace: vi.fn(), CODING_AGENT_DIR: 'cate-agent', hostJoin: (_runtime: string, ...segments: string[]) => segments.join('/') }))


vi.mock('../../test/piHarness/fauxExtension', async original => {
  const actual = await original<typeof import('../../test/piHarness/fauxExtension')>()
  return { ...actual, writeFauxExtension: (dir: string, script: Parameters<typeof actual.writeFauxExtension>[1]) => actual.writeFauxExtension(dir, script, 100, 1) }
})
vi.mock('../interrupts/interruptStore', async original => {
  const actual = await original<typeof import('../interrupts/interruptStore')>()
  return { ...actual, createInterruptStore: (options: Parameters<typeof actual.createInterruptStore>[0]) => actual.createInterruptStore({ ...options,
    isOtherAgentWorking: (workspaceId, actorId) => !!state.h?.actors.listActors().some(actor => actor.id !== actorId && isActorWorking(actor, workspaceId)) }) }
})
import fs from 'node:fs/promises'
import path from 'node:path'
import { createActorStore } from '../actorStore'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import { CodingManager as RealCodingManager } from '../../agent/main/codingManager'
import { createTeamHarness as harness } from '../../agent/main/teamHarness.test-support'
import { boardOps } from './boardOps'
import { releaseSessionLocks } from '../locks/lockStore'
import { dispatchTeamMethod } from '../agents/teamApi'
import { isActorWorking, setWorkingLifecycleReader } from '../agents/actorWorking'
import { profileFolder } from '../../agent/main/profileSeed'
import { setSetting } from '../settingsFile'
import { observeStalled } from './stalled'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
import type { SpawnedWorker } from '../../shared/teams'

const sender = { id: 4, isDestroyed: () => false, send: vi.fn() }
async function forward(raw: unknown) {
  const payload = raw as { method: string; args: { name?: string } }
  if (payload.method === 'cate.panel.updateOwner') return { ok: true }
  if (payload.method === 'cate.team.updateWorkerIdentity') return { ok: true }
  if (payload.method !== 'cate.team.createWorkerPanel') throw new Error(`Unexpected renderer action ${payload.method}`)
  const name = payload.args.name!
  const panelId = `${name}-panel`
  state.panels.push({ panelId, type: 'cateAgent', ownerWindowId: 4, workspaceId: state.h!.workspaceId })
  return { panelId, sessionId: `${name}-session` }
}
function scope(panelId: string): InvokeScope {
  const h = state.h!
  return { extensionId: 'cate-agent', workspaceId: h.workspaceId, panelId, actorSessionKey: `cate-agent:${h.workspaceId}:${panelId}`,
    caller: 'cate-agent', ownerWebContents: sender as never, forward }
}
afterEach(async () => { await state.h?.cleanup(); setWorkingLifecycleReader(() => undefined) })

test('T-I-5.3.02 production spawn and CodingManager detect idle Pi work and suppress only while its peer works', async () => {
  state.h = await harness({
    extensions: ['src/agent/extensions/cooperate-team/index.ts'],
    scripts: { 'Lead-session': [{ type: 'message', text: 'Ready' }], 'Alice-session': [{ type: 'message', thinking: 'Considering the evidence. '.repeat(2000), text: 'Done' }],
      'Bob-session': [{ type: 'message', thinking: 'Checking. '.repeat(150), text: 'Done' }] },
    createActors(userData) {
      state.caps = createActorCapabilityStore({ dir: userData })
      state.actors = createActorStore({ dir: userData, capabilityStore: state.caps })
      state.actors.initializeProcess('Human'); return state.actors
    },
    createManager(interrupts) {
      state.manager = new RealCodingManager({ setOnChange() {} } as never, interrupts)
      setWorkingLifecycleReader(panelId => state.manager!.getLifecycle(panelId))
      return state.manager
    },
    closeBoards: async () => { await (await import('./boardService')).closeWorkspaceBoards(state.h!.workspaceId) },
    human: actors => ({ actor: actors.actorForSession('human:process')!, sessionKey: 'human:process' }),
    dispatch: (panelId, method, args) => dispatchTeamMethod(scope(panelId), method, args),
  })
  const h = state.h
  Object.assign(h.runtime, { file: {
    readFile: (file: string) => fs.readFile(file, 'utf8'),
    writeFile: async (file: string, text: string) => { await fs.writeFile(file, text); return file },
    mkdir: async (dir: string) => { await fs.mkdir(dir, { recursive: true }) },
    remove: (file: string) => fs.rm(file),
  } })
  await fs.cp(path.resolve('src/agent/profile'), profileFolder(h.userData), { recursive: true })
  setSetting('agentDefaultModel', { provider: 'faux', model: 'faux-1' })
  const parent = h.actors.registerPi(h.workspaceId, 'Lead-session', 'Lead')
  h.actors.bind(parent.id, parent.id); state.caps!.grantCapability(parent.id, 'spawn')
  const caller = { actor: parent, sessionKey: parent.id }
  const board = (await boardOps.create(caller, h.boards, { name: 'Research' })).board!
  await boardOps.settings(caller, h.boards, { board: board.id, stalledAfter: 1 })
  const card = (await boardOps.add(caller, h.boards, { board: board.id, title: 'Read sources' })).card!
  await h.manager.create({ panelId: 'Lead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  const workers: SpawnedWorker[] = []
  for (const name of ['Alice', 'Bob']) {
    const result = await dispatchTeamMethod(scope('Lead-session'), 'cate.agent.spawn', { goal: 'Complete the assigned research', role: 'researcher', name, host: 'pi',
      lifetime: 'persistent', ...(name === 'Alice' ? { cardIds: [card.id] } : { task: 'Think carefully without tools.' }) })
    expect(result, JSON.stringify(result)).toHaveProperty('actorId')
    workers.push(result as SpawnedWorker)
  }
  await vi.waitFor(() => expect(workers.every(worker => isActorWorking(h.actors.getActor(worker.actorId)!, h.workspaceId))).toBe(true))
  expect(h.boards.resolveCard(card.id).read().cards.find(c => c.id === card.id)?.assignee).toBe(workers[0].actorId)
  let now = Date.now()
  const monitor = observeStalled({ store: h.boards, interrupts: h.interrupts, actor: id => h.actors.getActor(id),
    isWorking: isActorWorking, now: () => now, publish() {} })
  try {
    now += 61_000; monitor.evaluate()
    expect(h.interrupts.list()).toHaveLength(1)
    expect(h.interrupts.list()[0]).toMatchObject({ reason: 'stalled', sourceCard: card.id, suppressed: true })
    monitor.evaluate(); expect(h.interrupts.list()).toHaveLength(1)
    await vi.waitFor(() => expect(h.wire.get('Bob-session')?.some(event => event.type === 'agent_settled')).toBe(true), { timeout: 15_000 })
    expect(isActorWorking(h.actors.getActor(workers[1].actorId)!, h.workspaceId)).toBe(false)
    // Bob's result reaches the idle parent asynchronously after Bob settles and
    // starts a turn there; "not working" alone also holds before that turn begins.
    await vi.waitFor(() => expect(h.wire.get('Lead-session')?.some(event => event.type === 'agent_settled')).toBe(true), { timeout: 15_000 })
    await vi.waitFor(() => expect(isActorWorking(h.actors.getActor(parent.id)!, h.workspaceId)).toBe(false), { timeout: 15000 })
    const alice = h.actors.getActor(workers[0].actorId)!
    await boardOps.comment({ actor: alice, sessionKey: alice.id }, h.boards, { card: card.id, text: 'Fresh activity' })
    now = Date.now() + 61_000; monitor.evaluate()
    expect(h.interrupts.list()).toHaveLength(2)
    expect(h.interrupts.list()[1].suppressed).not.toBe(true)
    expect(h.wire.get('Alice-session')?.some(event => event.type === 'tool_execution_start')).toBe(false)
    expect(h.startup.size).toBe(3)
  } finally { monitor.dispose() }
}, 30_000)
