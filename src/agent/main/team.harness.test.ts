// Test Plans: phase-5-multi-agent-research §4.2, pi-agent-panel §4.3.2, pi-agent-panel §4.3.9
import { afterAll, beforeAll, expect, it, vi, test } from 'vitest'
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
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => state.panels, subscribeWindowPanels: () => () => {}, subscribeWindowPanelRemoved: () => () => {}, closeWindowPanel: vi.fn((id: string) => { const index = state.panels.findIndex(panel => panel.panelId === id); if (index < 0) return false; state.panels.splice(index, 1); return true }), upsertWindowPanel: (windowId: number, panel: Record<string, unknown>) => { const i = state.panels.findIndex(p => p.panelId === panel.panelId); const next = { ...panel, ownerWindowId: windowId }; if (i < 0) state.panels.push(next); else state.panels[i] = next } }))
vi.mock('../../main/extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission: vi.fn(), authorizeCateInvoke: () => null, forwardToActiveWindow: () => Promise.resolve({ ok: true }), forwardToOwner: (_sender: unknown, payload: unknown) => forward(payload), dispatchCateInvoke: (invoke: InvokeScope, method: string, args: unknown) => reverseDispatch(invoke, method, args) }))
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
import { boardOps, executeBoardOperation } from '../../main/boards/boardOps'
import { dispatchLockMethod } from '../../main/locks/lockHost'
import { getWorkspaceLockStore, releaseSessionLocks } from '../../main/locks/lockStore'
import { dispatchTeamMethod } from '../../main/agents/teamApi'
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
  if (panelId === 'Takeover-session' && (method.startsWith('cate.browser.') || method.startsWith('cate.panel.'))) return reverseRequest(panelId, method, args)
  if (method.startsWith('cate.board.')) return executeBoardOperation({ actor, sessionKey: current.actorSessionKey! }, h.boards,
    method.slice('cate.board.'.length) as BoardOperation, args as BoardOperationMap[BoardOperation])
  if (method.startsWith('cate.lock.')) return dispatchLockMethod(h.workspaceId, { actorId: actor.id, sessionKey: current.actorSessionKey! }, method, args)
  return dispatchTeamMethod(current, method, args)
}

afterAll(async () => {
  await state.h?.cleanup()
})
beforeAll(async () => {
  const scripts = scriptsForNoBoard
  state.h = await harness({ scripts, preserveFauxModel: true, settingsByPanel: { 'StatsCompaction-session': { compaction: { enabled: true, reserveTokens: 127000, keepRecentTokens: 100 } } },
    extensions: ['src/agent/extensions/cooperate-kanban/index.ts', 'src/agent/extensions/cooperate-team/index.ts', 'src/agent/extensions/cooperate-agent-wait/index.ts', 'src/agent/extensions/cooperate-ask-user/index.ts', 'src/agent/extensions/cooperate-lock/index.ts', 'src/agent/extensions/cooperate-browser/index.ts'],
    createActors(userData) {
      state.caps = createActorCapabilityStore({ dir: userData })
      state.actors = createActorStore({ dir: userData, capabilityStore: state.caps })
      state.actors.initializeProcess('Human')
      return state.actors
    },
    createManager(interrupts) { state.manager = new RealCodingManager({ setOnChange() {} } as never, interrupts); return state.manager },
    closeBoards: async () => { await (await import('../../main/boards/boardService')).closeWorkspaceBoards(state.h!.workspaceId) },
    human: actors => ({ actor: actors.actorForSession('human:process')!, sessionKey: 'human:process' }), dispatch,
  })
  const h = state.h
  await (await import('../../main/boards/boardService')).getWorkspaceBoards(h.workspaceId)
  setSetting('agentDefaultModel', { provider: 'faux', model: 'faux-1' })
  // Production validates every file op against the caller's workspace scope. The
  // fixture lives under tmp, which real validation always allows, so enforce the
  // scope here: an unscoped spawn path must fail as it does in the app.
  const scoped = (file: string, access?: { scopeId?: string }) => {
    if (access?.scopeId !== h.workspaceId) throw new Error(`Access denied: path "${file}" is outside allowed directories`)
  }
  Object.assign(h.runtime, { file: {
    stat: async (file: string, access?: { scopeId?: string }) => { scoped(file, access); const entry = await fs.stat(file); return { isFile: entry.isFile(), isDirectory: entry.isDirectory() } },
    readFile: async (file: string, access?: { scopeId?: string }) => { scoped(file, access); return fs.readFile(file, 'utf8') },
    readRange: async (file: string, offset: number, length: number, access?: { scopeId?: string }) => { scoped(file, access); const all = await fs.readFile(file); return { data: all.subarray(offset, offset + length), size: all.length } },
    writeFile: async (file: string, text: string, access?: { scopeId?: string }) => { scoped(file, access); await fs.writeFile(file, text); return file },
    mkdir: async (dir: string, access?: { scopeId?: string }) => { scoped(dir, access); await fs.mkdir(dir, { recursive: true }) },
    remove: async (file: string, access?: { scopeId?: string }) => { scoped(file, access); await fs.rm(file) },
  } })
  await fs.cp(path.resolve('src/agent/profile'), profileFolder(h.userData), { recursive: true })
}, 20_000)

test('T-I-5.2.01 T-U-5.2.48 T-U-5.2.52: a real orchestrator spawns two real workers that write cards and return typed outcomes', async () => {
  const h = state.h!
  const scripts = scriptsForNoBoard
  const parent = h.actors.registerPi(h.workspaceId, 'Lead-session', 'Lead')
  h.actors.bind(parent.id, parent.id)
  state.caps!.grantCapability(parent.id, 'spawn')
  const parentCaller = { actor: parent, sessionKey: parent.id }
  const board = (await boardOps.create(parentCaller, h.boards, { name: 'Research', template: 'todo' })).board!
  const first = (await boardOps.add(parentCaller, h.boards, { board: board.id, title: 'Source A' })).card!
  const second = (await boardOps.add(parentCaller, h.boards, { board: board.id, title: 'Source B' })).card!
  const done = h.boards.resolveBoard(board.id).read().board.columns.find(column => column.terminal)!
  for (const [name, card] of [['Alpha', first], ['Beta', second]] as const) scripts[`${name}-session`] = [
    { type: 'tool', name: 'board_comment', args: { card: card.id, text: `${name} found evidence` }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: `${name} completed its research` }, resultIncludes: '', then: `${name} finished` },
  ]
  scripts['Lead-session'] = [{ type: 'tool', name: 'spawn_agent', args: { workers: [
    { goal: 'Complete the assigned research', name: 'Alpha', role: 'researcher', cardIds: [first.id], persona: 'Be precise.' },
    { goal: 'Complete the assigned research', name: 'Beta', role: 'researcher', cardIds: [second.id] },
  ] }, resultIncludes: 'done', then: 'Both researchers returned.' }]
  await h.manager.create({ panelId: 'Lead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('Lead-session', 'Research both sources')
  await vi.waitFor(() => expect(h.wire.get('Lead-session')?.some(event => event.type === 'tool_execution_end')).toBe(true), { timeout: 15000 })
  const toolResult = h.wire.get('Lead-session')!.find(event => event.type === 'tool_execution_end')!.result as { content: Array<{ text: string }> }
  const result = JSON.parse(toolResult.content[0].text).result as Array<{ actorId: string; outcome: string; summary: string; cards: string[]; usage: { total: number } }>
  expect(result, JSON.stringify(result)).toHaveLength(2)
  expect(result.map(worker => worker.outcome)).toStrictEqual(['done', 'done'])
  // Role resolution mirrored the profile through the workspace-scoped runtime.
  const mirror = path.join(h.workspacePath, '.cooperate', 'agent', 'agents', '.profile-mirror.json')
  expect(JSON.parse(await fs.readFile(mirror, 'utf8'))).toStrictEqual(expect.arrayContaining([expect.stringContaining('researcher')]))
  const snapshot = h.boards.resolveBoard(board.id).read()
  expect(snapshot.cards.every(card => card.status === done.id)).toBe(true)
  const writtenCards = await Promise.all(snapshot.cards.map(card => h.boards.resolveCard(card.id).readCard(card.id)))
  expect(writtenCards.flatMap(card => card.comments.map(comment => comment.text))).toStrictEqual(expect.arrayContaining(['Alpha found evidence', 'Beta found evidence']))
  expect(result.map(worker => worker.summary)).toStrictEqual(['Alpha completed its research', 'Beta completed its research'])
  for (const name of ['Alpha', 'Beta']) {
    await expect(h.systemPrompt(`${name}-session`)).resolves.toContain('Work only the assigned task, map nodes, or board cards.')
    expect(h.startup.get(`${name}-session`)!.requested.env!.COOPERATE_PANEL_ID).toBe(`${name}-panel`)
    expect(getWorkspaceLockStore(h.workspaceId).list({ resource: `panel:${name}-panel` })[0]).toMatchObject({ holderActorId: parent.id, sessionKey: parent.id })
  }
  const prompt = await h.systemPrompt('Alpha-session')
  expect(prompt).toContain('Be precise.')
  expect(h.startup.get('Alpha-session')!.requested.args).toContain('--system-prompt')
  expect(JSON.parse(h.startup.get('Alpha-session')!.requested.env!.COOPERATE_ALLOWED_TOOLS)).toContain('bash')
  for (const worker of result) {
    expect(h.actors.getActor(worker.actorId)).toMatchObject({ parentActorId: parent.id, outcome: 'done', outcomeSummary: worker.summary })
    expect(state.caps!.hasCapability(parent.id, 'terminate', worker.actorId)).toBe(true)
    expect(state.caps!.hasCapability(worker.actorId, 'spawn')).toBe(false)
    expect(worker.cards).toHaveLength(1)
    expect((await h.boards.resolveCard(worker.cards[0]).readCard(worker.cards[0])).assignee).toBe(worker.actorId)
    expect(worker.usage.total).toBeGreaterThan(0)
    expect(h.actors.getActor(worker.actorId)?.usage).toStrictEqual(worker.usage)
    const { readChatEvents } = await import('./chatEvents')
    const own = (await readChatEvents(h.actors.getActor(worker.actorId)!.chatSessionFile!, { scopeId: h.workspaceId })).trim().split('\n').map(line => JSON.parse(line))
    expect(own.filter(row => row.data.kind === 'snapshot' && row.data.trigger === 'final')).toHaveLength(1)
    expect(own.at(-1).data).toMatchObject({ kind: 'snapshot', trigger: 'final', outcome: 'done' })

  }
  h.actors.flushSync()
  const saved = JSON.parse(await fs.readFile(path.join(h.userData, 'actors.json'), 'utf8'))
  expect(saved.actors.filter((actor: { outcome?: string }) => actor.outcome === 'done')).toHaveLength(2)
  expect((await getWorkerResults()).result(result[0].actorId)?.outcomeSource).toBe('declared')
}, 30_000)

test('T-I-5.2.19 three no-board workers retain final metadata after reloading actors from disk', async () => {
  const h = state.h!
  const names = ['NoBoard1', 'NoBoard2', 'NoBoard3']
  // The fixture holds the scripts object; prepare another real session through its runtime.
  for (const name of names) scriptsForNoBoard[`${name}-session`] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: `${name} answered its brief` }, resultIncludes: '', then: 'Complete' }]
  const result = await dispatch('human', 'cate.agent.spawnMany', { workers: names.map(name => ({ goal: 'Complete the assigned research', name, role: 'researcher', task: 'Answer this brief without a board.' })) }) as Array<{ actorId: string }>
  expect(result, JSON.stringify(result)).toHaveLength(3)
  h.actors.flushSync()
  const reloaded = createActorStore({ dir: h.userData, capabilityStore: state.caps })
  for (const worker of result) expect(reloaded.getActor(worker.actorId)).toMatchObject({ goal: 'Complete the assigned research',
    parentActorId: h.human.actor.id, role: 'researcher', model: 'faux/faux-1', outcome: 'done',
    endedAt: expect.any(String), outcomeSummary: expect.stringContaining('answered its brief'),
  })
}, 30_000)

