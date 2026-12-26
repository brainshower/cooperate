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
  unnamedPanels: [] as string[],
  panels: [] as Array<Record<string, unknown>>,
  forwarded: [] as Array<Record<string, unknown>>,
  heldBoardReads: new Map<string, { entered: () => void; pending: Promise<void> }>(),
}))
vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) }, BrowserWindow: { fromWebContents: () => null }, ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => state.ipc.set(channel, handler) }, app: { getPath: () => state.h?.userData ?? '/tmp/cate-team-uninitialized', getAppPath: () => process.cwd() } }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./authManager', () => ({ authManager: { setOnChange: vi.fn(), listAvailableModels: async () => [{ provider: 'faux', id: 'faux-1', name: 'Faux' }, { provider: 'faux', id: 'faux-basic', name: 'Basic' }] } }))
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
vi.mock('../../main/interrupts/ipcInterrupts', () => ({ getInterruptStore: () => state.h!.interrupts, humanWindowSessionKey: (event: { sender: unknown }) => { if (event.sender !== sender) throw new Error('Only a Cate window'); return 'human:window:4' }, resolveInterruptPanel: () => undefined }))
vi.mock('../../main/ipc/terminal', () => ({ prepareTerminalWorker: vi.fn(), waitForTerminalWorker: vi.fn(), writeTerminal: vi.fn(), terminateTerminalActorProcess: vi.fn() }))
vi.mock('../../main/windowRegistry', () => ({ onWindowClosed: () => () => {}, broadcastToAll: vi.fn(), getWindow: () => ({ isDestroyed: () => false, webContents: sender }), getActiveMainWindow: () => ({ id: 4, isDestroyed: () => false, webContents: sender }) }))
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => state.panels, subscribeWindowPanelRemoved: () => () => {}, closeWindowPanel: vi.fn((id: string) => { const index = state.panels.findIndex(panel => panel.panelId === id); if (index < 0) return false; state.panels.splice(index, 1); return true }), upsertWindowPanel: (windowId: number, panel: Record<string, unknown>) => { const i = state.panels.findIndex(p => p.panelId === panel.panelId); const next = { ...panel, ownerWindowId: windowId }; if (i < 0) state.panels.push(next); else state.panels[i] = next } }))
vi.mock('../../main/extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission: vi.fn(), authorizeCateInvoke: () => null, forwardToActiveWindow: () => Promise.resolve({ ok: true }), forwardToOwner: (_sender: unknown, payload: unknown) => forward(payload), dispatchCateInvoke: (_invoke: InvokeScope, method: string, args: unknown) => dispatch('human', method, args) }))
vi.mock('../../main/extensions/extensionHostReverse', async original => ({ ...await original<typeof import('../../main/extensions/extensionHostReverse')>(), actorPanelTarget: () => undefined }))
vi.mock('../../main/extensions/workspaceHostApi', () => ({ workspaceCateApi: {
  ensureCateAgentEndpoint: (workspaceId: string, panelId: string) => state.h!.endpoint(workspaceId, panelId),
  claimCateAgentPanel: async () => ({ ok: true }), disposeCateAgentEndpoint: (workspaceId: string, panelId: string) => releaseSessionLocks(`cate-agent:${workspaceId}:${panelId}`),
} }))
vi.mock('./installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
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
import { createJsonStateFile } from '../../main/jsonStateFile'
import { createActorCapabilityStore } from '../../main/actorCapabilityStore'
import { createAgentHistory, type AgentHistory } from '../../main/agents/agentHistory'
import { createAgentOverviewService } from '../../main/agents/agentOverview'
import { CodingManager as RealCodingManager } from './codingManager'
import { createTeamHarness as harness } from './teamHarness.test-support'
import { boardOps, executeBoardOperation } from '../../main/boards/boardOps'
import { dispatchLockMethod } from '../../main/locks/lockHost'
import { getWorkspaceLockStore, releaseSessionLocks } from '../../main/locks/lockStore'
import { dispatchTeamMethod } from '../../main/agents/teamApi'
import { claimPanelAsHuman } from '../../main/extensions/extensionHostReverse'
import { getWorkerResults } from '../../main/agents/workerResults'
import { profileFolder } from './profileSeed'
import { readHistory } from '../../main/boards/history'
import { pauseStore, pauseBlocksMethod } from '../../main/agents/pauseStore'
import { getSetting, setSetting, flushPendingWritesSync } from '../../main/settingsFile'
import { stopPanelWithTeamChoice } from '../../main/agents/stopTeam'
import type { FauxStep } from '../../test/piHarness/fauxExtension'
import type { BoardOperation, BoardOperationMap } from '../../shared/boards'
import type { InvokeScope } from '../../main/extensions/extensionHostHandlers'

const sender = { id: 4, isDestroyed: () => false, send: (_channel: string, envelope: Record<string, unknown>) => state.forwarded.push(envelope) }
const scriptsForNoBoard: Record<string, FauxStep[]> = {}
async function forward(raw: unknown) {
  const payload = raw as { method: string; args: { name?: string } }
  if (payload.method === 'cate.panel.updateOwner' || payload.method === 'cate.team.updateWorkerIdentity') return { ok: true }
  if (payload.method !== 'cate.team.createWorkerPanel') throw new Error(`Unexpected renderer action ${payload.method}`)
  const name = payload.args.name ?? state.unnamedPanels.shift()
  const panelId = `${name}-panel`
  state.panels.push({ panelId, type: 'cateAgent', ownerWindowId: 4, workspaceId: state.h!.workspaceId })
  return { panelId, sessionId: `${name}-session` }
}
function scope(panelId: string): InvokeScope {
  const h = state.h!
  const sessionKey = panelId === 'human' ? h.human.sessionKey : `cate-agent:${h.workspaceId}:${panelId}`
  return { extensionId: 'cate-agent', workspaceId: h.workspaceId, panelId, actorSessionKey: sessionKey,
    caller: 'cate-agent', ownerWebContents: sender as never, forward }
}
async function dispatch(panelId: string, method: string, args: unknown): Promise<unknown> {
  const h = state.h!
  const current = scope(panelId)
  const actor = h.actors.actorForSession(current.actorSessionKey!)!
  if (pauseStore.isPaused(actor.id, h.workspaceId) && pauseBlocksMethod(method, args)) return { ok: false, code: 'paused', message: 'This team is paused. Wait for resume and retry.' }
  if (method === 'cate.board.show') {
    const gate = state.heldBoardReads.get(actor.displayName)
    if (gate) { state.heldBoardReads.delete(actor.displayName); gate.entered(); await gate.pending }
  }
  if (method.startsWith('cate.board.')) {
    const result = await executeBoardOperation({ actor, sessionKey: current.actorSessionKey! }, h.boards,
      method.slice('cate.board.'.length) as BoardOperation, args as BoardOperationMap[BoardOperation])
    // This fixture dispatches directly to boardOps, bypassing the production IPC recorder.
    // Mirror one successful read so the restart case exercises durable resource history.
    if (actor.displayName === 'HistoryWorker' && method === 'cate.board.show' && (result as { ok?: boolean }).ok !== false) {
      const boardId = (args as { board: string }).board
      agentHistory.resource(actor.id, { key: `board:${boardId}`, type: 'board', name: h.boards.resolveBoard(boardId).read().board.name, open: false }, 'read', { tool: 'board_show' })()
    }
    return result
  }
  if (method.startsWith('cate.lock.')) return dispatchLockMethod(h.workspaceId, { actorId: actor.id, sessionKey: current.actorSessionKey! }, method, args)
  return dispatchTeamMethod(current, method, args)
}

afterAll(async () => {
  await state.h?.cleanup()
  await watchPool.closeAll()
})
beforeAll(async () => {
  const scripts = scriptsForNoBoard
  state.h = await harness({ scripts, preserveFauxModel: true,
    extensions: ['src/agent/extensions/cooperate-kanban/index.ts', 'src/agent/extensions/cooperate-team/index.ts', 'src/agent/extensions/cooperate-agent-wait/index.ts', 'src/agent/extensions/cooperate-ask-user/index.ts', 'src/agent/extensions/cooperate-lock/index.ts', 'src/agent/extensions/cooperate-browser/index.ts', 'src/agent/extensions/cooperate-file-observation/index.ts'],
    createActors(userData) {
      state.caps = createActorCapabilityStore({ dir: userData })
      state.actors = createActorStore({ dir: userData, capabilityStore: state.caps })
      state.actors.initializeProcess('Human')
      return state.actors
    },
    createManager(interrupts) { state.manager = new RealCodingManager({ setOnChange() {} } as never, interrupts); return state.manager },
    closeBoards: async () => {
      await (await import('../../main/boards/boardService')).closeWorkspaceBoards(state.h!.workspaceId)
      flushAgentHistory()
    },
    human: actors => ({ actor: actors.actorForSession('human:process')!, sessionKey: 'human:process' }), dispatch,
  })
  const h = state.h
  await (await import('../../main/boards/boardService')).getWorkspaceBoards(h.workspaceId)
  setSetting('agentDefaultModel', { provider: 'faux', model: 'faux-1' })
  Object.assign(h.runtime, { file: {
    readFile: (file: string) => fs.readFile(file, 'utf8'),
    writeFile: async (file: string, text: string) => { await fs.writeFile(file, text); return file },
    mkdir: async (dir: string) => { await fs.mkdir(dir, { recursive: true }) },
    remove: (file: string) => fs.rm(file, { recursive: true }),
    stat: async (file: string) => { const stat = await fs.stat(file); return { isFile: stat.isFile(), isDirectory: stat.isDirectory() } },
    watch: (root: string, callback: import('../../runtime/capabilities/fileWatcher').FsWatchListener) => watchPool.subscribe(root, callback),
  } })
  await fs.cp(path.resolve('src/agent/profile'), profileFolder(h.userData), { recursive: true })
}, 20_000)


import { createWatchPool } from '../../runtime/capabilities/fileWatcher'
import { agentActivity } from '../../main/agents/agentActivity'
import { agentOverview } from '../../main/agents/agentOverviewRuntime'
import { agentHistory, flushAgentHistory } from '../../main/agents/agentHistoryRuntime'
import { idDigest } from '../../main/idDigest'
const watchPool = createWatchPool(() => new Set(['node_modules']))
async function primary(name: string, script: FauxStep[]) {
  const h = state.h!
  const panelId = `${name}-session`
  scriptsForNoBoard[panelId] = script
  const actor = h.actors.registerPi(h.workspaceId, panelId, name, { workspaceId: h.workspaceId, host: 'pi' })
  h.actors.bind(actor.id, actor.id)
  state.caps!.grantCapability(actor.id, 'spawn')
  await h.manager.create({ panelId, workspaceId: h.workspaceId, cwd: h.workspacePath, workspaceRoot: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt(panelId, 'Complete the scripted check')
  return { actor, panelId }
}
const settled = async (panel: string) => vi.waitFor(() => expect(state.h!.manager.getLifecycle(panel)?.state, JSON.stringify(state.h!.wire.get(panel)?.filter(event => event.type === 'agent_settled' || event.type === 'message_end').slice(-3))).toBe('settled'), { timeout: 10000, interval: 20 })

test('T-I-001 T-I-002 T-I-014 real Pi goals persist, a worker cannot re-goal itself, and it can inspect a sibling by name', async () => {
  const h = state.h!
  scriptsForNoBoard['GoalChild-session'] = [
    { type: 'tool', name: 'set_goal', args: { goal: 'Forbidden replacement' }, resultIncludes: "A sub-agent's goal is set by", then: '', continue: true },
    { type: 'tool', name: 'agent_overview', args: { actor: 'GoalSibling' }, resultIncludes: 'Sibling headline', then: 'Sibling overview received.' },
  ]
  scriptsForNoBoard['GoalSibling-session'] = [{ type: 'message', text: 'Done with research.' }]
  const { actor, panelId } = await primary('GoalParent', [
    { type: 'tool', name: 'set_goal', args: { goal: 'Compare the evidence' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'spawn_agent', args: { workers: [
      { name: 'GoalSibling', role: 'researcher', goal: 'Sibling headline', task: 'Read evidence' },
      { name: 'GoalChild', role: 'researcher', goal: 'Child headline', task: 'Read evidence' },
    ] }, resultIncludes: '', then: 'Workers launched.' },
  ])
  await settled(panelId)
  const child = h.actors.listActors().find(a => a.displayName === 'GoalChild')!
  expect(child.goal).toBe('Child headline')
  expect(child.goalSetAt).toBe(child.createdAt)
  expect(agentOverview.get(actor.id).goal).toBe('Compare the evidence')
  const siblingOverview = h.wire.get('GoalChild-session')!.find(e => e.type === 'tool_execution_end' && JSON.stringify(e).includes('GoalSibling'))
  expect(siblingOverview).toBeDefined()
  expect(JSON.stringify(siblingOverview)).toContain('Sibling headline')
  expect(h.wire.get('GoalChild-session')!.some(e => e.type === 'message_end' && JSON.stringify(e).includes('Sibling overview received.'))).toBe(true)
  h.actors.flushSync()
  expect(createActorStore({ dir: h.userData }).getActor(child.id)?.goal).toBe('Child headline')
}, 30000)

test('T-I-008 actor pause lets an in-flight worker turn finish, blocks writes, permits reads, and leaves its sibling working', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Actor pause evidence', template: 'todo' })).board!
  const workerId = `cate-agent:${h.workspaceId}:PausedStateWorker-session`
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Pause this write' })).card!
  const done = h.boards.resolveBoard(board.id).read().board.columns.find(column => column.terminal)!
  const holdRead = (name: string) => {
    let entered!: () => void; let release!: () => void
    const seen = new Promise<void>(resolve => { entered = resolve })
    const pending = new Promise<void>(resolve => { release = resolve })
    state.heldBoardReads.set(name, { entered, pending })
    return { seen, release }
  }
  const workerRead = holdRead('PausedStateWorker')
  const siblingRead = holdRead('StillWorkingSibling')
  scriptsForNoBoard['PausedStateWorker-session'] = [
    { type: 'tool', name: 'board_show', args: { board: board.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'board_show', args: { board: board.id }, resultIncludes: 'Actor pause evidence', then: 'The read succeeded while paused.' },
    { type: 'tool', name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Moved the card after resume' }, resultIncludes: 'Outcome recorded', then: 'Done.' },
  ]
  scriptsForNoBoard['StillWorkingSibling-session'] = [
    { type: 'tool', name: 'board_show', args: { board: board.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Independent sibling work finished' }, resultIncludes: 'Outcome recorded', then: 'Done.' },
  ]
  const { actor: parent } = await primary('PausedStateParent', [
    { type: 'tool', name: 'spawn_agent', args: { workers: [
      { name: 'PausedStateWorker', role: 'writer', goal: 'Move the assigned card', task: 'Inspect then move the assigned card.' },
      { name: 'StillWorkingSibling', role: 'researcher', goal: 'Inspect the board', task: 'Inspect independently.' },
    ], timeoutMs: 25 }, resultIncludes: 'pending', then: 'Both workers are active.' },
  ])
  try {
    await Promise.all([workerRead.seen, siblingRead.seen])
    await boardOps.assign(h.human, h.boards, { card: card.id, actor: workerId })
    expect(agentOverview.get(workerId)).toMatchObject({ status: 'working', pause: undefined })
    pauseStore.set(h.workspaceId, { actor: workerId }, true)
    expect(agentOverview.get(workerId).pause).toBe('pausing')
    workerRead.release()
    await settled('PausedStateWorker-session')
    expect(agentOverview.get(workerId)).toMatchObject({ pause: 'paused' })
    expect(agentOverview.get(`cate-agent:${h.workspaceId}:StillWorkingSibling-session`).status).toBe('working')
    const wire = h.wire.get('PausedStateWorker-session')!
    expect(wire.some(event => event.type === 'tool_execution_end' && JSON.stringify(event).includes('paused'))).toBe(true)
    expect(wire.some(event => event.type === 'message_end' && JSON.stringify(event).includes('The read succeeded while paused.'))).toBe(true)
    expect((await h.boards.resolveCard(card.id).readCard(card.id)).status).toBe(card.status)
    pauseStore.set(h.workspaceId, { actor: workerId }, false)
    await vi.waitFor(() => expect((agentOverview.get(workerId).status)).toBe('closed'), { timeout: 15000 })
    expect((await h.boards.resolveCard(card.id).readCard(card.id)).status).toBe(done.id)
    expect(agentOverview.get(parent.id).subAgents.map(child => child.actor.name)).toContain('PausedStateWorker')
  } finally {
    workerRead.release(); siblingRead.release()
    pauseStore.set(h.workspaceId, { actor: workerId }, false)
    state.heldBoardReads.delete('PausedStateWorker'); state.heldBoardReads.delete('StillWorkingSibling')
  }
}, 30000)

test('T-I-004 a real two-worker parent waits after its turn, wakes for worker returns, then becomes idle', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Status evidence', template: 'todo' })).board!
  // The parent handles each return by reading a board, held here so its turn stays open while it is checked.
  const holdParent = () => {
    let entered!: () => void; let release!: () => void
    const awake = new Promise<void>(resolve => { entered = resolve })
    const pending = new Promise<void>(resolve => { release = resolve })
    state.heldBoardReads.set('StatusParent', { entered, pending })
    return { awake, release }
  }
  for (const name of ['StatusOne', 'StatusTwo']) scriptsForNoBoard[`${name}-session`] = [
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: `${name}: finish?`, options: [{ label: 'Yes' }] }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: `${name} finished` }, resultIncludes: 'Outcome recorded', then: 'Done.' },
  ]
  const { actor, panelId } = await primary('StatusParent', [
    { type: 'tool', name: 'spawn_agent', args: { workers: ['StatusOne', 'StatusTwo'].map(name => ({ name, role: 'researcher', goal: `${name} status`, task: 'Wait for approval then finish.' })), timeoutMs: 25 }, resultIncludes: 'pending', then: 'I will wait for the workers.' },
    { type: 'tool', name: 'board_show', args: { board: board.id }, resultIncludes: '', then: 'First return handled.' },
    { type: 'tool', name: 'board_show', args: { board: board.id }, resultIncludes: '', then: 'Second return handled.' },
  ])
  await vi.waitFor(() => expect(h.interrupts.listAllPending().filter(record => ['StatusOne', 'StatusTwo'].includes(record.actor.displayName))).toHaveLength(2), { timeout: 15000 })
  await settled(panelId)
  expect(agentOverview.get(actor.id)).toMatchObject({ status: 'waiting-on-sub-agents', activityKind: 'wait' })
  const questions = h.interrupts.listAllPending().filter(record => ['StatusOne', 'StatusTwo'].includes(record.actor.displayName))
  const first = questions.find(record => record.actor.displayName === 'StatusOne')!
  const firstReturn = holdParent()
  h.manager.uiResponse('StatusOne-session', { id: first.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
  await firstReturn.awake
  expect(agentOverview.get(actor.id).status).toBe('working')
  firstReturn.release()
  await settled(panelId)
  expect(agentOverview.get(actor.id).status).toBe('waiting-on-sub-agents')
  const second = questions.find(record => record.actor.displayName === 'StatusTwo')!
  const secondReturn = holdParent()
  h.manager.uiResponse('StatusTwo-session', { id: second.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
  await secondReturn.awake
  expect(agentOverview.get(actor.id).status).toBe('working')
  secondReturn.release()
  await settled(panelId)
  await vi.waitFor(() => expect(agentOverview.get(actor.id).status).toBe('idle'), { timeout: 15000 })
  expect(agentOverview.get(actor.id).subAgents.map(child => child.status)).toEqual(['closed', 'closed'])
}, 30000)

test('T-I-005 real final question needs input without an interrupt, and a new prompt clears it', async () => {
  const h = state.h!
  const { actor, panelId } = await primary('Question', [{ type: 'message', text: 'Which option do you want?' }, { type: 'message', text: 'The answer is recorded.' }])
  await settled(panelId)
  expect(agentOverview.get(actor.id)).toMatchObject({ status: 'needs-input', activity: 'Which option do you want?' })
  expect(h.interrupts.listPending().filter(i => i.actor.id === actor.id)).toEqual([])
  await h.manager.prompt(panelId, 'Use the first')
  expect(agentActivity.get(actor.id).question).toBeNull()
  await settled(panelId)
  expect(agentOverview.get(actor.id).status).toBe('idle')
}, 15000)

test('T-I-006 real provider failure is inspectable and the next prompt recovers', async () => {
  const h = state.h!
  const { actor, panelId } = await primary('Failure', [{ type: 'message', stopReason: 'error', errorMessage: 'Provider unavailable' }, { type: 'message', text: 'Recovered.' }])
  await vi.waitFor(() => expect(agentOverview.get(actor.id)).toMatchObject({ status: 'failed', failure: { source: 'turn-error', text: 'Provider unavailable' } }))
  await h.manager.prompt(panelId, 'Try again')
  await settled(panelId)
  expect(agentOverview.get(actor.id).status).toBe('idle')
}, 15000)

test('T-I-006 a real failed worker return preserves its reported diagnostic and tool provenance', async () => {
  const h = state.h!
  scriptsForNoBoard['ReportedFailure-session'] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'failed', summary: 'The source archive is corrupt.' }, resultIncludes: 'Outcome recorded', then: 'Could not finish the research.' }]
  const { panelId } = await primary('FailureParent', [{ type: 'tool', name: 'spawn_agent', args: { workers: [{ name: 'ReportedFailure', role: 'researcher', goal: 'Inspect the source archive', task: 'Read the source and report the failure' }] }, resultIncludes: '', then: 'Failure received.' }])
  await settled(panelId)
  const child = h.actors.listActors().find(actor => actor.displayName === 'ReportedFailure')!
  expect(agentOverview.get(child.id)).toMatchObject({ status: 'closed', outcome: 'failed', failure: { source: 'reported', text: 'The source archive is corrupt.', toolCallId: 'scripted-tool' } })
}, 15000)

test('T-I-007 an unexpected real Pi exit stays failed and inspectable', async () => {
  const h = state.h!
  const { actor, panelId } = await primary('ProcessExit', [{ type: 'tool', name: 'bash', args: { command: 'sleep 10' }, resultIncludes: '', then: 'Finished.' }])
  await vi.waitFor(() => expect(agentActivity.get(actor.id).tools.size).toBe(1))
  h.runtime.agent.stop(h.startup.get(panelId)!.effective.id)
  await vi.waitFor(() => expect(agentOverview.get(actor.id)).toMatchObject({ status: 'failed', failure: { source: 'turn-error', text: expect.stringContaining('process') } }))
  expect(h.actors.getActor(actor.id)?.endedAt).toBeUndefined()
}, 15000)

test('T-I-009 T-I-011 real read, write and edit calls produce activity and durable file markers', async () => {
  const h = state.h!
  const existing = path.join(h.workspacePath, 'existing.md'); const created = path.join(h.workspacePath, 'created.md'); const read = path.join(h.workspacePath, 'read.md')
  await fs.writeFile(existing, 'original'); await fs.writeFile(read, 'private document contents')
  const lines: string[] = []
  const event = agentActivity.event.bind(agentActivity)
  const spy = vi.spyOn(agentActivity, 'event').mockImplementation((...args) => {
    event(...args)
    if (args[1].type === 'tool_execution_start') lines.push(agentActivity.get(args[0]).activity ?? '')
  })
  const { actor, panelId } = await primary('Files', [
    { type: 'tool', name: 'write', args: { path: created, content: 'new text' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'edit', args: { path: existing, oldText: 'original', newText: 'updated' }, resultIncludes: '', then: '', continue: true },
    { type: 'read', path: read, then: 'private document contents' },
  ])
  await settled(panelId)
  spy.mockRestore()
  expect(lines).toEqual(['Writing created.md', 'Editing existing.md', 'Reading read.md'])
  await vi.waitFor(() => expect(agentOverview.get(actor.id).files).toHaveLength(3))
  expect(agentOverview.get(actor.id).files.map(f => [f.path, f.marker])).toEqual([[read, 'read'], [existing, 'edit'], [created, 'write']])
  expect(JSON.stringify(agentOverview.get(actor.id))).not.toContain('private document contents')
  expect(h.wire.get(panelId)!.some(event => event.type === 'extension_ui_request' && event.statusKey === 'cate:file-observation:v1')).toBe(true)
  expect(JSON.stringify(state.forwarded)).not.toContain('cate:file-observation:v1')
  await expect(fs.readFile(existing, 'utf8')).resolves.toBe('updated')
  flushAgentHistory()
  expect(agentHistory.get(actor.id).files.every(file => !file.live)).toBe(true)
}, 15000)

test('T-I-011 delayed Pi transport preserves creation classification after the file already exists', async () => {
  const h = state.h!
  const file = path.join(h.workspacePath, 'delayed-created.md')
  const original = h.runtime.agent.start
  const held: Array<() => void> = []
  h.runtime.agent.start = (options, onLine, onExit) => original.call(h.runtime.agent, options, (id, line) => {
    const event = JSON.parse(line)
    if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end' || event.type === 'extension_ui_request' && event.statusKey === 'cate:file-observation:v1') {
      held.push(() => onLine(id, line))
    } else onLine(id, line)
  }, onExit)
  try {
    const { actor, panelId } = await primary('DelayedFiles', [{ type: 'tool', name: 'write', args: { path: file, content: 'written before delivery' }, resultIncludes: '', then: 'Created the file.' }])
    await settled(panelId)
    await expect(fs.readFile(file, 'utf8')).resolves.toBe('written before delivery')
    for (const deliver of held) deliver()
    await vi.waitFor(() => expect(agentOverview.get(actor.id).files).toEqual([expect.objectContaining({ path: file, marker: 'write', live: undefined })]))
    expect(JSON.stringify(state.forwarded)).not.toContain('cate:file-observation:v1')
  } finally { h.runtime.agent.start = original }
}, 15000)

test('T-I-012 real bash window records workspace writes and respects exclusions', async () => {
  const h = state.h!
  const existing = path.join(h.workspacePath, 'bash-existing.md')
  await fs.writeFile(existing, 'original')
  const { actor, panelId } = await primary('Bash', [{ type: 'tool', name: 'bash', args: { command: 'sleep 0.2; touch bash-new.md; echo x >> bash-existing.md; mkdir -p node_modules/pkg; touch node_modules/pkg/ignored' }, resultIncludes: '', then: 'Files changed.' }])
  await settled(panelId)
  await vi.waitFor(() => expect(agentOverview.get(actor.id).files.some(f => f.path.endsWith('/bash-new.md') && f.marker === 'write')).toBe(true))
  expect(agentOverview.get(actor.id).files.find(f => f.path === existing)?.marker).toBe('edit')
  expect(agentOverview.get(actor.id).files.some(f => f.path.includes('node_modules'))).toBe(false)
}, 15000)

test('T-I-013 a closed real worker retains persisted resources and files after process initialization and continuation', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'History board', template: 'todo' })).board!
  const file = path.join(h.workspacePath, 'history-evidence.md')
  await fs.writeFile(file, 'Evidence that must not appear in the overview')
  scriptsForNoBoard['HistoryWorker-session'] = [
    { type: 'tool', name: 'board_show', args: { board: board.id }, resultIncludes: '', then: '', continue: true },
    // Assistant summaries may appear as activity; verify the read without echoing file contents into that summary.
    { type: 'tool', name: 'read', args: { path: file }, resultIncludes: 'Evidence that must not appear in the overview', then: 'History evidence read.' },
    { type: 'message', text: 'Continuing the same worker session.' },
  ]
  const { panelId } = await primary('HistoryParent', [
    { type: 'tool', name: 'spawn_agent', args: { workers: [{ name: 'HistoryWorker', role: 'researcher', goal: 'Inspect history evidence', task: 'Read the board and file.', lifetime: 'persistent' }], timeoutMs: 25 }, resultIncludes: 'pending', then: 'Worker inspected evidence.' },
    // If the 25ms wait expires, the completed worker legitimately wakes its parent.
    { type: 'message', text: 'Worker completion acknowledged.' },
  ])
  const workerId = `cate-agent:${h.workspaceId}:HistoryWorker-session`
  await settled(panelId)
  expect(h.actors.getActor(workerId)).toBeDefined()
  await vi.waitFor(() => expect(h.actors.getActor(workerId)?.endedAt).toBeDefined(), { timeout: 10000 })
  await vi.waitFor(() => expect(agentOverview.get(workerId)).toMatchObject({
    resources: [expect.objectContaining({ key: `board:${board.id}`, name: 'History board', access: 'read' })],
    files: [expect.objectContaining({ path: file, marker: 'read' })],
  }))
  flushAgentHistory()
  h.actors.flushSync()
  const persistedPath = path.join(h.userData, 'agent-overview', encodeURIComponent(h.workspaceId), `${idDigest(workerId)}.json`)
  const persisted = JSON.parse(await fs.readFile(persistedPath, 'utf8')) as { resources: Array<{ key: string; live?: string }>; files: Array<{ path: string; live?: string }> }
  expect(persisted.resources).toEqual([expect.objectContaining({ key: `board:${board.id}` })])
  expect(persisted.files).toEqual([expect.objectContaining({ path: file })])
  expect(JSON.stringify(persisted)).not.toContain('"live"')
  h.actors.initializeProcess('Human')
  h.actors.flushSync()
  const closed = agentOverview.get(workerId)
  expect(closed.status).toBe('closed')
  expect(closed.resources).toEqual(persisted.resources)
  expect(closed.files).toEqual(persisted.files)
  const reloadedActors = createActorStore({ dir: h.userData })
  const reloadedHistory = createAgentHistory(id => createJsonStateFile<AgentHistory>({
    dir: path.join(h.userData, 'agent-overview', encodeURIComponent(h.workspaceId)), filename: `${idDigest(id)}.json`,
    defaults: { resources: [], files: [] },
    normalize: (raw, defaults) => {
      const value = raw as AgentHistory | null
      return value && Array.isArray(value.resources) && Array.isArray(value.files) ? value : defaults
    },
  }).load())
  const reloadedOverview = createAgentOverviewService({
    actors: () => reloadedActors.listActors(), activity: agentActivity, lifecycle: () => undefined,
    paused: () => false, interrupts: () => [], panel: () => ({ open: false }), history: actor => reloadedHistory.get(actor.id),
  })
  expect(reloadedOverview.get(workerId)).toMatchObject({ status: 'closed', resources: persisted.resources, files: persisted.files })
  const hostLock = h.locks.list({ resource: 'panel:HistoryWorker-panel' })[0]
  if (hostLock) h.locks.release(hostLock.id, { actorId: hostLock.holderActorId, sessionKey: hostLock.sessionKey })
  expect(claimPanelAsHuman(h.workspaceId, 'HistoryWorker-panel')).toMatchObject({ ok: true, owner: h.human.actor.id })
  scriptsForNoBoard['HistoryWorker-session'] = [{ type: 'message', text: 'Continuing the same worker session.' }]
  await h.manager.create({ panelId: 'HistoryWorker-session', askerPanelId: 'HistoryWorker-panel', workspaceId: h.workspaceId, cwd: h.workspacePath, workspaceRoot: h.workspacePath,
    actorDisplayName: 'HistoryWorker', model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('HistoryWorker-session', 'Continue this worker')
  await settled('HistoryWorker-session')
  const continued = agentOverview.get(workerId)
  expect(continued.actor.id).toBe(workerId)
  expect(continued.resources).toEqual(closed.resources)
  expect(continued.files).toEqual(closed.files)
  expect(h.wire.get('HistoryWorker-session')!.some(event => event.type === 'message_end' && JSON.stringify(event).includes('Continuing the same worker session.'))).toBe(true)
  expect(JSON.stringify(continued)).not.toContain('Evidence that must not appear in the overview')
}, 30000)
