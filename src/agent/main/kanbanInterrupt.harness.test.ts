// Test Plan: phase-5-multi-agent-research §4.1
vi.mock('./installKanban', () => ({ installKanbanExtension: vi.fn() }))
vi.mock('./installLock', () => ({ installLockExtension: vi.fn() }))
vi.mock('./installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('./installBrowser', () => ({ installBrowserExtension: vi.fn() }))
vi.mock('./installWorkspace', () => ({ installWorkspaceExtension: vi.fn() }))
vi.mock('./installAgentWait', () => ({ installAgentWaitExtension: vi.fn() }))
vi.mock('./installTeam', () => ({ installTeamExtension: vi.fn(), installWorkerTeamExtension: vi.fn() }))
import { expect, vi, afterEach, test } from 'vitest'

const stopCodingAgentsForMission = vi.hoisted(() => vi.fn(async () => {}))
const actorActivity = vi.hoisted(() => ({ arm: vi.fn(), clear: vi.fn() }))
const actorStore = vi.hoisted(() => ({
  actorForSession: vi.fn(() => ({
    id: 'human:one', displayName: 'Matt', kind: 'human', createdAt: '2026-08-28T12:00:00.000Z',
  })),
  getActor: vi.fn(),
  updateMetadata: vi.fn(),
  registerPi: vi.fn((workspaceId: string, panelId: string) => ({
    id: `cate-agent:${workspaceId}:${panelId}`,
    displayName: 'Cate Agent',
    kind: 'agent',
    createdAt: '2026-08-26T12:00:00.000Z',
  })),
  bind: vi.fn(),
  unbind: vi.fn(),
  endSession: vi.fn(),
}))
const actorGates = vi.hoisted(() => ({ requireSpawn: vi.fn() }))
const getSetting = vi.hoisted(() => vi.fn())

const profileUserData = vi.hoisted(() => ({ path: '/test-user-data' }))
vi.mock('../../main/interrupts/ipcInterrupts', () => ({ getInterruptStore: () => { throw new Error('Harness requires an injected store') } }))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null }, app: { getPath: () => profileUserData.path, getAppPath: () => process.cwd() } }))
vi.mock('./profileMirror', () => ({ mirrorProfile: vi.fn(async () => '/agent/profile/system-prompt.md') }))
vi.mock('../../main/windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => [] }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: vi.fn() } }))
// Since 9efdab70 a chat starts only in an open workspace, checked against its path.
const openWorkspace = vi.hoisted(() => ({ root: '' }))
vi.mock('../../main/workspaceManager', async original => ({ ...await original<typeof import('../../main/workspaceManager')>(), getWorkspaceInfo: (id: string) => ({ id, rootPath: openWorkspace.root }) }))
vi.mock('../../shared/runtimeLocator', () => ({
  LOCAL_RUNTIME_ID: 'local',
  parseLocator: vi.fn((path: string) => ({ runtimeId: 'local', path })),
  formatLocator: vi.fn(({ path }: { path: string }) => path),
}))
vi.mock('./piRpcClient', () => ({ PiRpcClient: vi.fn() }))
vi.mock('./installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
vi.mock('./installFileObservation', () => ({ installFileObservationExtension: vi.fn() }))
vi.mock('./installMap', () => ({ installMapExtension: vi.fn() }))
vi.mock('./installArtifact', () => ({ installArtifactExtension: vi.fn() }))
vi.mock('./installData', () => ({ installDataExtension: vi.fn() }))
vi.mock('./installExtensions', () => ({ installExtensionsExtension: vi.fn() }))
vi.mock('./installCanvasMode', () => ({ installCanvasModeExtension: vi.fn() }))
vi.mock('./installAskUser', () => ({ installAskUserExtension: vi.fn() }))
vi.mock('./installOrchestrator', () => ({ installOrchestratorExtension: vi.fn() }))
vi.mock('./codingDir', () => ({
  hostCodingDir: vi.fn(() => '/agent'),
  prepareCodingDir: vi.fn(),
  watchWorkspaceAuth: vi.fn(),
  pushSharedToWorkspace: vi.fn(),
  // Pulled in transitively (workspaceManager → seedCateCliSkill → skills targets).
  CODING_AGENT_DIR: 'cate-agent',
  hostJoin: vi.fn((_rt: string, ...segs: string[]) => segs.join('/')),
}))
vi.mock('./customModels', () => ({ mirrorModelsToWorkspace: vi.fn() }))
vi.mock('../../skills/main/skillsMirror', () => ({ syncWorkspaceSkills: vi.fn() }))
vi.mock('../../main/extensions/workspaceHostApi', () => ({
  workspaceCateApi: {
    ensureCateAgentEndpoint: vi.fn().mockResolvedValue(null),
    claimCateAgentPanel: vi.fn().mockResolvedValue({ ok: true }),
    disposeCateAgentEndpoint: vi.fn(),
  },
}))
vi.mock('../../main/extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission }))
vi.mock('../../main/workspaceStateStore', () => ({ isProjectTrusted: vi.fn(() => false) }))
vi.mock('../../main/actorStore', () => ({ actorStore }))
vi.mock('../../main/actorActivity', () => ({ actorActivity }))
vi.mock('../../main/actorOperations', () => ({ actorOperations: actorGates }))
vi.mock('../../main/settingsFile', () => ({ getSetting }))

import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CodingManager } from './codingManager'
import { startPi } from '../../test/piHarness/harness'
import type { AuthManager } from './authManager'
import { runtimes } from '../../main/runtime/runtimeManager'
import { PiRpcClient } from './piRpcClient'
import { workspaceCateApi } from '../../main/extensions/workspaceHostApi'

const fakeAuthManager = { setOnChange: vi.fn() } as unknown as AuthManager

import { createInterruptStore } from '../../main/interrupts/interruptStore'
import type { Interrupt } from '../../shared/types'
import { getActivePiPids } from '../../test/piHarness/harness'

const answered = 'The user answered:\n- Choose?\n  Alpha'
const questions = [{ question: 'Choose?', options: [{ label: 'Alpha' }, { label: 'Beta' }] }]
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); expect(getActivePiPids()).toStrictEqual([]) })
async function harness(extra: Record<string, unknown> = {}, generic = false) {
  vi.clearAllMocks()
  getSetting.mockReturnValue(null)
  actorGates.requireSpawn.mockImplementation(() => {})
  actorStore.registerPi.mockImplementation((ws, panel) => ({ id: `cate-agent:${ws}:${panel}`, displayName: 'Cate Agent', kind: 'agent', color: '#123456', createdAt: '' }))
  vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
  const { PiRpcClient: RealClient } = await vi.importActual<typeof import('./piRpcClient')>('./piRpcClient')
  vi.mocked(PiRpcClient).mockImplementation((...args) => new RealClient(...args))
  const userData = makeTestTemp('team-interrupt-')
  const workspace = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: userData, locks: getWorkspaceLockStore('ws') }); await workspace.load()
  const human = { actor: { id: 'human:one', kind: 'human' as const, displayName: 'Human' }, sessionKey: 'human:process' }
  const board = (await boardOps.create(human, workspace, { name: 'Research', at: 'research', visibility: 'workspace' })).board!.id
  const card = (await boardOps.add(human, workspace, { board, title: 'Evidence', assign: 'cate-agent:ws:chat' })).card!
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer harness-token') { res.writeHead(401); res.end(); return }
    let body = ''; for await (const chunk of req) body += chunk
    const { method, args } = JSON.parse(body)
    const result = await dispatchLockMethod('ws', { actorId: 'cate-agent:ws:chat', sessionKey: 'cate-agent:ws:chat', kind: 'agent', displayName: 'Cate Agent' }, method, args)
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ result }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('COOPERATE_API', `http://127.0.0.1:${(server.address() as AddressInfo).port}`); vi.stubEnv('COOPERATE_TOKEN', 'harness-token')
  cleanups.push(async () => { releaseSessionLocks('cate-agent:ws:chat'); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await workspace.close(); await fs.rm(userData, { recursive: true, force: true }); vi.unstubAllEnvs() })
  const pi = await startPi([{ type: 'tool', name: generic ? 'generic_dialog' : 'ask_user', args: generic ? {} : { questions, ...extra }, resultIncludes: '', then: 'finished' }, { type: 'tool', name: 'lock_acquire', args: { resource: `card:${card.id}` }, resultIncludes: '', then: 'locked' }, { type: 'tool', name: 'lock_list', args: { resource: `card:${card.id}` }, resultIncludes: '', then: 'listed' }], {
    args: ['-e', path.resolve(generic ? 'src/test/piHarness/dialogExtension.ts' : 'src/agent/extensions/cooperate-ask-user/index.ts'), '-e', path.resolve('src/agent/extensions/cooperate-lock/index.ts'), '-e', path.resolve('src/agent/extensions/cooperate-kanban/index.ts')],
  })
  const store = createInterruptStore({ userData, resolveSourceCard: input => inferSourceCard(input, workspace) })
  const links = connectBoardInterrupts(store, { workspace: async () => workspace, human: () => human, logger: console })
  const disk = async (): Promise<Interrupt[]> => JSON.parse(await fs.readFile(path.join(userData, 'agent/interrupts.json'), 'utf8'))
  const manager = new CodingManager(fakeAuthManager, store)
  const forwarded: any[] = []
  const committedAtForward: Interrupt[][] = []
  const send = vi.fn((_channel, envelope) => {
    forwarded.push(envelope.event)
    if (envelope.event.type === 'extension_ui_request') committedAtForward.push(JSON.parse(readFileSync(path.join(userData, 'agent/interrupts.json'), 'utf8')))
  })
  vi.spyOn(pi.client, 'start').mockResolvedValue(undefined)
  vi.mocked(PiRpcClient).mockReturnValue(pi.client)
  openWorkspace.root = pi.dir
  vi.mocked(runtimes.resolve).mockReturnValue({ id: 'local', file: {}, validatePathStrict: async (p: string) => p, agent: { ensurePi: async () => {} } } as never)
  await manager.create({ panelId: 'chat', workspaceId: 'ws', cwd: pi.dir }, { id: 4, isDestroyed: () => false, send } as never)
  cleanups.push(async () => { await manager.dispose('chat'); store.dispose(); await pi.stop(); links.dispose() })
  await manager.prompt('chat', 'ask now')
  const request = await pi.waitFor('extension_ui_request')
  const record = store.listPending()[0]
  const resultText = async () => {
    const event = await pi.waitFor('tool_execution_end')
    return (event.result as { content: { type: string; text: string }[] }).content.filter(c => c.type === 'text').map(c => c.text).join('')
  }
  return { pi, store, manager, request, record, resultText, disk, forwarded, committedAtForward, workspace, card, board, links }
}