test('T-U-127 T-I-5.2.15 T-U-5.2.33: human steering yields a real fan-out, replies before workers finish, then resumes agent_wait', async () => {
  const h = state.h!
  const names = ['Waiting1', 'Waiting2']
  for (const name of names) scriptsForNoBoard[`${name}-session`] = [
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'May I finish?', options: [{ label: 'Proceed' }, { label: 'Wait' }] }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: `${name} finished after permission` }, resultIncludes: '', then: 'Finished' },
  ]
  const workerIds = names.map(name => `cate-agent:${h.workspaceId}:${name}-session`)
  scriptsForNoBoard['YieldLead-session'] = [
    { type: 'tool', name: 'spawn_agent', args: { workers: names.map(name => ({ goal: 'Complete the assigned research', name, role: 'researcher', task: 'Ask before finishing.' })) }, resultIncludes: 'pending', then: '', continue: true },
    { type: 'tool', name: 'agent_wait', args: { workerIds }, text: 'I heard your update before the workers finished.', resultIncludes: 'done', then: 'Both workers have now finished.' },
  ]
  const parent = h.actors.registerPi(h.workspaceId, 'YieldLead-session', 'YieldLead')
  h.actors.bind(parent.id, parent.id)
  state.caps!.grantCapability(parent.id, 'spawn')
  await h.manager.create({ panelId: 'YieldLead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('YieldLead-session', 'Start the team')
  // REQ-042 / D-117: both workers wait durably even though their identical asks share one row.
  await vi.waitFor(() => expect(h.interrupts.listAllPending().filter(record => workerIds.includes(record.actor.id))).toHaveLength(2), { timeout: 15000 })
  const results = await getWorkerResults()
  await vi.waitFor(() => expect(results.isWaiting(parent.id)).toBe(true))
  const callsBeforeSteering = h.wire.get('YieldLead-session')!.filter(event => event.type === 'message_start' && (event.message as { role?: string })?.role === 'assistant').length
  await new Promise(resolve => setTimeout(resolve, 250))
  expect(h.wire.get('YieldLead-session')!.filter(event => event.type === 'message_start' && (event.message as { role?: string })?.role === 'assistant')).toHaveLength(callsBeforeSteering)
  await h.manager.steer('YieldLead-session', 'Please acknowledge this update now, then resume watching the workers.')
  const parentWire = h.wire.get('YieldLead-session')!
  await vi.waitFor(() => expect(parentWire.some(event => event.type === 'message_end' && JSON.stringify(event).includes('I heard your update'))).toBe(true), { timeout: 15000 })
  expect(workerIds.every(id => !results.result(id))).toBe(true)
  const firstTool = parentWire.find(event => event.type === 'tool_execution_end')!.result as { content: Array<{ text: string }> }
  expect(JSON.parse(firstTool.content[0].text)).toMatchObject({ pending: true })
  await vi.waitFor(() => expect(parentWire.some(event => event.type === 'tool_execution_start' && event.toolName === 'agent_wait')).toBe(true), { timeout: 15000 })
  for (const record of h.interrupts.listPending().filter(record => workerIds.includes(record.actor.id))) {
    const panelId = `${record.actor.displayName}-session`
    h.manager.uiResponse(panelId, { id: record.dialogId!, resolution: 'accept', answer: { choices: [['Proceed']] } }, 'human:process')
  }
  await vi.waitFor(() => expect(parentWire.some(event => event.type === 'message_end' && JSON.stringify(event).includes('Both workers have now finished'))).toBe(true), { timeout: 15000 })
  expect(workerIds.map(id => results.result(id)?.outcome)).toStrictEqual(['done', 'done'])
  // T-I-019 (wait delivery), T-U-127: durable mappings and returns without a wake prompt.
  const { readChatEvents } = await import('./chatEvents')
  const events = (await readChatEvents(h.actors.getActor(parent.id)!.chatSessionFile!, { scopeId: h.workspaceId })).trim().split('\n').map(line => JSON.parse(line) as import('../../shared/chatEvents').ChatEventEntry)
  expect(events.filter(row => row.data.kind === 'return')).toHaveLength(2)
  expect(events.filter(row => row.data.kind === 'close' || row.data.kind === 'goal')).toHaveLength(0)
  for (const id of workerIds) {
    const worker = h.actors.getActor(id)!
    expect(worker.spawnEvent?.toolCallId).toBeTruthy()
    expect(events.find(row => row.id === worker.returnEvent?.entryId)?.data).toMatchObject({ kind: 'return', actorId: id, outcome: 'done' })
  }
  expect(parentWire.filter(event => event.type === 'message_end' && (event.message as { role?: string })?.role === 'user').some(event => JSON.stringify(event).includes('<cate-worker-result'))).toBe(false)

}, 30_000)

