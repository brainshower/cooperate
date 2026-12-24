// Test Plan: phase-4-ask-channel §4.1
vi.mock('./installKanban', () => ({ installKanbanExtension: vi.fn() }))
vi.mock('./installLock', () => ({ installLockExtension: vi.fn() }))
vi.mock('./installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('./installBrowser', () => ({ installBrowserExtension: vi.fn() }))
vi.mock('./installWorkspace', () => ({ installWorkspaceExtension: vi.fn() }))
vi.mock('./installAgentWait', () => ({ installAgentWaitExtension: vi.fn() }))
vi.mock('./installTeam', () => ({ installTeamExtension: vi.fn(), installWorkerTeamExtension: vi.fn() }))
import { describe, it, expect, vi, afterEach } from 'vitest'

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
import { makeTestTemp } from '../../test/testTempFolder'

const dismissed = 'The user dismissed the question(s) without answering. Proceed on your best judgement, or ask again later and more narrowly.'
const declined = 'The user declined to answer. Do not ask this again; proceed without it or report that you cannot continue.'
const answered = 'The user answered:\n- Choose?\n  Alpha'
const questions = [{ question: 'Choose?', options: [{ label: 'Alpha' }, { label: 'Beta' }] }]
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })
async function harness(extra: Record<string, unknown> = {}, generic = false) {
  vi.clearAllMocks()
  getSetting.mockReturnValue(null)
  actorGates.requireSpawn.mockImplementation(() => {})
  actorStore.registerPi.mockImplementation((ws, panel) => ({ id: `cate-agent:${ws}:${panel}`, displayName: 'Cate Agent', kind: 'agent', color: '#123456', createdAt: '' }))
  vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
  const { PiRpcClient: RealClient } = await vi.importActual<typeof import('./piRpcClient')>('./piRpcClient')
  vi.mocked(PiRpcClient).mockImplementation((...args) => new RealClient(...args))
  const pi = await startPi([{ type: 'tool', name: generic ? 'generic_dialog' : 'ask_user', args: generic ? {} : { questions, ...extra }, resultIncludes: '', then: 'finished' }], {
    args: ['-e', path.resolve(generic ? 'src/test/piHarness/dialogExtension.ts' : 'src/agent/extensions/cooperate-ask-user/index.ts')],
  })
  const userData = makeTestTemp('interrupt-harness-')
  const store = createInterruptStore({ userData })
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
  cleanups.push(async () => { await manager.dispose('chat'); store.dispose(); await pi.stop(); await fs.rm(userData, { recursive: true, force: true }) })
  await manager.prompt('chat', 'ask now')
  const request = await pi.waitFor('extension_ui_request')
  const record = store.listPending()[0]
  const resultText = async () => {
    const event = await pi.waitFor('tool_execution_end')
    return (event.result as { content: { type: string; text: string }[] }).content.filter(c => c.type === 'text').map(c => c.text).join('')
  }
  return { pi, store, manager, request, record, resultText, disk, forwarded, committedAtForward }
}

describe('Phase 4.1 real Pi interrupt bridge', () => {
  it('T-I-4.1.01 Real Pi ask_user with two choices persists before renderer; accept yields exact answered text and answer.choices', async () => {
    const h = await harness()
    expect(h.committedAtForward[0]).toStrictEqual([h.record])
    expect(h.record).toMatchObject({ state: 'pending', source: 'ask_user', dialogId: h.request.id })
    h.manager.uiResponse('chat', { id: String(h.request.id), resolution: 'accept', answer: { choices: [['Alpha']] } }, 'human:window:1')
    await expect(h.resultText()).resolves.toBe(answered)
    expect((await h.disk())[0]).toMatchObject({ state: 'answered', answer: { choices: [['Alpha']] }, answeredBy: 'human:window:1' })
  }, 15000)
  it('T-I-4.1.02 decline yields exact declined text; cancel yields exact dismissed text; records differ in resolution', async () => {
    for (const resolution of ['decline', 'cancel'] as const) {
      const h = await harness()
      h.store.resolve(h.record.id, resolution)
      await expect(h.resultText()).resolves.toBe(resolution === 'decline' ? declined : dismissed)
      expect((await h.disk())[0].resolution).toBe(resolution)
    }
  }, 15000)
  it('T-I-4.1.03 explicit 2s proceed timeout expires and removes dialog; no timeout remains waiting after 30s', async () => {
    const h = await harness({ timeoutSeconds: 2, onTimeout: 'proceed' })
    await expect(h.resultText()).resolves.toBe('No answer within 2 seconds; disposition: proceed.')
    expect((await h.disk())[0]).toMatchObject({ state: 'expired', resolution: 'timeout' })
    expect(h.forwarded).toContainEqual({ type: 'cate_ui_request_expired', id: h.request.id })
    const untimed = await harness()
    await new Promise(resolve => setTimeout(resolve, 30000))
    expect(untimed.manager.getLifecycle('chat')).toStrictEqual({ state: 'waiting', openDialogs: 1 })
    expect((await untimed.disk())[0].state).toBe('pending')
  }, 45000)
  it('T-I-4.1.04 Stop while question open cancels durably with stop, dismissed tool result and aborted run', async () => {
    const h = await harness()
    const writes = vi.spyOn(h.pi.client, 'writeRaw')
    await h.manager.stop('chat')
    await expect(h.resultText()).resolves.toBe(dismissed)
    await h.pi.waitFor('agent_settled')
    expect(h.manager.getLifecycle('chat')?.state).toBe('aborted')
    expect((await h.disk())[0]).toMatchObject({ state: 'cancelled', cancelledBy: 'stop' })
    expect(writes).toHaveBeenCalledTimes(1)
  }, 15000)
  it('T-I-4.1.05 Pi killed while question open cancels record with asker-exit', async () => {
    const before = new Set(getActivePiPids())
    const h = await harness()
    const pid = getActivePiPids().find(pid => !before.has(pid))!
    process.kill(pid, 'SIGKILL')
    await vi.waitFor(() => expect(h.store.get(h.record.id)).toMatchObject({ state: 'cancelled', cancelledBy: 'asker-exit' }))
    expect((await h.disk())[0].cancelledBy).toBe('asker-exit')
  }, 15000)
  it('T-I-4.1.06 free text to choice question reaches Pi under own words; allowOther absent', async () => {
    const h = await harness()
    expect(String(h.request.title)).not.toContain('allowOther')
    h.store.resolve(h.record.id, 'accept', { answer: { text: 'My alternative', choices: [[]] } })
    await expect(h.resultText()).resolves.toBe('The user answered:\n- Choose?\n  (no answer)\n- (in their own words) My alternative')
  }, 15000)
  it('T-I-4.1.07 generic select records extension-dialog disambiguate-input; decline is not answered', async () => {
    const h = await harness({}, true)
    expect(h.record).toMatchObject({ source: 'extension-dialog', reason: 'disambiguate-input' })
    h.store.resolve(h.record.id, 'decline')
    await expect(h.resultText()).resolves.toBe('not answered')
    expect((await h.disk())[0].state).toBe('declined')
  }, 15000)
  it('T-I-4.1.08 escalate timeout creates one active record from same actor; original expired', async () => {
    const h = await harness({ timeoutSeconds: 0.1, onTimeout: 'escalate' })
    await expect(h.resultText()).resolves.toBe('No answer within 0.1 seconds; disposition: escalate.')
    const records = await h.disk()
    expect(records).toHaveLength(2)
    expect(records[0].state).toBe('expired')
    expect(records[1]).toMatchObject({ state: 'pending', tier: 'active', actor: h.record.actor, affordances: { cancel: true } })
  }, 15000)
})