import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createWorkspaceBoardStore } from '../../main/boards/boardRegistry'
import { boardOps } from '../../main/boards/boardOps'
import { connectBoardInterrupts, inferSourceCard } from '../../main/boards/boardInterrupts'
import { getWorkspaceLockStore, releaseSessionLocks } from '../../main/locks/lockStore'
import { dispatchLockMethod } from '../../main/locks/lockHost'
import { readHistory } from '../../main/boards/history'
import { makeTestTemp } from '../../test/testTempFolder'
test('T-I-5.1.03 real Pi narrative infers its card through CodingManager, persists linked history and shares lock host authority', async () => {
  const h = await harness({ narrative: 'The evidence conflicts. Which source should I trust?' })
  await h.links.flush()
  expect(h.record).toMatchObject({ narrative: 'The evidence conflicts. Which source should I trust?', sourceCard: h.card.id })
  const low = h.workspace.resolveBoard(h.board); const card = await low.readCard(h.card.id)
  expect(card.linked_interrupts).toStrictEqual([h.record.id]); expect(card.comments[0].text).toBe('Asked the human: The evidence conflicts. Which source should I trust?')
  h.manager.uiResponse('chat', { id: String(h.request.id), resolution: 'accept', answer: { choices: [['Alpha']] } }, 'human:window:1')
  await expect(h.resultText()).resolves.toBe(answered); await h.links.flush(); await h.pi.waitFor('agent_settled')
  expect((await readHistory(low)).map(event => event.action)).toStrictEqual(expect.arrayContaining(['interrupt-raised', 'interrupt-resolved']))
  async function runTool() {
    const start = h.pi.events.length; await h.manager.prompt('chat', 'Continue')
    const event = await h.pi.waitFor('tool_execution_end', event => h.pi.events.indexOf(event) >= start)
    await h.pi.waitFor('agent_settled', event => h.pi.events.indexOf(event) >= start)
    expect(event.isError).not.toBe(true)
    return JSON.parse((event.result as { content: Array<{ text: string }> }).content[0].text)
  }
  const acquired = await runTool(); const listed = await runTool()
  expect(listed.locks).toHaveLength(1); expect(listed.locks[0]).toMatchObject({ id: acquired.lock.id, holderActorId: 'cate-agent:ws:chat', resource: `card:${h.card.id}` })
}, 20000)