test('REQ-029: a finished worker wakes an idle real Pi parent without a human prompt', async () => {
  const h = state.h!
  scriptsForNoBoard['IdleLead-session'] = [{ type: 'message', text: 'I am idle now.' }, { type: 'message', text: 'The worker returned and I woke up.' }]
  scriptsForNoBoard['WakeWorker-session'] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Finished independent work' }, resultIncludes: '', then: 'Done' }]
  const parent = h.actors.registerPi(h.workspaceId, 'IdleLead-session', 'IdleLead')
  h.actors.bind(parent.id, parent.id)
  state.caps!.grantCapability(parent.id, 'spawn')
  await h.manager.create({ panelId: 'IdleLead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('IdleLead-session', 'Stand by')
  await vi.waitFor(() => expect(h.manager.getLifecycle('IdleLead-session')?.state).toBe('settled'))
  const worker = await dispatch('IdleLead-session', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'WakeWorker', role: 'researcher', task: 'Finish the independent work.' }) as { actorId: string }
  await vi.waitFor(() => expect(h.wire.get('IdleLead-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('I woke up'))).toBe(true), { timeout: 15000 })
  expect((await getWorkerResults()).result(worker.actorId)?.outcome).toBe('done')
}, 20_000)

test('T-I-5.2.02 a real worker escalation blocks its card in place and routes only to the parent', async () => {
  const h = state.h!
  const parent = h.actors.actorForSession(`cate-agent:${h.workspaceId}:Lead-session`)!
  const caller = { actor: parent, sessionKey: parent.id }
  const board = (await boardOps.create(caller, h.boards, { name: 'Escalations', template: 'todo' })).board!
  const card = (await boardOps.add(caller, h.boards, { board: board.id, title: 'Conflicting evidence' })).card!
  const narrative = 'The sources disagree; choose which premise to use.'
  scriptsForNoBoard['Escalating-session'] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'escalate', summary: 'Compared sources; could not resolve their disagreement.', narrative }, resultIncludes: '', then: 'Escalated' }]
  const before = h.interrupts.list().length
  const returned = await dispatch('Lead-session', 'cate.agent.spawnMany', { workers: [{ goal: 'Complete the assigned research', name: 'Escalating', role: 'researcher', cardIds: [card.id] }] }) as Array<{ outcome: string; narrative: string }>
  expect(returned, JSON.stringify(returned)).toHaveLength(1)
  expect(returned[0]).toMatchObject({ outcome: 'escalate', narrative })
  expect(h.interrupts.list()).toHaveLength(before)
  const changed = await h.boards.resolveCard(card.id).readCard(card.id)
  expect(changed).toMatchObject({ blocked_on: parent.id, status: card.status, order: card.order })
  expect(changed.comments.some(comment => comment.text.includes(narrative))).toBe(true)
  expect((await readHistory(h.boards.resolveCard(card.id))).map(event => event.action)).toStrictEqual(expect.arrayContaining(['escalation-raised', 'blocked-set']))
}, 20_000)

test('T-I-5.2.17 an undeclared real worker exit releases unfinished work while completed work keeps attribution', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Partial outcomes', template: 'todo' })).board!
  const doneCard = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Completable' })).card!
  const leftover = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Cannot finish' })).card!
  const done = h.boards.resolveBoard(board.id).read().board.columns.find(column => column.terminal)!
  scriptsForNoBoard['Complete-session'] = [
    { type: 'tool', name: 'board_move', args: { card: doneCard.id, column: done.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Completed the first card' }, resultIncludes: '', then: 'Complete' },
  ]
  scriptsForNoBoard['Incomplete-session'] = [{ type: 'tool', name: 'board_comment', args: { card: leftover.id, text: 'Attempted research but could not complete it.' }, resultIncludes: '', then: 'I could not finish.' }]
  const result = await dispatch('human', 'cate.agent.spawnMany', { workers: [
    { goal: 'Complete the assigned research', name: 'Complete', role: 'researcher', cardIds: [doneCard.id] }, { goal: 'Complete the assigned research', name: 'Incomplete', role: 'researcher', cardIds: [leftover.id] },
  ] }) as Array<{ outcome: string; actorId: string; cardsReleased: string[] }>
  expect(result.map(worker => worker.outcome)).toStrictEqual(['done', 'incomplete'])
  expect((await h.boards.resolveCard(doneCard.id).readCard(doneCard.id)).assignee).toBe(result[0].actorId)
  const released = await h.boards.resolveCard(leftover.id).readCard(leftover.id)
  expect(released).toMatchObject({ assignee: null, status: leftover.status })
  expect(released.comments.some(comment => comment.author === 'system:cate' && comment.text.includes('incomplete'))).toBe(true)
  expect(result[1].cardsReleased).toStrictEqual([leftover.id])
}, 20_000)

test('T-I-5.2.07 killing a real worker releases its card and locks while keeping its panel', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Crashed worker', template: 'todo' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Mid-flight work' })).card!
  scriptsForNoBoard['Killed-session'] = [
    { type: 'tool', name: 'lock_acquire', args: { resource: 'crash-resource' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, resultIncludes: '', then: 'Waiting' },
  ]
  const worker = await dispatch('human', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'Killed', role: 'researcher', cardIds: [card.id] }) as { actorId: string; panelId: string }
  await vi.waitFor(() => expect(h.interrupts.listAllPending().some(record => record.actor.id === worker.actorId)).toBe(true), { timeout: 15000 })
  expect(h.locks.list({ holder: worker.actorId })).toHaveLength(1)
  h.runtime.agent.stop(h.startup.get('Killed-session')!.effective.id)
  const results = await getWorkerResults()
  await vi.waitFor(() => expect(results.result(worker.actorId)?.outcome).toBe('failed'), { timeout: 15000 })
  expect(results.result(worker.actorId)?.cardsReleased).toStrictEqual([card.id])
  expect((await h.boards.resolveCard(card.id).readCard(card.id)).comments.at(-1)?.text).toContain('exited (failed).')
  await vi.waitFor(() => expect(h.locks.list({ holder: worker.actorId })).toHaveLength(0))
  expect((await h.boards.resolveCard(card.id).readCard(card.id)).assignee).toBeNull()
  expect(state.panels.some(panel => panel.panelId === worker.panelId)).toBe(true)
  expect((await import('../../main/windowPanels')).closeWindowPanel).not.toHaveBeenCalledWith(worker.panelId)
  expect((await readHistory(h.boards.resolveCard(card.id))).some(event => event.action === 'worker-exited')).toBe(true)
}, 20_000)

