vi.mock('./installKanban', () => ({ installKanbanExtension: vi.fn() }))
vi.mock('./installLock', () => ({ installLockExtension: vi.fn() }))
vi.mock('./installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('./installBrowser', () => ({ installBrowserExtension: vi.fn() }))
vi.mock('./installWorkspace', () => ({ installWorkspaceExtension: vi.fn() }))
vi.mock('./installAgentWait', () => ({ installAgentWaitExtension: vi.fn() }))
vi.mock('./installTeam', () => ({ installTeamExtension: vi.fn(), installWorkerTeamExtension: vi.fn() }))
import { it, expect, vi, afterEach } from 'vitest'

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

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null }, ipcMain: { on: vi.fn(), handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler) }, app: { getPath: () => profileUserData.path, getAppPath: () => process.cwd() } }))
vi.mock('./profileMirror', () => ({ mirrorProfile: vi.fn(async () => '/agent/profile/system-prompt.md') }))
const humanWindow = vi.hoisted(() => ({ id: 1, webContents: {} }))
vi.mock('../../main/windowRegistry', () => ({ broadcastToAll: vi.fn(), windowFromEvent: () => humanWindow, listWindows: () => [humanWindow] }))
vi.mock('../../main/boards/boardService', () => ({ loadedWorkspaceBoards: () => [], getWorkspaceBoards: vi.fn(), humanBoardCaller: vi.fn() }))
vi.mock('../../main/ipc/notifications', () => ({ startRecordNotificationDelivery: vi.fn() }))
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
import path from 'node:path'
import { CodingManager } from './codingManager'
import { startPi } from '../../test/piHarness/harness'
import type { AuthManager } from './authManager'
import { runtimes } from '../../main/runtime/runtimeManager'
import { PiRpcClient } from './piRpcClient'
import { workspaceCateApi } from '../../main/extensions/workspaceHostApi'

const fakeAuthManager = { setOnChange: vi.fn() } as unknown as AuthManager

import { createInterruptStore } from '../../main/interrupts/interruptStore'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })

import { registerInterruptHandlers } from '../../main/interrupts/ipcInterrupts'
import { INTERRUPT_RESPOND } from '../../shared/ipc-channels'
import { makeTestTemp } from '../../test/testTempFolder'

it.each(['accept', 'decline', 'timeout-then-accept'] as const)('T-I-5.3.01 REQ-042 two real worker Pi Acquire calls merge and one interrupt:respond %s resolves both', async resolution => {
  const timed = resolution === 'timeout-then-accept'
  vi.clearAllMocks()
  getSetting.mockReturnValue(null)
  actorGates.requireSpawn.mockImplementation(() => {})
  actorStore.registerPi.mockImplementation((ws, panel) => ({ id: `cate-agent:${ws}:${panel}`, displayName: panel, kind: 'agent', color: '#123456', createdAt: '' }))
  vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
  const { PiRpcClient: RealClient } = await vi.importActual<typeof import('./piRpcClient')>('./piRpcClient')
  vi.mocked(PiRpcClient).mockImplementation((...args) => new RealClient(...args))
  const userData = makeTestTemp('merge-harness-')
  const store = createInterruptStore({ userData, validateAcquire: input => ({ surfaceId: input.surfaceId!, site: 'fixture.test' }) })
  const manager = new CodingManager(fakeAuthManager, store)
  cleanups.push(async () => { store.dispose(); await fs.rm(userData, { recursive: true, force: true }) })
  const workers = []
  for (const name of ['Ada', 'Bea']) {
    vi.mocked(PiRpcClient).mockImplementation((...args) => new RealClient(...args))
    const pi = await startPi([{ type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Log in?' }], reason: 'acquire', panelId: `${name}-browser`, ...(timed && name === 'Ada' ? { timeoutSeconds: 60, onTimeout: 'abandon' } : {}) }, resultIncludes: timed ? name === 'Ada' ? 'No answer within 60 seconds' : 'The user selected Done.' : 'The human answered this once', then: 'finished' }], {
      args: ['-e', path.resolve('src/agent/extensions/cooperate-ask-user/index.ts')],
    })
    cleanups.push(async () => { await manager.dispose(name); await pi.stop() })
    vi.spyOn(pi.client, 'start').mockResolvedValue(undefined)
    vi.mocked(PiRpcClient).mockImplementation(() => pi.client)
    openWorkspace.root = pi.dir
    vi.mocked(runtimes.resolve).mockReturnValue({ id: 'local', file: {}, validatePathStrict: async (p: string) => p, agent: { ensurePi: async () => {} } } as never)
    await manager.create({ panelId: name, workspaceId: 'ws', cwd: pi.dir }, { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    await manager.prompt(name, 'ask now')
    await pi.waitFor('extension_ui_request')
    workers.push(pi)
  }
  expect(store.listPending()).toHaveLength(1)
  expect(store.listPending()[0].mergedFrom).toHaveLength(1)
  expect(store.listAllPending().map(record => record.surfaceId)).toStrictEqual(['Ada-browser', 'Bea-browser'])
  if (timed) {
    const first = store.listPending()[0]
    store.expire(first.createdAt + first.timeoutMs!)
    expect(store.listPending()).toHaveLength(1)
    expect(store.listPending()[0].actor.displayName).toBe('Bea')
    expect(store.listPending()[0].mergedInto).toBeUndefined()
  }
  registerInterruptHandlers(store)
  await handlers.get(INTERRUPT_RESPOND)!({ sender: humanWindow.webContents }, { id: store.listPending()[0].id, resolution: timed ? 'accept' : resolution })
  for (const [index, pi] of workers.entries()) {
    const event = await pi.waitFor('tool_execution_end')
    const text = (event.result as { content: { text: string }[] }).content.map(part => part.text).join('')
    expect(text).not.toContain('undefined')
    if (timed) {
      if (index === 0) expect(text).toBe('No answer within 60 seconds; disposition: abandon.')
      else expect(text).toBe('The user selected Done. Take a fresh browser snapshot and retry the read once.')
      expect(text).not.toContain('answered this once')
      continue
    }
    // An accepted acquire is Done: the agent re-checks the page it was handed back (the human's words are not passed on).
    expect(text).toContain(resolution === 'accept' ? 'The user selected Done. Take a fresh browser snapshot and retry the read once.' : 'The user declined to answer.')
    if (resolution === 'accept') expect(text).not.toContain('Access to fixture.test is ready.')
    expect(text).toMatch(new RegExp(`\\(The human answered this once for you and ${index === 0 ? 'Bea' : 'Ada'}\\.\\)$`))
  }
  expect(store.listAllPending()).toStrictEqual([])
  if (timed) expect(store.list().map(record => record.resolution)).toStrictEqual(['timeout', 'accept'])
  else expect(store.list().every(record => record.resolution === resolution && record.answeredBy === 'human:window:1')).toBe(true)
}, 30_000)