test('T-I-5.2.08 T-U-5.2.19: pause allows the current real Pi turn to settle, rejects host writes, and holds a new prompt until resume', async () => {
  const h = state.h!
  const actor = h.actors.registerPi(h.workspaceId, 'PausedLead-session', 'PausedLead')
  h.actors.bind(actor.id, actor.id)
  const board = (await boardOps.create(h.human, h.boards, { name: 'Pause board', template: 'todo' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Paused write', assign: actor.id })).card!
  const done = h.boards.resolveBoard(board.id).read().board.columns.find(column => column.terminal)!
  scriptsForNoBoard['PausedLead-session'] = [
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Finish current turn?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: 'paused', then: 'The current turn finished while paused.' },
    { type: 'tool', name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: '', then: 'The resumed turn finished.' },
  ]
  await h.manager.create({ panelId: 'PausedLead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('PausedLead-session', 'Start working')
  await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.actor.id === actor.id)).toBe(true))
  const lifecycleBeforePause = h.manager.getLifecycle('PausedLead-session')?.state
  expect(lifecycleBeforePause).toBe('waiting')
  pauseStore.set(h.workspaceId, 'workspace', true)
  expect(h.manager.getLifecycle('PausedLead-session')?.state).toBe(lifecycleBeforePause)
  try {
    const question = h.interrupts.listPending().find(record => record.actor.id === actor.id)!
    h.manager.uiResponse('PausedLead-session', { id: question.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
    await vi.waitFor(() => expect(h.manager.getLifecycle('PausedLead-session')?.state).toBe('settled'))
    expect((await h.boards.resolveCard(card.id).readCard(card.id)).status).toBe(card.status)
    const wire = h.wire.get('PausedLead-session')!
    expect(wire.some(event => event.type === 'tool_execution_end' && JSON.stringify(event).includes('paused'))).toBe(true)
    const turns = wire.filter(event => event.type === 'agent_start').length
    let dispatched = false
    const queued = h.manager.prompt('PausedLead-session', 'Retry after resume').then(() => { dispatched = true })
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(h.manager.getLifecycle('PausedLead-session')?.state).toBe('settled')
    expect(dispatched).toBe(false)
    expect(wire.filter(event => event.type === 'agent_start')).toHaveLength(turns)
    pauseStore.set(h.workspaceId, 'workspace', false)
    expect(h.manager.getLifecycle('PausedLead-session')?.state).toBe('settled')
    await queued
    await vi.waitFor(() => expect(wire.some(event => event.type === 'message_end' && JSON.stringify(event).includes('resumed turn finished'))).toBe(true))
    expect((await h.boards.resolveCard(card.id).readCard(card.id)).status).toBe(done.id)
  } finally { pauseStore.set(h.workspaceId, 'workspace', false) }
}, 20_000)

test('T-I-5.2.04 real Pi first fan-out decline returns the exact refusal without starting workers', async () => {
  const h = state.h!
  scriptsForNoBoard['DeclinedLead-session'] = [{ type: 'tool', name: 'spawn_agent', args: { narrative: 'Compare sources in parallel.', workers: [{ goal: 'Complete the assigned research', name: 'NeverStarted', role: 'researcher', task: 'Research' }] }, resultIncludes: 'you declined', then: 'I will do it myself.' }]
  await h.manager.create({ panelId: 'DeclinedLead-session', actorDisplayName: 'DeclinedLead', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('DeclinedLead-session', 'Research')
  await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.reason === 'authorize')).toBe(true))
  const declined = h.interrupts.listPending().find(record => record.reason === 'authorize')!
  expect(JSON.stringify(declined.payload)).toContain('researcher')
  expect(JSON.stringify(declined.payload)).toContain('faux/faux-1')
  h.interrupts.resolve(declined.id, 'decline', { answeredBy: h.human.actor.id })
  await vi.waitFor(() => expect(h.wire.get('DeclinedLead-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('do it myself'))).toBe(true))
  expect(h.startup.has('NeverStarted-session')).toBe(false)

  const end = h.wire.get('DeclinedLead-session')!.find(event => event.type === 'tool_execution_end')!
  expect(end.isError).toBe(true)
  expect((end.result as { content: Array<{ text: string }> }).content[0].text).toContain('The human declined to allow spawning in this workspace. Do not retry; do the work yourself or explain what you would have delegated.')
}, 15000)

test('T-I-5.2.18 a combined prompt names two resolved models and starts both on the selected non-first model', async () => {
  const h = state.h!
  setSetting('agentDefaultModel', null)
  scriptsForNoBoard['ApprovedLead-session'] = [{ type: 'tool', name: 'spawn_agent', args: { narrative: 'Compare sources in parallel.', workers: [{ goal: 'Complete the assigned research', name: 'AuthorizedWorker', role: 'researcher', task: 'Research' }, { goal: 'Complete the assigned research', name: 'AuthorizedWorker2', role: 'researcher', task: 'Compare editions' }] }, resultIncludes: 'done', then: 'Research returned.' }]
  scriptsForNoBoard['AuthorizedWorker-session'] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Research completed' }, resultIncludes: '', then: 'Done' }]
  scriptsForNoBoard['AuthorizedWorker2-session'] = scriptsForNoBoard['AuthorizedWorker-session']
  await h.manager.create({ panelId: 'ApprovedLead-session', actorDisplayName: 'ApprovedLead', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  // A spawner whose own model isn't known: its workers can't inherit it, so the approval asks for one.
  const ownModel = vi.spyOn(h.manager, 'actorModel').mockReturnValue(null)
  await h.manager.prompt('ApprovedLead-session', 'Research')
  await vi.waitFor(() => expect(h.interrupts.listPending().filter(record => record.reason === 'authorize')).toHaveLength(1))
  const approval = h.interrupts.listPending().find(record => record.reason === 'authorize')!
  const questions = (approval.payload as { questions: Array<{ text: string; choices: string[] }> }).questions
  expect(questions).toHaveLength(2)
  expect(questions[0]).toStrictEqual({ text: 'ApprovedLead wants to spawn 2 worker(s) in this workspace.\n1. researcher · faux/faux-1 — Research\n2. researcher · faux/faux-1 — Compare editions\nWhy: Compare sources in parallel.', choices: ['Allow cate-agent to spawn in this workspace', 'Not now'], choiceLabels: [{ key: 'context:spawn.approval.allow', params: { kind: 'cate-agent' } }, { key: 'context:spawn.approval.notNow' }] })
  h.interrupts.resolve(approval.id, 'accept', { answeredBy: h.human.actor.id, answer: { choices: [[questions[0].choices[0]], ['faux/faux-basic']] } })
  ownModel.mockRestore()
  await vi.waitFor(() => expect(h.wire.get('ApprovedLead-session')?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('Research returned'))).toBe(true), { timeout: 15000 })
  for (const name of ['AuthorizedWorker', 'AuthorizedWorker2']) expect(h.startup.get(`${name}-session`)!.requested.model).toBe('faux-basic')
  expect(getSetting('agentDefaultModel')).toStrictEqual({ provider: 'faux', model: 'faux-basic' })
  state.caps!.flushSync()
  flushPendingWritesSync()
  expect(JSON.parse(await fs.readFile(path.join(h.userData, 'settings.json'), 'utf8')).agentDefaultModel).toStrictEqual({ provider: 'faux', model: 'faux-basic' })
  expect(JSON.parse(await fs.readFile(path.join(h.userData, 'actor-capabilities.json'), 'utf8')).spawnScopes).toContainEqual({ workspaceId: h.workspaceId, agentKind: 'cate-agent' })
  const recordCount = h.interrupts.list().filter(record => record.reason === 'authorize').length
  scriptsForNoBoard['AuthorizedAgain-session'] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Second research completed' }, resultIncludes: '', then: 'Done' }]
  const second = await dispatch('ApprovedLead-session', 'cate.agent.spawnMany', { workers: [{ goal: 'Complete the assigned research', name: 'AuthorizedAgain', role: 'researcher', task: 'Research again' }] }) as Array<{ outcome: string }>
  expect(second[0].outcome).toBe('done')
  expect(h.interrupts.list().filter(record => record.reason === 'authorize')).toHaveLength(recordCount)
}, 25_000)

test('T-I-5.2.09 stopping a held real fan-out with Leave running preserves both workers and their results', async () => {
  const h = state.h!
  const names = ['StopChild1', 'StopChild2']
  // REQ-042 / D-117: distinct questions preserve this test's sequential worker-return checks.
  for (const name of names) scriptsForNoBoard[`${name}-session`] = [
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: `${name}: Continue?`, options: [{ label: 'Yes' }, { label: 'No' }] }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: `${name} completed independently` }, resultIncludes: '', then: 'Done' },
  ]
  scriptsForNoBoard['StoppedLead-session'] = [{ type: 'tool', name: 'spawn_agent', args: { workers: names.map(name => ({ goal: 'Complete the assigned research', name, role: 'researcher', task: 'Wait for permission then finish.' })) }, resultIncludes: '', then: 'Team completed' }, { type: 'message', text: 'First worker received' }, { type: 'message', text: 'Second worker received' }]
  const parent = h.actors.registerPi(h.workspaceId, 'StoppedLead-session', 'StoppedLead')
  h.actors.bind(parent.id, parent.id)
  state.caps!.grantCapability(parent.id, 'spawn')
  await h.manager.create({ panelId: 'StoppedLead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('StoppedLead-session', 'Start workers')
  const ids = names.map(name => `cate-agent:${h.workspaceId}:${name}-session`)
  await vi.waitFor(() => expect(h.interrupts.listPending().filter(record => ids.includes(record.actor.id))).toHaveLength(2), { timeout: 15000 })
  const results = await getWorkerResults()
  const { dialog } = await import('electron')
  vi.mocked(dialog.showMessageBox).mockClear()
  await stopPanelWithTeamChoice({ sender } as never, 'StoppedLead-session', h.manager)
  expect(dialog.showMessageBox).toHaveBeenCalledOnce()
  expect(dialog.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({ buttons: ['Leave workers running', 'End team'], defaultId: 0, cancelId: 0 }))
  expect(results.isWaiting(parent.id)).toBe(false)
  await vi.waitFor(() => expect(h.manager.getLifecycle('StoppedLead-session')?.state).toBe('aborted'))
  expect(ids.every(id => !h.actors.getActor(id)?.endedAt)).toBe(true)
  const waiting = dispatch('human', 'cate.agent.wait', { workerIds: ids })
  for (const record of h.interrupts.listPending().filter(record => ids.includes(record.actor.id))) {
    h.manager.uiResponse(`${record.actor.displayName}-session`, { id: record.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
    await vi.waitFor(() => expect(h.wire.get('StoppedLead-session')!.some(event => event.type === 'message_end' && JSON.stringify(event).includes(`Worker ${record.actor.displayName} returned`))).toBe(true), { timeout: 10000 })
    await vi.waitFor(() => expect(h.manager.getLifecycle('StoppedLead-session')?.state).toBe('settled'))
  }
  expect((await waiting as Array<{ outcome: string }>).map(result => result.outcome)).toStrictEqual(['done', 'done'])

}, 20_000)

test('T-I-5.2.07 orphan branch: killing the orchestrator preserves its real child and routes later escalation to the human', async () => {
  const h = state.h!
  scriptsForNoBoard['OrphanLead-session'] = [{ type: 'message', text: 'Ready' }]
  const parent = h.actors.registerPi(h.workspaceId, 'OrphanLead-session', 'OrphanLead')
  h.actors.bind(parent.id, parent.id)
  state.caps!.grantCapability(parent.id, 'spawn')
  await h.manager.create({ panelId: 'OrphanLead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  scriptsForNoBoard['OrphanChild-session'] = [
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'escalate', summary: 'Could not choose a source', narrative: 'My parent is gone; please choose a source.' }, resultIncludes: '', then: 'Escalated' },
  ]
  const worker = await dispatch('OrphanLead-session', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'OrphanChild', role: 'researcher', task: 'Ask then escalate.' }) as { actorId: string }
  await vi.waitFor(() => expect(h.interrupts.listAllPending().some(record => record.actor.id === worker.actorId)).toBe(true), { timeout: 15000 })
  h.runtime.agent.stop(h.startup.get('OrphanLead-session')!.effective.id)
  await vi.waitFor(() => expect(h.manager.getLifecycle('OrphanLead-session')?.state).toBe('failed'))
  expect(h.actors.getActor(worker.actorId)?.parentActorId).toBe(parent.id)
  expect(h.actors.getActor(worker.actorId)?.endedAt).toBeUndefined()
  const question = h.interrupts.listAllPending().find(record => record.actor.id === worker.actorId)!
  h.manager.uiResponse('OrphanChild-session', { id: question.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
  await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.actor.id === worker.actorId && record.reason === 'escalate')).toBe(true), { timeout: 15000 })
  await vi.waitFor(async () => expect((await getWorkerResults()).result(worker.actorId)?.outcome).toBe('escalate'))
}, 20_000)

test('REQ-032/035: a real worker stopped at a paused write stays alive and retries on resume', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Worker pause', template: 'todo' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Retry after pause' })).card!
  const done = h.boards.resolveBoard(board.id).read().board.columns.find(column => column.terminal)!
  scriptsForNoBoard['PausedWorker-session'] = [
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: 'paused', then: 'I will retry when resumed.' },
    { type: 'tool', name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Retried and completed the card' }, resultIncludes: '', then: 'Done' },
  ]
  const worker = await dispatch('human', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'PausedWorker', role: 'researcher', cardIds: [card.id] }) as { actorId: string }
  await vi.waitFor(() => expect(h.interrupts.listAllPending().some(record => record.actor.id === worker.actorId)).toBe(true), { timeout: 15000 })
  pauseStore.set(h.workspaceId, 'workspace', true)
  try {
    const question = h.interrupts.listAllPending().find(record => record.actor.id === worker.actorId)!
    h.manager.uiResponse('PausedWorker-session', { id: question.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
    await vi.waitFor(() => expect(h.manager.getLifecycle('PausedWorker-session')?.state).toBe('settled'))
    const results = await getWorkerResults()
    expect(results.result(worker.actorId)).toBeUndefined()
    expect(h.actors.getActor(worker.actorId)?.endedAt).toBeUndefined()
    pauseStore.set(h.workspaceId, 'workspace', false)
    await vi.waitFor(() => expect(results.result(worker.actorId)?.outcome).toBe('done'), { timeout: 15000 })
    expect((await h.boards.resolveCard(card.id).readCard(card.id)).status).toBe(done.id)
  } finally { pauseStore.set(h.workspaceId, 'workspace', false) }
}, 20_000)

test('T-I-5.2.05 a persistent real worker pulls three cards, observes the empty board, then exits with all three results', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Persistent queue', template: 'todo' })).board!
  const cards = []
  for (let index = 1; index <= 3; index++) cards.push((await boardOps.add(h.human, h.boards, { board: board.id, title: `Queue item ${index}` })).card!)
  const done = h.boards.resolveBoard(board.id).read().board.columns.find(column => column.terminal)!
  scriptsForNoBoard['Persistent-session'] = cards.flatMap(card => [
    { type: 'tool' as const, name: 'board_next', args: { board: board.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool' as const, name: 'board_move', args: { card: card.id, column: done.id }, resultIncludes: '', then: '', continue: true },
  ])
  scriptsForNoBoard['Persistent-session'].push(
    { type: 'tool', name: 'board_next', args: { board: board.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Completed all three queued cards; the next pull was empty.' }, resultIncludes: '', then: 'Queue complete' },
  )
  const result = await dispatch('human', 'cate.agent.spawnMany', { workers: [{ goal: 'Complete the assigned research', name: 'Persistent', role: 'researcher', board: board.id }] }) as Array<{ actorId: string; outcome: string; cards: string[] }>
  expect(result[0]).toMatchObject({ outcome: 'done', cards: cards.map(card => card.id) })
  expect(h.actors.getActor(result[0].actorId)).toMatchObject({ lifetime: 'persistent', endedAt: expect.any(String) })
  await expect(h.systemPrompt('Persistent-session')).resolves.toContain('loop board_next')
  const pulls = h.wire.get('Persistent-session')!.filter(event => event.type === 'tool_execution_end' && event.toolName === 'board_next')
  expect(pulls).toHaveLength(4)
  expect(JSON.stringify(pulls[3])).toContain('null')
  expect(state.panels.some(panel => panel.panelId === 'Persistent-panel')).toBe(true)
  expect((await import('../../main/windowPanels')).closeWindowPanel).not.toHaveBeenCalledWith('Persistent-panel')
}, 20_000)

test('T-I-5.2.03 real top-level escalate and handoff create human escalation records linked to their cards', async () => {
  const h = state.h!
  for (const outcome of ['escalate', 'handoff'] as const) {
    const panel = `Top-${outcome}-session`
    const actor = h.actors.registerPi(h.workspaceId, panel, `Top ${outcome}`)
    h.actors.bind(actor.id, actor.id)
    const board = (await boardOps.create(h.human, h.boards, { name: `Top ${outcome}`, template: 'todo' })).board!
    const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Human decision', assign: actor.id })).card!
    scriptsForNoBoard[panel] = [{ type: 'tool', name: 'report_outcome', args: { outcome, summary: 'Could not choose between the sources', narrative: 'Please choose the source to trust.' }, resultIncludes: 'Outcome recorded', then: 'Escalated to the human' }]
    await h.manager.create({ panelId: panel, workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
    await h.manager.prompt(panel, 'Resolve the conflicting evidence')
    await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.actor.id === actor.id && record.reason === 'escalate')).toBe(true))
    const record = h.interrupts.listPending().find(record => record.actor.id === actor.id && record.reason === 'escalate')!
    expect(record).toMatchObject({ source: 'worker-return', sourceCard: card.id, narrative: 'Please choose the source to trust.' })
    expect((await h.boards.resolveCard(card.id).readCard(card.id)).blocked_on).toBe('human')
    await vi.waitFor(async () => expect((await readHistory(h.boards.resolveCard(card.id))).some(event => event.action === 'interrupt-raised' && event.interrupt === record.id)).toBe(true))
    const beforeExit = await h.boards.resolveCard(card.id).readCard(card.id)
    const later = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Later work', assign: actor.id })).card!
    await h.manager.dispose(panel)
    await vi.waitFor(async () => expect((await h.boards.resolveCard(later.id).readCard(later.id)).assignee).toBeNull())
    const afterExit = await h.boards.resolveCard(card.id).readCard(card.id)
    expect(afterExit).toMatchObject({ assignee: beforeExit.assignee, status: beforeExit.status, order: beforeExit.order, blocked_on: beforeExit.blocked_on })
    expect(afterExit.comments).toHaveLength(beforeExit.comments.length)
    h.interrupts.clear(record.id, h.human.actor.id)
  }
}, 15_000)

test('T-I-5.2.16 real terminate_agent cascades through its worker subtree while another worker keeps a shared panel', async () => {
  const h = state.h!
  const parent = h.actors.registerPi(h.workspaceId, 'TerminateLead-session', 'TerminateLead')
  h.actors.bind(parent.id, parent.id)
  state.caps!.grantCapability(parent.id, 'spawn')
  const targetId = `cate-agent:${h.workspaceId}:TerminatedChild-session`
  scriptsForNoBoard['TerminateLead-session'] = [{ type: 'tool', name: 'terminate_agent', args: { actorId: targetId, cascade: true }, resultIncludes: 'cardsReleased', then: 'The selected subtree ended; the other worker continues.' }]
  await h.manager.create({ panelId: 'TerminateLead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  const caller = { actor: parent, sessionKey: parent.id }
  const board = (await boardOps.create(caller, h.boards, { name: 'Terminating one team', template: 'todo' })).board!
  const card = (await boardOps.add(caller, h.boards, { board: board.id, title: 'Ended work' })).card!
  const otherCard = (await boardOps.add(caller, h.boards, { board: board.id, title: 'Independent work' })).card!
  const done = h.boards.resolveBoard(board.id).read().board.columns.find(column => column.terminal)!
  const question: FauxStep = { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, resultIncludes: '', then: 'Waiting' }
  scriptsForNoBoard['TerminatedChild-session'] = [question]
  scriptsForNoBoard['TerminatedGrandchild-session'] = [question]
  scriptsForNoBoard['SurvivingChild-session'] = [
    { ...question, continue: true },
    { type: 'tool', name: 'board_move', args: { card: otherCard.id, column: done.id }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'The independent work finished' }, resultIncludes: '', then: 'Done' },
  ]
  const target = await dispatch('TerminateLead-session', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'TerminatedChild', role: 'researcher', grants: ['spawn'], cardIds: [card.id] }) as { actorId: string }
  const grandchild = await dispatch('TerminatedChild-session', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'TerminatedGrandchild', role: 'researcher', task: 'Wait for permission' }) as { actorId: string }
  const survivor = await dispatch('TerminateLead-session', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'SurvivingChild', role: 'researcher', cardIds: [otherCard.id] }) as { actorId: string }
  const ids = [target.actorId, grandchild.actorId, survivor.actorId]
  // REQ-042 / D-117: hidden merged askers still own live turns and must be terminated independently.
  await vi.waitFor(() => expect(h.interrupts.listAllPending().filter(record => ids.includes(record.actor.id))).toHaveLength(3), { timeout: 15000 })
  state.panels.push({ panelId: 'unshared-terminal', type: 'terminal', ownerWindowId: 4, workspaceId: h.workspaceId, creatorActorId: target.actorId })
  state.panels.push({ panelId: 'shared-browser', type: 'browser', ownerWindowId: 4, workspaceId: h.workspaceId, creatorActorId: target.actorId })
  h.locks.acquire('panel:shared-browser', { actorId: survivor.actorId, sessionKey: survivor.actorId })
  await h.manager.prompt('TerminateLead-session', 'End the selected subtree')
  await vi.waitFor(() => expect(h.wire.get('TerminateLead-session')?.some(event => event.type === 'tool_execution_end')).toBe(true), { timeout: 15000 })
  const tool = h.wire.get('TerminateLead-session')!.find(event => event.type === 'tool_execution_end')!.result as { content: Array<{ text: string }> }
  const result = JSON.parse(tool.content[0].text)
  expect(result, JSON.stringify(result)).toMatchObject({ ended: expect.arrayContaining([target.actorId, grandchild.actorId]), cardsReleased: [card.id] })
  const { readChatEvents } = await import('./chatEvents')
  const parentEvents = (await readChatEvents(h.actors.getActor(parent.id)!.chatSessionFile!, { scopeId: h.workspaceId })).trim().split('\n').map(line => JSON.parse(line) as import('../../shared/chatEvents').ChatEventEntry)
  expect(parentEvents.filter(row => row.data.kind === 'return' && row.data.actorId === target.actorId)).toHaveLength(1)
  expect(parentEvents.find(row => row.data.kind === 'return' && row.data.actorId === target.actorId)?.data).toMatchObject({ outcome: 'stopped' })
  expect(parentEvents.filter(row => row.data.kind === 'close' && row.data.actorId === target.actorId)).toHaveLength(0)
  expect(result.panelsKept).toContain('shared-browser (locked-by-another-actor)')
  const { closeWindowPanel } = await import('../../main/windowPanels')
  expect(closeWindowPanel).not.toHaveBeenCalledWith('shared-browser')
  expect(closeWindowPanel).toHaveBeenCalledWith('unshared-terminal')
  expect(state.panels.some(panel => panel.panelId === 'unshared-terminal')).toBe(false)
  expect(h.actors.getActor(survivor.actorId)?.endedAt).toBeUndefined()
  expect(state.panels.some(panel => panel.panelId === 'shared-browser')).toBe(true)
  expect((await h.boards.resolveCard(card.id).readCard(card.id)).assignee).toBeNull()
  const pending = h.interrupts.listAllPending().find(record => record.actor.id === survivor.actorId)!
  h.manager.uiResponse('SurvivingChild-session', { id: pending.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
  const results = await getWorkerResults()
  await vi.waitFor(() => expect(results.result(survivor.actorId)?.outcome).toBe('done'), { timeout: 15000 })
}, 25_000)

const humanWorkerStats = new Map<string, import('../../shared/types').CodingSessionStats>()
let humanWorkerIds: string[] = []

async function startHumanDialogWorkers() {
  if (humanWorkerIds.length) return
  const h = state.h!
  const { registerSpawnHandlers } = await import('../../main/agents/ipcSpawn')
  const { observeCosts, costs } = await import('../../main/agents/costs')
  const { teamStore } = await import('../../main/agents/teamStore')
  const names = ['HumanDialog1', 'HumanDialog2']
  state.unnamedPanels.push(...names)
  for (const name of names) scriptsForNoBoard[`${name}-session`] = [
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: `${name} answered the human brief` }, resultIncludes: '', then: 'Research complete.' },
  ]
  const getStats = h.manager.getSessionStats.bind(h.manager)
  const statsSpy = vi.spyOn(h.manager, 'getSessionStats').mockImplementation(async panelId => {
    const value = await getStats(panelId)
    if (value && names.some(name => panelId === `${name}-session`)) humanWorkerStats.set(panelId, value)
    return value
  })
  const off = observeCosts(h.manager, h.actors, costs)
  const before = new Set(h.interrupts.list().map(record => record.id))
  registerSpawnHandlers()
  try {
    const spawn = state.ipc.get('team:spawn')!
    const reply = await spawn({ sender }, { workspaceId: h.workspaceId, count: 2,
      spec: { goal: 'Research the assigned sources', role: 'researcher', task: 'Answer the human research brief.', model: 'faux/faux-1', host: 'pi', lifetime: 'one-shot' } }) as import('../../shared/teams').HumanSpawnReply
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true })
    if (!reply.ok) throw new Error(reply.message)
    expect(reply.workers).toHaveLength(2)
    humanWorkerIds = reply.workers.map(worker => worker.actorId)
    await vi.waitFor(() => {
      for (const id of humanWorkerIds) expect(h.actors.getActor(id)).toMatchObject({ parentActorId: h.human.actor.id, outcome: 'done', endedAt: expect.any(String) })
      for (const id of humanWorkerIds) expect(costs.actor(id)?.total).toBeGreaterThan(0)
    }, { timeout: 15000 })
    expect(names.every(name => h.startup.has(`${name}-session`))).toBe(true)
    expect(h.interrupts.list().filter(record => !before.has(record.id) && record.reason === 'authorize')).toStrictEqual([])
    const ids = teamStore.teamOf(h.human.actor.id).map(actor => actor.id)
    expect(ids).toStrictEqual(expect.arrayContaining(humanWorkerIds))
    expect(new Set(state.panels.filter(panel => names.some(name => panel.panelId === `${name}-panel`)).map(panel => panel.panelId)).size).toBe(2)
  } finally { off(); statsSpy.mockRestore() }
}
test('T-I-5.2.14 human spawn-dialog IPC starts two real workers through the production spawn runtime', startHumanDialogWorkers, 30_000)

test('T-I-5.2.10 team:state sums the get_session_stats figures from two real worker sessions', async () => {
  await startHumanDialogWorkers()
  const h = state.h!
  const { registerTeamHandlers } = await import('../../main/agents/ipcTeams')
  const { costs } = await import('../../main/agents/costs')
  expect(humanWorkerStats.size).toBe(2)
  const stats = [...humanWorkerStats.values()]
  const sum = { input: stats.reduce((total, item) => total + item.tokens.input, 0), output: stats.reduce((total, item) => total + item.tokens.output, 0), total: stats.reduce((total, item) => total + item.tokens.total, 0) }
  expect(sum.total).toBeGreaterThan(0)
  expect(costs.sum(humanWorkerIds.map(id => h.actors.getActor(id)!))).toMatchObject(sum)
  const off = registerTeamHandlers()
  try {
    const snapshot = await state.ipc.get('team:state')!({ sender }, h.workspaceId) as import('../../shared/types').TeamState
    const root = snapshot.roots.find(node => node.actor.id === h.human.actor.id)!
    // Phase 9.3 retains final stats for prior workers too, not just these two recently polled sessions.
    const { teamStore } = await import('../../main/agents/teamStore')
    expect(root.usage).toStrictEqual(costs.sum(teamStore.teamOf(h.human.actor.id)))
    expect(snapshot.usage).toStrictEqual(costs.sum(h.actors.listActors().filter(actor => actor.workspaceId === h.workspaceId || actor.id.startsWith(`cate-agent:${h.workspaceId}:`))))
    for (const id of humanWorkerIds) expect(root.children.find(node => node.actor.id === id)?.ownUsage?.total).toBeGreaterThan(0)
  } finally { off() }
})

async function reverseDispatch(invoke: InvokeScope, method: string, args: unknown): Promise<unknown> {
  if (method === 'cate.panel.requestClaim') {
    const { getTakeOver } = await import('../../main/agents/takeOver')
    const actor = state.h!.actors.actorForSession(invoke.actorSessionKey!)!
    const input = args as { panelId: string; narrative: string }
    return (await getTakeOver()).requestClaim({ actor, sessionKey: invoke.actorSessionKey!, workspaceId: state.h!.workspaceId }, input.panelId, input.narrative)
  }
  if (method.startsWith('cate.browser.') || method === 'cate.panel.updateOwner') return { ok: true, observed: 'Fresh browser state' }
  return dispatch('human', method, args)
}
async function reverseRequest(panelId: string, method: string, args: unknown): Promise<unknown> {
  const { createCateApiReverse } = await import('../../main/extensions/extensionHostReverse')
  const h = state.h!
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const deadline = setTimeout(() => { endpoint.dispose(); reject(new Error('Reverse request timed out')) }, 5000)
    const endpoint = createCateApiReverse({ extensionId: 'cate-agent', workspaceId: h.workspaceId, panelId, token: 'takeover-secret', caller: 'cate-agent', ownerWebContents: sender as never,
      runtime: { tunnel: { ack() {}, close() {}, write(_id: string, encoded: string) {
        chunks.push(Buffer.from(encoded, 'base64'))
        const text = Buffer.concat(chunks).toString(); const split = text.indexOf('\r\n\r\n')
        if (split < 0) return
        const length = Number(/content-length: (\d+)/i.exec(text.slice(0, split))?.[1])
        const body = text.slice(split + 4)
        if (Buffer.byteLength(body) < length) return
        clearTimeout(deadline); resolve(JSON.parse(body).result); queueMicrotask(() => endpoint.dispose())
      } } } as never })
    const body = JSON.stringify({ method, args })
    endpoint.feedConnection('takeover-request').push(Buffer.from(`POST / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAuthorization: Bearer takeover-secret\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`))
  })
}

test('T-I-5.2.06 real Pi receives takeover steering, browser writes hit the real claim gate, and accepted claim return restores access', async () => {
  const h = state.h!
  const question: FauxStep = { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Continue browser work?', options: [{ label: 'Yes' }] }] }, resultIncludes: '', then: '', continue: true }
  scriptsForNoBoard['Takeover-session'] = [question,
    { type: 'tool', name: 'browser_click', args: { panelId: 'takeover-browser', ref: 'e1' }, resultIncludes: 'claim-held-by-human', then: '', continue: true },
    { type: 'tool', name: 'ask_user', args: { reason: 'claim-return-request', panelId: 'takeover-browser', narrative: 'I need Sources back to finish.' }, resultIncludes: 'interruptId', then: '', continue: true },
    question,
    { type: 'tool', name: 'browser_click', args: { panelId: 'takeover-browser', ref: 'e1' }, resultIncludes: 'Fresh browser state', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Re-read returned browser and finished.' }, resultIncludes: '', then: 'Finished after takeover.' },
  ]
  const worker = await dispatch('human', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'Takeover', role: 'researcher', task: 'Use Sources' }) as { actorId: string }
  state.panels.push({ panelId: 'takeover-browser', workspaceId: h.workspaceId, ownerWindowId: 4, type: 'browser', browserJar: 'research', creatorActorId: worker.actorId, name: 'Sources', owner: worker.actorId })
  h.locks.acquire('panel:takeover-browser', { actorId: worker.actorId, sessionKey: worker.actorId })
  await vi.waitFor(() => expect(h.interrupts.listPending().some(r => r.actor.id === worker.actorId)).toBe(true))
  const { getTakeOver } = await import('../../main/agents/takeOver')
  expect((await getTakeOver()).takeOver(h.workspaceId, 'takeover-browser', 'human:process')).toMatchObject({ changed: true })
  const first = h.interrupts.listPending().find(r => r.actor.id === worker.actorId)!
  h.manager.uiResponse('Takeover-session', { id: first.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
  await vi.waitFor(() => expect(h.interrupts.listPending().some(r => r.reason === 'claim-return-request' && r.actor.id === worker.actorId)).toBe(true), { timeout: 10000 })
  const request = h.interrupts.listPending().find(r => r.reason === 'claim-return-request' && r.actor.id === worker.actorId)!
  expect(request.narrative).toBe('I need Sources back to finish.')
  await vi.waitFor(() => expect(h.interrupts.listPending().some(r => r.actor.id === worker.actorId && r.dialogId)).toBe(true))
  h.interrupts.resolve(request.id, 'accept')
  expect(h.locks.list({ resource: 'panel:takeover-browser' })[0].holderActorId).toBe(worker.actorId)
  const second = h.interrupts.listPending().find(r => r.actor.id === worker.actorId && r.dialogId)!
  h.manager.uiResponse('Takeover-session', { id: second.dialogId!, resolution: 'accept', answer: { choices: [['Yes']] } }, 'human:process')
  const results = await getWorkerResults()
  await vi.waitFor(() => expect(results.result(worker.actorId)?.outcome).toBe('done'), { timeout: 10000 })
  const wire = JSON.stringify(h.wire.get('Takeover-session'))
  const events = h.wire.get('Takeover-session')!
  const takeoverMessage = events.findIndex(event => event.type === 'message_end' && JSON.stringify(event).includes('Your model of it is stale'))
  const refusedWrite = events.findIndex(event => event.type === 'tool_execution_end' && JSON.stringify(event).includes('claim-held-by-human'))
  expect(takeoverMessage).toBeGreaterThanOrEqual(0)
  expect(takeoverMessage).toBeLessThan(refusedWrite)
  expect(events.some(event => event.type === 'message_end' && JSON.stringify(event).includes('Ownership approved:') && JSON.stringify(event).includes('takeover-browser'))).toBe(true)
  expect(wire).toContain('claim-held-by-human')
  expect(wire).toContain('Fresh browser state')
}, 25000)

test('T-I-5.2.07 top-level Pi process death releases its card with exact system disposition fields', async () => {
  const h = state.h!
  const panel = 'TopKilled-session'
  const actor = h.actors.registerPi(h.workspaceId, panel, 'TopKilled'); h.actors.bind(actor.id, actor.id)
  const board = (await boardOps.create(h.human, h.boards, { name: 'Top-level death', template: 'todo' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Owned by top-level', assign: actor.id })).card!
  scriptsForNoBoard[panel] = [{ type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Keep working?', options: [{ label: 'Yes' }] }] }, resultIncludes: '', then: 'Done' }]
  await h.manager.create({ panelId: panel, workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt(panel, 'Work')
  await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.actor.id === actor.id)).toBe(true))
  h.runtime.agent.stop(h.startup.get(panel)!.effective.id)
  await vi.waitFor(async () => expect((await h.boards.resolveCard(card.id).readCard(card.id)).assignee).toBeNull())
  const current = await h.boards.resolveCard(card.id).readCard(card.id)
  expect(current.comments.at(-1)).toMatchObject({ author: 'system:cate', text: 'TopKilled held this card for 0 min and exited (failed). Panels kept: none.' })
  expect((await readHistory(h.boards.resolveCard(card.id))).find(row => row.action === 'worker-exited' && row.card === card.id)).toMatchObject({ actor: actor.id, action: 'worker-exited', outcome: 'failed', panelsKept: [], heldMinutes: 0 })
}, 15000)

test('T-I-5.2.14 human-spawned worker handoff creates an attributed human escalation linked to its card', async () => {
  const h = state.h!
  const board = (await boardOps.create(h.human, h.boards, { name: 'Human escalation', template: 'todo' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Conflicting editions' })).card!
  scriptsForNoBoard['HumanEscalation-session'] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'handoff', summary: 'Editions disagree', narrative: 'Please choose an edition' }, resultIncludes: 'Outcome recorded', then: 'Handed off' }]
  const worker = await dispatch('human', 'cate.agent.spawn', { goal: 'Complete the assigned research', name: 'HumanEscalation', role: 'researcher', cardIds: [card.id] }) as { actorId: string }
  await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.actor.id === worker.actorId && record.reason === 'escalate')).toBe(true))
  expect(h.interrupts.listPending().find(record => record.actor.id === worker.actorId)).toMatchObject({ source: 'worker-return', reason: 'escalate', sourceCard: card.id, narrative: 'Please choose an edition' })
  expect((await h.boards.resolveCard(card.id).readCard(card.id)).blocked_on).toBe('human')
}, 15000)

test('T-U-5.2.13 T-U-5.2.18 a paused terminal worker can return its outcome through the host and gets ok true', async () => {
  const h = state.h!
  const sessionKey = `cate-agent:${h.workspaceId}:TerminalReturn-session`
  const actor = h.actors.registerTerminalAgent('pi', 'returned-shell', 'TerminalReturn', { host: 'terminal', workspaceId: h.workspaceId, parentActorId: h.human.actor.id })
  h.actors.bind(sessionKey, actor.id)
  const results = await getWorkerResults()
  results.registerWorker({ ...h.human, actor: h.actors.getActor(h.human.actor.id)!, workspaceId: h.workspaceId }, { goal: 'Research the assigned sources', role: 'researcher', task: 'Read', taskText: 'Read', host: 'terminal', lifetime: 'one-shot', tools: ['read'], grants: [], systemPrompt: 'Rules' }, { actorId: actor.id, displayName: actor.displayName, panelId: 'terminal-return' })
  pauseStore.set(h.workspaceId, 'workspace', true)
  try {
    await expect(dispatch('TerminalReturn-session', 'cate.agent.return', { outcome: 'done', summary: 'Read all sources' })).resolves.toStrictEqual({ ok: true })
    expect(results.result(actor.id)).toMatchObject({ outcome: 'done', summary: 'Read all sources' })
    expect(h.actors.getActor(actor.id)?.endedAt).toBeDefined()
  } finally { pauseStore.set(h.workspaceId, 'workspace', false) }
})

test.each(['stop', 'dispose'] as const)('T-U-5.2.12 T-I-5.2.07 real worker %s records aborted and owns its card release', async exit => {
  const h = state.h!
  const name = `Exit-${exit}`
  const board = (await boardOps.create(h.human, h.boards, { name })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Interrupted work' })).card!
  scriptsForNoBoard[`${name}-session`] = [{ type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Wait here?' }] }, resultIncludes: '', then: 'Finished' }]
  const worker = await dispatch('human', 'cate.agent.spawn', { goal: 'Complete the assigned research', name, role: 'researcher', cardIds: [card.id] }) as { actorId: string }
  await vi.waitFor(() => expect(h.interrupts.listAllPending().some(record => record.actor.id === worker.actorId)).toBe(true), { timeout: 15000 })
  await h.manager[exit](`${name}-session`)
  const results = await getWorkerResults()
  await vi.waitFor(() => expect(results.result(worker.actorId)?.outcome).toBe('aborted'))
  expect(results.result(worker.actorId)?.cardsReleased).toStrictEqual([card.id])
  expect(h.actors.getActor(worker.actorId)?.outcome).toBe('aborted')
  expect((await h.boards.resolveCard(card.id).readCard(card.id)).comments.at(-1)?.text).toContain('exited (aborted).')
  expect((await readHistory(h.boards.resolveCard(card.id))).filter(row => row.action === 'worker-exited')).toHaveLength(1)
}, 20_000)

test('T-U-5.2.38 non-cascade termination keeps reasons in results and bare names in card disposition', async () => {
  const h = state.h!
  const actor = h.actors.registerPi(h.workspaceId, 'NonWorker', 'NonWorker')
  h.actors.bind(actor.id, actor.id)
  const board = (await boardOps.create(h.human, h.boards, { name: 'Non-worker termination' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Unfinished', assign: actor.id })).card!
  state.panels.push({ workspaceId: h.workspaceId, panelId: 'named-kept', name: 'Sources', creatorActorId: actor.id })
  const result = await dispatch('human', 'cate.agent.terminate', { actorId: actor.id }) as { cardsReleased: string[]; panelsKept: string[] }
  expect(result.cardsReleased).toStrictEqual([card.id])
  expect(result.panelsKept).toStrictEqual(['Sources (named)'])
  const released = await h.boards.resolveCard(card.id).readCard(card.id)
  expect(released.comments.at(-1)?.text).toMatch(/exited \(aborted\)\. Panels kept: Sources\.$/)
  expect((await readHistory(h.boards.resolveCard(card.id))).at(-1)).toMatchObject({ panelsKept: ['Sources'] })
  expect(h.actors.getActor(actor.id)?.outcome).toBe('aborted')
})

test('T-I-5.2.09 End team releases the orchestrator own card through production termination', async () => {
  const h = state.h!
  const actor = h.actors.registerPi(h.workspaceId, 'EndTeamLead', 'EndTeamLead'); h.actors.bind(actor.id, actor.id)
  state.caps!.grantCapability(actor.id, 'spawn')
  scriptsForNoBoard['EndTeamChild-session'] = [{ type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Keep waiting?' }] }, resultIncludes: '', then: 'Finished' }]
  scriptsForNoBoard['EndTeamLead'] = [{ type: 'tool', name: 'spawn_agent', args: { workers: [{ goal: 'Complete the assigned research', name: 'EndTeamChild', role: 'researcher', task: 'Wait' }] }, resultIncludes: '', then: 'Finished' }]
  await h.manager.create({ panelId: 'EndTeamLead', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt('EndTeamLead', 'Start child')
  await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.actor.displayName === 'EndTeamChild')).toBe(true), { timeout: 15000 })
  const child = h.actors.listActors().find(candidate => candidate.displayName === 'EndTeamChild')!
  const board = (await boardOps.create(h.human, h.boards, { name: 'End own team cards' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Lead work', assign: actor.id })).card!
  const { dialog } = await import('electron'); vi.mocked(dialog.showMessageBox).mockClear().mockResolvedValueOnce({ response: 1, checkboxChecked: false })
  await stopPanelWithTeamChoice({ sender } as never, 'EndTeamLead', h.manager)
  expect(dialog.showMessageBox).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(h.actors.getActor(actor.id)?.endedAt).toBeDefined())
  expect(h.actors.getActor(child.id)?.endedAt).toBeDefined()
  expect((await h.boards.resolveCard(card.id).readCard(card.id)).assignee).toBeNull()
}, 20_000)

test('T-U-5.2.24 T-I-5.2.07 top-level escalation does not persist an outcome or strand later work', async () => {
  const h = state.h!
  const actor = h.actors.registerPi(h.workspaceId, 'LaterWork-session', 'LaterWork'); h.actors.bind(actor.id, actor.id)
  const board = (await boardOps.create(h.human, h.boards, { name: 'Later work after escalation' })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Escalated', assign: actor.id })).card!
  await expect(dispatch('LaterWork-session', 'cate.agent.return', { outcome: 'escalate', summary: 'Need a decision' })).resolves.toBe('Outcome recorded; finish your message and stop.')
  expect(h.actors.getActor(actor.id)?.outcome).toBeUndefined()
  await vi.waitFor(async () => expect((await readHistory(h.boards.resolveCard(card.id))).some(row => row.action === 'interrupt-raised')).toBe(true))
  const before = await h.boards.resolveCard(card.id).readCard(card.id)
  const later = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Later', assign: actor.id })).card!
  h.actors.endActor(actor.id)
  await vi.waitFor(async () => expect((await h.boards.resolveCard(later.id).readCard(later.id)).assignee).toBeNull())
  await expect(h.boards.resolveCard(card.id).readCard(card.id)).resolves.toStrictEqual(before)
  expect((await h.boards.resolveCard(later.id).readCard(later.id)).comments.at(-1)?.text).toContain('exited (failed)')
})

test.each(['before', 'after'] as const)('T-U-5.2.37 T-U-5.2.24 rejected disposition releases once when actor ends %s settlement', async timing => {
  const h = state.h!
  const actor = h.actors.registerPi(h.workspaceId, `Rejected-${timing}`, `Rejected ${timing}`); h.actors.bind(actor.id, actor.id)
  const board = (await boardOps.create(h.human, h.boards, { name: `Rejected settle ${timing}` })).board!
  const card = (await boardOps.add(h.human, h.boards, { board: board.id, title: 'Unfinished', assign: actor.id })).card!
  const results = await getWorkerResults()
  results.registerWorker({ ...h.human, actor: h.actors.getActor(h.human.actor.id)!, workspaceId: h.workspaceId }, { goal: 'Research the assigned sources', role: 'researcher', task: 'Read', taskText: 'Read', host: 'pi', lifetime: 'one-shot', tools: ['read'], grants: [], systemPrompt: 'Rules' }, { actorId: actor.id, displayName: actor.displayName, panelId: `Rejected-${timing}` })
  const store = h.boards.resolveCard(card.id)
  const write = vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disposition write rejected'))
  try {
    if (timing === 'before') h.actors.endActor(actor.id)
    await expect(results.settleWorker(actor.id, { classification: 'failed' })).rejects.toThrow('Disposition write rejected')
    if (timing === 'after') h.actors.endActor(actor.id)
    await vi.waitFor(async () => expect((await store.readCard(card.id)).assignee).toBeNull())
    expect((await store.readCard(card.id)).comments.filter(comment => comment.text.includes('exited (failed)'))).toHaveLength(1)
    expect((await readHistory(store)).filter(row => row.action === 'worker-exited')).toHaveLength(1)
  } finally { write.mockRestore() }
})


test('T-I-018 real Pi compaction persists the before/drop snapshot ahead of its notice; explicit termination persists own usage summary outside model context', async () => {
  const h = state.h!
  const panelId = 'StatsCompaction-session'
  scriptsForNoBoard[panelId] = [{ type: 'message', text: 'history '.repeat(2000) }, { type: 'message', text: 'compact summary' }, { type: 'message', text: 'prefix summary' }]
  const actor = h.actors.registerPi(h.workspaceId, panelId, 'Stats compaction'); h.actors.bind(actor.id, actor.id)
  await h.manager.create({ panelId, workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  await h.manager.prompt(panelId, 'generate history')
  await vi.waitFor(() => expect(h.wire.get(panelId)?.some(row => row.type === 'compaction_end')).toBe(true), { timeout: 15000 })
  const { readChatEvents } = await import('./chatEvents')
  const { loadSessionTranscript } = await import('./sessionFiles')
  const file = h.actors.getActor(actor.id)!.chatSessionFile!
  const rows = () => readChatEvents(file, { scopeId: h.workspaceId }).then(text => text.split('\n').filter(Boolean).map(line => JSON.parse(line) as import('../../shared/chatEvents').ChatEventEntry))
  await vi.waitFor(async () => expect((await rows()).find(row => row.data.kind === 'snapshot' && row.data.trigger === 'before-compaction')?.data).toMatchObject({ compactedTo: expect.any(Number) }), { timeout: 15000 })
  const published = state.forwarded.filter(row => row.panelId === panelId).map(row => row.event as { type: string; message?: import('../../shared/chatEvents').EventMessage })
  await vi.waitFor(() => expect(published.some(row => row.type === 'compaction_end')).toBe(true), { timeout: 15000 })
  expect(published.findIndex(row => row.type === 'cate_chat_event' && row.message?.event.kind === 'snapshot')).toBeLessThan(published.findIndex(row => row.type === 'compaction_end'))
  const transcript = await loadSessionTranscript(file, { scopeId: h.workspaceId })
  const snapshotIndex = transcript.findIndex(row => row.type === 'event' && row.event.kind === 'snapshot' && row.event.trigger === 'before-compaction')
  const noticeIndex = transcript.findIndex(row => row.type === 'system' && row.text === 'Context compacted.')
  expect(snapshotIndex).toBeGreaterThanOrEqual(0)
  expect(noticeIndex).toBeGreaterThan(snapshotIndex)
  const context = await fs.readFile(path.join(h.startup.get(panelId)!.scriptDir, 'faux-model-context.json'), 'utf8')
  for (const row of await rows()) expect(context).not.toContain(row.id)
  expect(context).not.toContain('compactedTo')
  await h.manager.terminateActor(actor.id, { cause: 'terminated', by: { kind: 'human', name: 'Matt', actorId: 'human' } })
  const final = (await rows()).filter(row => row.data.kind === 'snapshot' && row.data.trigger === 'final')
  expect(final).toHaveLength(1)
  expect(final[0].data).toMatchObject({ ending: { cause: 'terminated' }, outcome: 'stopped', stats: { tokens: { total: expect.any(Number) } } })
  expect(h.actors.getActor(actor.id)?.finalStatsEvent).toStrictEqual({ entryId: final[0].id })
  h.actors.flushSync()
  expect(createActorStore({ dir: h.userData, capabilityStore: state.caps }).getActor(actor.id)?.finalStats).toStrictEqual(h.actors.getActor(actor.id)?.finalStats)
}, 25000)

test('a native worker receives its own user-approved delegation grant and then spawns a child', async () => {
  const h = state.h!
  scriptsForNoBoard['GrantLead-session'] = [{ type: 'message', text: 'Ready' }]
  scriptsForNoBoard['GrantAsker-session'] = [
    { type: 'tool', name: 'ask_user', args: { reason: 'authorize', capability: 'spawn', narrative: 'Delegate one source check' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'spawn_agent', args: { workers: [{ role: 'researcher', name: 'GrantLeaf', goal: 'Check source', task: 'Check one source' }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Received permission and delegated the source check' }, resultIncludes: '', then: 'Done' },
  ]
  scriptsForNoBoard['GrantLeaf-session'] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Source checked' }, resultIncludes: '', then: 'Done' }]
  const parent = h.actors.registerPi(h.workspaceId, 'GrantLead-session', 'GrantLead')
  h.actors.bind(parent.id, parent.id); state.caps!.grantCapability(parent.id, 'spawn')
  await h.manager.create({ panelId: 'GrantLead-session', workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
  const waiting = dispatch('GrantLead-session', 'cate.agent.spawnMany', { workers: [{ role: 'researcher', name: 'GrantAsker', goal: 'Research source', task: 'Request delegation permission and check one source' }] })
  await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.actor.displayName === 'GrantAsker' && record.reason === 'authorize')).toBe(true), { timeout: 15000 })
  const question = h.interrupts.listPending().find(record => record.actor.displayName === 'GrantAsker' && record.reason === 'authorize')!
  expect(state.caps!.hasCapability(question.actor.id, 'spawn')).toBe(false)
  expect(question.payload).toMatchObject({ questions: [{ choices: ['Allow this worker to spawn sub-agents', 'Not now'] }] })
  h.interrupts.resolve(question.id, 'accept', { answer: { choices: [['Allow this worker to spawn sub-agents']] } })
  await expect(waiting).resolves.toStrictEqual([expect.objectContaining({ outcome: 'done' })])
  expect(state.caps!.hasCapability(question.actor.id, 'spawn')).toBe(true)
  const leaf = h.actors.listActors().find(actor => actor.displayName === 'GrantLeaf')!
  expect(leaf).toMatchObject({ parentActorId: question.actor.id, outcome: 'done' })
  expect(state.caps!.hasCapability(leaf.id, 'spawn')).toBe(false)
}, 25000)

test('an idle sleeping parent keeps its locks and wakes exactly once when its running worker reports', async () => {
  const h = state.h!
  vi.stubEnv('CATE_AGENT_SLEEP_MS', '50')
  const panel = 'SleepLead-session'
  const parent = h.actors.registerPi(h.workspaceId, panel, 'SleepLead')
  h.actors.bind(parent.id, parent.id); state.caps!.grantCapability(parent.id, 'spawn')
  scriptsForNoBoard[panel] = [{ type: 'message', text: 'Ready between tasks.' }]
  scriptsForNoBoard['SleepWorker-session'] = [
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Release worker?' }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Worker finished while parent slept.' }, resultIncludes: '', then: 'Complete' },
  ]
  try {
    await h.manager.create({ panelId: panel, workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
    await h.manager.prompt(panel, 'Wait between tasks')
    await vi.waitFor(() => expect(h.manager.getLifecycle(panel)?.state).toBe('settled'))
    const worker = await dispatch(panel, 'cate.agent.spawn', { name: 'SleepWorker', role: 'researcher', goal: 'Finish once released', task: 'Ask, then report done.' }) as { actorId: string }
    expect(worker.actorId).toBeTruthy()
    await vi.waitFor(() => expect(h.interrupts.listPending().some(r => r.actor.id === worker.actorId)).toBe(true))
    const claim = await dispatch(panel, 'cate.lock.acquire', { resource: 'external:sleep-keeps-lock' }) as any
    expect(claim).toBeTruthy()
    const session = (h.manager as any).sessions.get(panel)
    await vi.waitFor(() => expect(session.client.isSleeping()).toBe(true))
    expect(h.actors.getActor(parent.id)?.endedAt).toBeUndefined()
    expect(getWorkspaceLockStore(h.workspaceId).list({ resource: 'external:sleep-keeps-lock' })).toStrictEqual(expect.arrayContaining([expect.objectContaining({ holderActorId: parent.id })]))
    const question = h.interrupts.listPending().find(r => r.actor.id === worker.actorId)!
    const beforeWake = h.startup.get(panel)!.requested.id
    h.interrupts.resolve(question.id, 'accept', { answeredBy: h.human.actor.id, answer: { text: 'Go' } })
    await vi.waitFor(() => expect(h.startup.get(panel)!.requested.id).not.toBe(beforeWake), { timeout: 10000 })
    await vi.waitFor(() => expect(h.wire.get(panel)?.filter(event => event.type === 'agent_settled')).toHaveLength(1), { timeout: 10000 })
    const raw = await fs.readFile(h.actors.getActor(parent.id)!.chatSessionFile!, 'utf8')
    const user = raw.split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(e => e.type === 'message' && e.message?.role === 'user')
    expect(user.filter(e => JSON.stringify(e.message).includes('Worker SleepWorker returned:'))).toHaveLength(1)
    expect((await getWorkerResults()).result(worker.actorId)).toMatchObject({ outcome: 'done' })
  } finally { vi.unstubAllEnvs(); await h.manager.dispose(panel) }
}, 20000)

test('repeated real-Pi cleanup and resume saves totals without adding any end summaries', async () => {
  const h = state.h!
  const panelId = 'UsageRestart-session'
  scriptsForNoBoard[panelId] = [{ type: 'message', text: 'Usage restart check finished.' }]
  const options = { panelId, workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }
  await h.manager.create(options, sender as never)
  await h.manager.prompt(panelId, 'Check usage persistence')
  await vi.waitFor(() => expect(h.manager.getLifecycle(panelId)?.state).toBe('settled'), { timeout: 15000 })
  const id = `cate-agent:${h.workspaceId}:${panelId}`
  const file = h.actors.getActor(id)!.chatSessionFile!
  const { readChatEvents } = await import('./chatEvents')
  let total: number | undefined
  for (let cycle = 0; cycle < 3; cycle++) {
    await h.manager.dispose(panelId, { cause: 'app-quit' })
    const actor = h.actors.getActor(id)!
    expect(actor.finalStats!.tokens!.total).toBeGreaterThan(0)
    total ??= actor.finalStats!.tokens!.total
    expect(actor.finalStats!.tokens!.total).toBe(total)
    expect(actor.finalStatsEvent).toBeUndefined()
    const events = (await readChatEvents(file, { scopeId: h.workspaceId })).split('\n').filter(Boolean).map(line => JSON.parse(line))
    expect(events.filter(row => row.data.kind === 'snapshot' && row.data.trigger === 'final')).toStrictEqual([])
    if (cycle < 2) await h.manager.create({ ...options, sessionFile: file }, sender as never)
  }
}, 25000)
