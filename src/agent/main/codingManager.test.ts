const workspaceFixture = vi.hoisted(() => ({ rootPath: '/repo', connection: undefined as undefined | import('../../shared/types').RuntimeConnection }))
vi.mock('../../main/workspaceManager', () => ({ getWorkspaceInfo: (id: string) => ({ id, rootPath: workspaceFixture.rootPath, ...(workspaceFixture.connection ? { connection: workspaceFixture.connection } : {}) }) }))
vi.mock('./sessionTail', async original => ({ ...await original<typeof import('./sessionTail')>(), checkSessionReadable: vi.fn(async () => undefined) }))
// Pass-through that lets a test see which chat events a session saves.
const savedChatEvents = vi.hoisted(() => ({ calls: [] as Array<{ locator: string; event: unknown }> }))
vi.mock('./chatEvents', async importOriginal => {
  const actual = await importOriginal<typeof import('./chatEvents')>()
  return { ...actual, appendChatEvent: async (...args: Parameters<typeof actual.appendChatEvent>) => {
    savedChatEvents.calls.push({ locator: args[0], event: args[1] })
    return actual.appendChatEvent(...args)
  } }
})
// Pass-throughs that let a test see which exclusion list a chat's file recorder is given.
const recorderFixture = vi.hoisted(() => ({ exclusions: undefined as undefined | (() => string[]) }))
vi.mock('../../main/agents/agentFiles', async importOriginal => {
  const real = await importOriginal<typeof import('../../main/agents/agentFiles')>()
  return {
    ...real,
    createAgentFileRecorder: (...args: Parameters<typeof real.createAgentFileRecorder>) => {
      recorderFixture.exclusions = args[1]
      return real.createAgentFileRecorder(...args)
    },
  }
})
vi.mock('../../main/workspaceConfigStore', async importOriginal => {
  const real = await importOriginal<typeof import('../../main/workspaceConfigStore')>()
  return { ...real, getWorkspaceConfig: vi.fn(real.getWorkspaceConfig) }
})
function openWorkspaceOptions<T extends { cwd: string; workspaceRoot?: string }>(options: T): T {
  workspaceFixture.rootPath = options.workspaceRoot ?? options.cwd
  return options
}
import type { SteeringDelivery } from './steeringDelivery'
// Coverage for CodingManager.disposeForWebContents — the hook that drops every
// pi session owned by a window whose webContents went away (wired from
// ipcAgent's CODING_CREATE 'destroyed' listener). Sessions are injected straight
// into the private map and dispose() is spied, so this exercises the
// sender-id filtering without spawning pi.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { BRAND } from '../../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'
import type { WindowPanelInfo } from '../../shared/types'

const stopCodingAgentsForMission = vi.hoisted(() => vi.fn(async () => {}))
const captureFixture = vi.hoisted(() => ({ active: false, write: vi.fn(() => true) }))
vi.mock('../../main/journal/captureRuntime', () => ({
  optimizationCaptureActive: () => captureFixture.active,
  recordJournalEvent: captureFixture.write,
  archiveJournalTranscript: vi.fn(),
}))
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
const sharedAuthFixture = vi.hoisted(() => ({ path: '/test-user-data/auth.json' }))
const interruptPanels = vi.hoisted(() => [] as WindowPanelInfo[])
vi.mock('../../main/interrupts/ipcInterrupts', async importOriginal => {
  const { createInterruptStore } = await import('../../main/interrupts/interruptStore')
  const fs = await import('node:fs')
  const { makeTestTemp } = await import('../../test/testTempFolder')
  const dir = makeTestTemp('manager-interrupt-')
  const store = createInterruptStore({ userData: dir })
  afterAll(() => { store.dispose(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { ...await importOriginal<typeof import('../../main/interrupts/ipcInterrupts')>(), getInterruptStore: () => store }
})
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => ({ id: 41 }) }, app: { getPath: () => profileUserData.path, getAppPath: () => process.cwd() } }))
vi.mock('./profileMirror', () => ({ mirrorProfile: vi.fn(async () => '/agent/profile/system-prompt.md') }))
vi.mock('../../main/windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => interruptPanels }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: vi.fn() } }))
vi.mock('../../shared/runtimeLocator', () => ({
  LOCAL_RUNTIME_ID: 'local',
  parseLocator: vi.fn((path: string) => ({ runtimeId: 'local', path })),
  formatLocator: vi.fn(({ path }: { path: string }) => path),
  isRuntimeLocator: vi.fn(() => false),
}))
vi.mock('./piRpcClient', () => ({ PiRpcClient: vi.fn() }))
vi.mock('./installSkillsSetting',()=>({installSkillsSetting:vi.fn(async()=>true)}))
vi.mock('./installSkillsReload',()=>({installSkillsReloadExtension:vi.fn()}))
vi.mock('./installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
vi.mock('./installFileObservation', () => ({ installFileObservationExtension: vi.fn() }))
vi.mock('./installCanvasMode', () => ({ installCanvasModeExtension: vi.fn() }))
vi.mock('./installTools', () => ({ installToolsExtension: vi.fn() }))
vi.mock('./installAskUser', () => ({ installAskUserExtension: vi.fn() }))
vi.mock('./installOrchestrator', () => ({ installOrchestratorExtension: vi.fn() }))
vi.mock('./installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('./installVoice', () => ({ installVoiceExtension: vi.fn(async () => '/agent/cooperate-voice/index.js') }))
vi.mock('./codingDir', () => ({
  hostCodingDir: vi.fn(() => '/agent'),
  prepareCodingDir: vi.fn(),
  watchWorkspaceAuth: vi.fn(),
  pushSharedToWorkspace: vi.fn(),
  // Pulled in transitively (workspaceManager → seedCateCliSkill → skills targets).
  CODING_AGENT_DIR: 'cate-agent',
  hostJoin: vi.fn((_rt: string, ...segs: string[]) => segs.join('/')),
  // Tests that use a real AuthManager point it at their own temp auth.json.
  sharedAuthPath: vi.fn(() => sharedAuthFixture.path),
}))
vi.mock('./customModels', () => ({
  mirrorModelsToWorkspace: vi.fn(), readCustomOpenAIProviders: vi.fn(async () => []),
}))
vi.mock('../../skills/main/skillsMirror', () => ({ syncWorkspaceSkills: vi.fn() }))
vi.mock('../../skills/main/seedWorkspaceCliSkill', () => ({ seedCateCliSkill: vi.fn(async () => {}) }))
vi.mock('../../main/extensions/workspaceHostApi', () => ({
  workspaceCateApi: {
    ensureCateAgentEndpoint: vi.fn().mockResolvedValue(null),
    claimCateAgentPanel: vi.fn().mockResolvedValue({ ok: true }),
    disposeCateAgentEndpoint: vi.fn(),
  },
}))
vi.mock('../../main/extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission }))
vi.mock('../../main/actorStore', () => ({ actorStore }))
vi.mock('../../main/actorActivity', () => ({ actorActivity }))
vi.mock('../../main/actorOperations', () => ({ actorOperations: actorGates }))
vi.mock('../../main/settingsFile', () => ({ getSetting }))

import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { checkSessionReadable } from './sessionTail'
import { installSkillsSetting } from './installSkillsSetting'
import { notifySkillsAdded } from '../../skills/main/skillsChanges'
import { mirrorProfile } from './profileMirror'
import { CodingManager } from './codingManager'
import * as truncateChat from './truncateChat'
import * as attachedChats from './attachedChats'
import log from '../../main/logger'
import * as projectChats from '../../main/projectChatsStore'
import * as naming from './agentNaming'
import * as workspaceAbout from '../../main/workspaceAbout'
import { getWorkspaceConfig } from '../../main/workspaceConfigStore'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'

it('adopts a sleeping chat without restarting it when its panel opens again', async () => {
  const manager = new CodingManager(fakeAuthManager)
  const session = { client: { isStarted: () => false, isSleeping: () => true }, panelId: 'sleep-adopt' }
  ;(manager as any).sessions.set('sleep-adopt', session)
  await manager.create(openWorkspaceOptions({ panelId: 'sleep-adopt', workspaceId: 'ws', cwd: '/repo' }), {} as never)
  expect((manager as any).sessions.get('sleep-adopt')).toBe(session)
})
import { startPi, requireHarnessNode } from '../../test/piHarness/harness'
import { AgentLifecycleController, isRunning } from './agentLifecycle'
import type { AuthManager } from './authManager'
import { runtimes } from '../../main/runtime/runtimeManager'
import { runtimeDisposed } from '../../main/runtime/runtimeErrors'
import { PiRpcClient } from './piRpcClient'
import { prepareCodingDir } from './codingDir'
import { syncWorkspaceSkills } from '../../skills/main/skillsMirror'
import { seedCateCliSkill } from '../../skills/main/seedWorkspaceCliSkill'
import { AUTH_CHANGED, CODING_EVENT } from '../../shared/ipc-channels'
import { workspaceCateApi } from '../../main/extensions/workspaceHostApi'
import { pauseStore } from '../../main/agents/pauseStore'
import { IdleAgentProcess } from './agentSleep'

const fakeAuthManager = { setOnChange: vi.fn() } as unknown as AuthManager

describe('chat history removal', () => {
  it('blocks a concurrent prompt and switches back when committing the chat fails', async () => {
    const manager = new CodingManager(fakeAuthManager)
    const panelId = 'cate-direct:history'
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() } as never
    let file = '/repo/.cooperate/agent/sessions/original.jsonl'
    const original = file
    const shortened = file.replace('.jsonl', '-shortened.jsonl')
    const rollback = vi.fn(async () => {})
    const client = {
      getState: vi.fn(async () => ({ sessionFile: file })),
      switchSession: vi.fn(async (target: string) => { file = target; return { cancelled: false } }),
      prompt: vi.fn(),
    }
    const session = { panelId, workspaceId: 'ws', runtime: { id: 'local' }, sender, client, lifecycle: { lifecycle: { state: 'settled', openDialogs: 0 } } }
    ;(manager as any).sessions.set(panelId, session)
    const stage = vi.spyOn(truncateChat, 'stageChatHistory').mockResolvedValue({ path: shortened, file: shortened, messages: [], lastMessageAt: 1, rollback })
    const commit = vi.spyOn(projectChats, 'replaceProjectChatHistory').mockImplementation(async () => {
      await expect(manager.prompt(panelId, 'concurrent')).rejects.toThrow()
      expect(client.prompt).not.toHaveBeenCalled()
      throw new Error('commit failed')
    })
    try {
      await expect(manager.truncateHistory(panelId, 'entry', 'revision', sender)).rejects.toThrow('commit failed')
      expect(client.switchSession.mock.calls).toEqual([[shortened], [original]])
      expect(rollback).toHaveBeenCalledOnce()
      expect(file).toBe(original)
    } finally {
      stage.mockRestore()
      commit.mockRestore()
    }
  })
})

describe('CodingManager mission cleanup', () => {
  beforeEach(() => stopCodingAgentsForMission.mockClear())

  it('stops workers even when the deleted chat has no live main-agent session, and with no window to send through', async () => {
    const manager = new CodingManager(fakeAuthManager)

    await manager.dispose('cate-direct:chat-1', { stopCodingAgents: true, workspaceId: 'workspace-1' })

    // Main keeps every run, so no window is needed to stop them (Always-On Server REQ-007 AC3).
    expect(stopCodingAgentsForMission).toHaveBeenCalledWith('workspace-1', 'cate-direct:chat-1')
  })
})

describe('CodingManager worktree skill preparation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(workspaceCateApi.ensureCateAgentEndpoint).mockResolvedValue(null)
    vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
    actorStore.actorForSession.mockReturnValue({
      id: 'human:one', displayName: 'Matt', kind: 'human', createdAt: '2026-08-28T12:00:00.000Z',
    })
    actorGates.requireSpawn.mockImplementation(() => {})
    getSetting.mockReturnValue(null)
  })

  it.each(['local', 'voice', 'write-failure'] as const)('T-I-008 writes skills before starting the chat and tolerates write failure (%s)', async variant => {
    if(variant==='write-failure')vi.mocked(installSkillsSetting).mockRejectedValueOnce(new Error('read-only'))
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), id: 'local', agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ thinkingLevel: 'off' }),
      setThinkingLevel:vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)

    await new CodingManager(fakeAuthManager).create(
      openWorkspaceOptions({ panelId: `skills-launch-${variant}`, workspaceId: 'workspace-1', cwd: '/repo', workspaceRoot: '/repo', ...(variant==='voice'?{voice:{thinkingLevel:'low' as const,rootPath:'/repo',chatId:'skills-voice'}}:{}) }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
    )

    expect(client.start).toHaveBeenCalledOnce()
    expect(vi.mocked(installSkillsSetting).mock.lastCall?.slice(0, 3)).toEqual([expect.objectContaining({ agent: runtime.agent }), '/repo', '/repo'])
    expect(vi.mocked(installSkillsSetting).mock.invocationCallOrder[0]).toBeLessThan(client.start.mock.invocationCallOrder[0])
  })

  it('T-I-23.2.14 a workspace on a joined server app never starts a chat here, even when the server offers no services; a local one does (INV-04)', async () => {
    const { installJoinedRuntimeCheck } = await import('../../main/serve/joinedRuntimes')
    const { parseLocator } = await import('../../shared/runtimeLocator')
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), id: 'srv_joined', agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    vi.mocked(parseLocator).mockImplementation((p: string) => ({ runtimeId: 'srv_joined', path: p }))
    installJoinedRuntimeCheck(() => false, id => id === 'srv_joined')
    try {
      const failure = await new CodingManager(fakeAuthManager).create(
        openWorkspaceOptions({ panelId: 'joined-no-services', workspaceId: 'workspace-joined', cwd: '/repo', workspaceRoot: '/repo' }),
        { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
      ).then(() => null, (error: unknown) => error)
      expect(failure).toMatchObject({ code: 'server-chats-unavailable', ref: { key: 'agent:codingSession.serverChatsUnavailable' } })
      expect((failure as Error).message).not.toMatch(/srv_|joined-no-services/)
      // Nothing was prepared on the server and no agent was started from here.
      expect(prepareCodingDir).not.toHaveBeenCalled()
      expect(PiRpcClient).not.toHaveBeenCalled()
    } finally {
      vi.mocked(parseLocator).mockImplementation((p: string) => ({ runtimeId: 'local', path: p }))
      installJoinedRuntimeCheck(() => false, () => false)
    }
  })

  it("phase17 T-I-087 a worktree chat's file recorder filters with its workspace's exclusion list", async () => {
    const runtime = {
      file: {}, validatePathStrict: vi.fn(async (p: string) => p), id: 'local',
      agent: { ensurePi: vi.fn().mockResolvedValue(undefined) },
    }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off']), getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ thinkingLevel: 'off' }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const lists: Record<string, string[]> = { '/repo': ['private-build'], '/other': ['other-only'] }
    vi.mocked(getWorkspaceConfig).mockImplementation(root =>
      resolveWorkspaceConfig({ version: 1, files: { excluded: lists[root] ?? [] } }))
    // Cleared through Object.assign so the checks below aren't narrowed to undefined.
    Object.assign(recorderFixture, { exclusions: undefined })
    try {
      await new CodingManager(fakeAuthManager).create(
        openWorkspaceOptions({
          panelId: 'recorder-exclusions', workspaceId: 'workspace-1',
          cwd: '/repo/.cooperate/worktrees/x', workspaceRoot: '/repo',
        }),
        { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
      )
      expect(recorderFixture.exclusions?.()).toEqual(['private-build'])
      // The list is read live, so a later change to the workspace's list applies.
      lists['/repo'] = ['changed']
      expect(recorderFixture.exclusions?.()).toEqual(['changed'])
    } finally { vi.mocked(getWorkspaceConfig).mockReset() }
  })

  it('T-U-3b.1.33 applies the remembered thinking level after readiness for a new chat', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    getSetting.mockImplementation((key: string) => key === 'agentDefaultThinkingLevel' ? 'medium' : null)
    let releaseThinking!: () => void
    const thinkingApplied = new Promise<void>((resolve) => { releaseThinking = resolve })
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ thinkingLevel: 'off' }),
      setThinkingLevel: vi.fn(() => thinkingApplied),
      prompt: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)

    const manager = new CodingManager(fakeAuthManager)
    let created = false
    const creating = manager.create(
      openWorkspaceOptions({ panelId: 'new-chat', workspaceId: 'workspace-1', cwd: '/repo' }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
    ).then(() => { created = true })
    await vi.waitFor(() => expect(client.setThinkingLevel).toHaveBeenCalledOnce())
    expect(created).toBe(false)
    releaseThinking()
    await creating

    await manager.prompt('new-chat', 'first prompt')
    expect(client.prompt).toHaveBeenCalledOnce()
    expect(client.setThinkingLevel.mock.invocationCallOrder[0]).toBeLessThan(
      client.prompt.mock.invocationCallOrder[0],
    )
    expect(client.setThinkingLevel).toHaveBeenCalledOnce()
    expect(client.setThinkingLevel).toHaveBeenCalledWith('medium')
    expect(client.getState.mock.invocationCallOrder[0]).toBeLessThan(
      client.setThinkingLevel.mock.invocationCallOrder[0],
    )
  })

  // Always-On Server Fixes REQ-001 AC1: a screen asked "is it running?" before the session was
  // registered; the start listener is what lets it ask again, so it must fire once the answer is yes.
  it('T-I-23.3.01 tells the chat-start listeners once its session is registered, so getState answers for it then', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue([]), getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ sessionFile: '/repo/.pi/new.jsonl' }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined), prompt: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const manager = new CodingManager(fakeAuthManager)
    const told: Array<{ root: string; panel: string; running: unknown }> = []
    const stop = manager.subscribeChatStarts((root, panel) => { told.push({ root, panel, running: (manager as any).sessions.has(panel) }) })
    expect(await manager.getState('started-later')).toBeNull()
    await manager.create(openWorkspaceOptions({ panelId: 'started-later', workspaceId: 'workspace-1', cwd: '/repo/.cooperate/worktrees/x', workspaceRoot: '/repo' }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    expect(told).toEqual([{ root: '/repo', panel: 'started-later', running: true }])
    expect(await manager.getState('started-later')).toMatchObject({ sessionFile: '/repo/.pi/new.jsonl' })
    stop()
    await manager.create(openWorkspaceOptions({ panelId: 'after-stop', workspaceId: 'workspace-1', cwd: '/repo' }), { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    expect(told).toHaveLength(1)
  })

  // REQ-001 AC1, REQ-002 AC1: a screen that opens a chat running here may have no model of its
  // own for it (the chat record names none; the screen's sign-ins don't have the server's model).
  it('T-I-23.3.01 a receiver that opens a running chat is told the model it runs on, with its state', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue([]), getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ sessionFile: '/repo/.pi/new.jsonl', model: { provider: 'faux', id: 'faux-1' } }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined), prompt: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const manager = new CodingManager(fakeAuthManager)
    const options = openWorkspaceOptions({ panelId: 'running-chat', workspaceId: 'workspace-1', cwd: '/repo' })
    await manager.create(options, { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    const screen = { id: 9, isDestroyed: () => false, send: vi.fn() }
    await manager.create({ ...options, model: { provider: 'openai', model: 'gpt-4o-mini' } }, screen as never)
    const events = screen.send.mock.calls.map(call => call[1].event)
    expect(events.map(event => event.type)).toEqual(['cate_agent_state', 'cate_model_changed'])
    expect(events[1]).toEqual({ type: 'cate_model_changed', model: { provider: 'faux', model: 'faux-1' } })
    screen.send.mockClear()
    await manager.create(options, screen as never)
    expect(screen.send).toHaveBeenCalledExactlyOnceWith(CODING_EVENT, { panelId: 'running-chat', event: events[1] })
    expect(client.start).toHaveBeenCalledOnce()
  })

  it('T-I-23.3.01 a receiver that opens a chat whose model was refused is told that model and the hold, with no failed turn', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue([]), getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ sessionFile: '/repo/.pi/new.jsonl', model: { provider: 'faux', id: 'faux-1' } }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined), prompt: vi.fn().mockResolvedValue(undefined),
      setModel: vi.fn().mockRejectedValue(new Error('Model not found')),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const manager = new CodingManager(fakeAuthManager)
    const options = openWorkspaceOptions({ panelId: 'held-chat', workspaceId: 'workspace-1', cwd: '/repo' })
    await manager.create(options, { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    const GONE = { provider: 'faux', model: 'faux-removed' }
    // A send's refusal, not only a switch's: the screen that opens later gets the hold, not that turn's row.
    await expect(manager.setModel('held-chat', GONE, true)).rejects.toMatchObject({ code: 'modelGone' })
    const screen = { id: 9, isDestroyed: () => false, send: vi.fn() }
    await manager.create(options, screen as never)
    const events = screen.send.mock.calls.map(call => call[1].event)
    expect(events.map(event => event.type)).toEqual(['cate_agent_state', 'cate_model_changed', 'error'])
    expect(events[1]).toEqual({ type: 'cate_model_changed', model: GONE })
    expect(events[2]).toMatchObject({ code: 'modelGone', modelUnavailable: true, switchRefused: true })
    expect(client.setModel).toHaveBeenCalledOnce()
  })

  it('T-I-23.3.01 a receiver that opens the held chat again (its window reloaded) is told the model and the hold again, and nothing else', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue([]), getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ sessionFile: '/repo/.pi/new.jsonl', model: { provider: 'faux', id: 'faux-1' } }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined), prompt: vi.fn().mockResolvedValue(undefined),
      setModel: vi.fn().mockRejectedValue(new Error('Model not found')),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const manager = new CodingManager(fakeAuthManager)
    const options = openWorkspaceOptions({ panelId: 'held-chat', workspaceId: 'workspace-1', cwd: '/repo' })
    await manager.create(options, { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    const screen = { id: 9, screen: true, isDestroyed: () => false, send: vi.fn() }
    await manager.create(options, screen as never)
    const GONE = { provider: 'faux', model: 'faux-removed' }
    await expect(manager.setModel('held-chat', GONE)).rejects.toMatchObject({ code: 'modelGone' })
    screen.send.mockClear()
    await manager.create(options, screen as never)
    const events = screen.send.mock.calls.map(call => call[1].event)
    expect(events.map(event => event.type)).toEqual(['cate_model_changed', 'error'])
    expect(events[0]).toEqual({ type: 'cate_model_changed', model: GONE })
    expect(events[1]).toMatchObject({ code: 'modelGone', modelUnavailable: true, switchRefused: true })
  })

  it('T-U-3b.1.33 does not lose the default when readiness takes longer than five seconds', async () => {
    vi.useFakeTimers()
    try {
      const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
      vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
      getSetting.mockImplementation((key: string) => key === 'agentDefaultThinkingLevel' ? 'high' : null)
      let resolveReady!: (value: { thinkingLevel: string }) => void
      const readiness = new Promise<{ thinkingLevel: string }>((resolve) => { resolveReady = resolve })
      const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
        start: vi.fn().mockResolvedValue(undefined),
        isStarted: vi.fn(() => true),
        getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn(() => readiness),
        setThinkingLevel: vi.fn().mockResolvedValue(undefined),
        onEvent: vi.fn(() => vi.fn()),
        onExit: vi.fn(() => vi.fn()),
      }
      vi.mocked(PiRpcClient).mockImplementation(() => client as never)
      let created = false

      const creating = new CodingManager(fakeAuthManager).create(
        openWorkspaceOptions({ panelId: 'slow-new-chat', workspaceId: 'workspace-1', cwd: '/repo' }),
        { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
      ).then(() => { created = true })
      await vi.advanceTimersByTimeAsync(5_001)
      expect(created).toBe(false)
      expect(client.setThinkingLevel).not.toHaveBeenCalled()

      resolveReady({ thinkingLevel: 'off' })
      await creating
      expect(client.setThinkingLevel).toHaveBeenCalledOnce()
      expect(client.setThinkingLevel).toHaveBeenCalledWith('high')
    } finally {
      vi.useRealTimers()
    }
  })

  it('T-U-3b.1.34 preserves a resumed session thinking level', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    getSetting.mockReturnValue('high')
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({ thinkingLevel: 'low', sessionFile: '/repo/session.jsonl' }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)

    await new CodingManager(fakeAuthManager).create(
      openWorkspaceOptions({ panelId: 'resume', workspaceId: 'workspace-1', cwd: '/repo', sessionFile: '/repo/session.jsonl' }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
    )

    expect(client.setThinkingLevel).not.toHaveBeenCalled()
  })

  it('T-U-2.3.11 / AUX-2.3.15 rejects pi session start before touching the runtime', async () => {
    const caller = {
      id: 'agent:caller', displayName: 'Caller', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    actorStore.getActor.mockReturnValue(caller)
    actorGates.requireSpawn.mockImplementation(() => {
      throw Object.assign(new Error("Actor Caller does not hold 'spawn'"), { code: 'capability-missing' })
    })
    const manager = new CodingManager(fakeAuthManager)

    await expect(manager.create(
      openWorkspaceOptions({
        panelId: 'panel-denied',
        workspaceId: 'workspace-1',
        cwd: '/repo',
        callerActorId: caller.id,
      }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
    )).rejects.toMatchObject({ code: 'capability-missing' })
    expect(runtimes.resolve).not.toHaveBeenCalled()
  })

  it.each([
    ['a new agent takes the chat\'s saved name', undefined, '  Old notes  ', { goal: 'Old notes' }],
    ['an agent with its own goal keeps it', { id: 'cate-agent:workspace-1:panel-goal', goal: 'Agent goal' }, 'Old notes', {}],
    ['a saved name over 110 characters is not given', undefined, 'x'.repeat(111), {}],
  ])('%s', async (_name, prior, goal, expected) => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''), getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({ copied: [], updated: [], removed: [], preserved: [], warnings: [] })
    actorStore.getActor.mockImplementation((id: string) => prior?.id === id ? prior : undefined)
    const manager = new CodingManager(fakeAuthManager)
    await manager.create(openWorkspaceOptions({ panelId: 'panel-goal', workspaceId: 'workspace-1', cwd: '/repo', goal }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    const metadata = (actorStore.registerPi.mock.calls.at(-1) as unknown[])[3] as Record<string, unknown>
    if ('goal' in expected) expect(metadata).toMatchObject(expected)
    else expect(metadata).not.toHaveProperty('goal')
    actorStore.getActor.mockReset()
  })

  it('T-U-2.1.14 registers and binds a pi actor before starting its session', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({
      copied: [],
      updated: [],
      removed: [],
      preserved: [],
      warnings: [],
    })

    const manager = new CodingManager(fakeAuthManager)
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() } as never
    await manager.create(
      openWorkspaceOptions({
        panelId: 'panel-worktree',
        workspaceId: 'workspace-1',
        workspaceRoot: '/repo/base',
        cwd: '/repo/worktree',
      }),
      sender,
    )

    expect(syncWorkspaceSkills).toHaveBeenCalledWith('/repo/base', '/repo/worktree', { scopeId: 'workspace-1', ownerWindowId: 41 })
    expect(seedCateCliSkill).toHaveBeenCalledWith('/repo/base', { scopeId: 'workspace-1', ownerWindowId: 41 })
    expect(vi.mocked(seedCateCliSkill).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(syncWorkspaceSkills).mock.invocationCallOrder[0],
    )
    expect(vi.mocked(syncWorkspaceSkills).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prepareCodingDir).mock.invocationCallOrder[0],
    )
    expect(client.start).toHaveBeenCalledOnce()
    expect(actorStore.registerPi).toHaveBeenCalledWith('workspace-1', 'panel-worktree', undefined, { startedBy: { kind: 'actor', actorId: 'human:one' } })
    expect(actorStore.bind).toHaveBeenCalledWith(
      'cate-agent:workspace-1:panel-worktree',
      'cate-agent:workspace-1:panel-worktree',
    )
    expect(actorStore.bind.mock.invocationCallOrder[0]).toBeLessThan(client.start.mock.invocationCallOrder[0])
    expect(workspaceCateApi.claimCateAgentPanel).toHaveBeenCalledWith(
      'workspace-1',
      'panel-worktree',
      'cate-agent:workspace-1:panel-worktree',
      sender,
    )
    expect(client.start.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(workspaceCateApi.claimCateAgentPanel).mock.invocationCallOrder[0],
    )
    expect(workspaceCateApi.ensureCateAgentEndpoint).toHaveBeenCalledWith(
      'workspace-1',
      'panel-worktree',
      '/repo/worktree',
      sender,
    )
    expect(PiRpcClient).toHaveBeenCalledWith(expect.objectContaining({ agent: runtime.agent }), expect.objectContaining({
      env: expect.objectContaining({
        COOPERATE_PANEL_ID: 'panel-worktree',
      }),
    }))
  })

  it('waits for the embedded skill seed before starting Pi in a workspace without .agents', async () => {
    let finishSeed!: () => void
    let seedStarted!: () => void
    const started = new Promise<void>(resolve => { seedStarted = resolve })
    const seedDone = new Promise<void>(resolve => { finishSeed = resolve })
    vi.mocked(seedCateCliSkill).mockImplementationOnce(async () => {
      seedStarted()
      await seedDone
    })
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const manager = new CodingManager(fakeAuthManager)
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() } as never
    const creating = manager.create(openWorkspaceOptions({ panelId: 'panel-no-agents-dir', workspaceId: 'workspace-1', cwd: '/repo/no-agents-dir' }), sender)
    await started
    expect(client.start).not.toHaveBeenCalled()
    finishSeed()
    await creating
    expect(client.start).toHaveBeenCalledOnce()
    expect(seedCateCliSkill).toHaveBeenCalledWith('/repo/no-agents-dir', { scopeId: 'workspace-1', ownerWindowId: 41 })
  })

  it('T-U-013 never installs the subagent extension and deletes a pre-existing cate-subagent directory', async () => {
    const files = new Set(['/agent/extensions/cate-subagent'])
    const remove = vi.fn(async (p: string) => { files.delete(p) })
    const stat = vi.fn(async (p: string) => { if (!files.has(p)) throw Error('ENOENT'); return {} })
    const runtime = { validatePathStrict: vi.fn(async (p: string) => p), id: 'local', agent: { ensurePi: vi.fn().mockResolvedValue(undefined) }, file: { stat, remove } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const manager = new CodingManager(fakeAuthManager)
    await manager.create(openWorkspaceOptions({ panelId: 'panel-legacy-subagent', workspaceId: 'workspace-1', cwd: '/repo' }), { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    expect(remove).toHaveBeenCalledWith('/agent/extensions/cate-subagent', { scopeId: 'workspace-1', ownerWindowId: 41 })
    expect(files.size).toBe(0)
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(client.start.mock.invocationCallOrder[0])
  })

  it('AUX-3.4.03 keeps pi running when another actor already owns its panel', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({
      copied: [], updated: [], removed: [], preserved: [], warnings: [],
    })
    vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({
      ok: false,
      code: 'claim-held-by-other',
      message: 'Panel is claimed by Claude Code',
    })

    const manager = new CodingManager(fakeAuthManager)
    await expect(manager.create(
      openWorkspaceOptions({ panelId: 'panel-owned', workspaceId: 'workspace-1', cwd: '/repo' }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
    )).resolves.toBeUndefined()

    expect(client.stop).not.toHaveBeenCalled()
    expect(workspaceCateApi.disposeCateAgentEndpoint).not.toHaveBeenCalled()
    expect(actorStore.endSession).not.toHaveBeenCalled()
    expect((manager as unknown as { sessions: Map<string, unknown> }).sessions.has('panel-owned')).toBe(true)
  })

  it('disposes a managed worker when its host disappears during startup', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn(async () => { interruptPanels.length = 0 }), stop: vi.fn(async () => {}),
      rejectAllPending: vi.fn(), isStarted: vi.fn(() => true), getStderr: vi.fn(() => ''),
      getAvailableThinkingLevels: vi.fn(async () => ['off']), getState: vi.fn(async () => ({})),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    const manager = new CodingManager(fakeAuthManager)
    interruptPanels.push({ panelId: 'closing-host', workspaceId: 'workspace-1', type: 'cateAgent' } as WindowPanelInfo)
    await expect(manager.create(openWorkspaceOptions({ panelId: 'closing-worker', askerPanelId: 'closing-host', workspaceId: 'workspace-1', cwd: '/repo', actorMetadata: { parentActorId: 'parent' } }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never)).rejects.toThrow('Worker panel closed before startup completed')
    expect(client.stop).toHaveBeenCalledOnce()
    expect(manager.callerForPanel('closing-worker')).toBeUndefined()
  })

  it('closing a physical worker host disposes its runtime once and preserves manual chats and other hosts', async () => {
    const manager = new CodingManager(fakeAuthManager)
    const workerStop = vi.fn(async () => {})
    const manualStop = vi.fn(async () => {})
    const otherStop = vi.fn(async () => {})
    const makeSession = (panelId: string, physicalPanelId: string, stop: typeof workerStop) => ({
      panelId, physicalPanelId, actorId: panelId, workspaceId: 'ws',
      sender: { isDestroyed: () => false, send: vi.fn() },
      client: { stop, rejectAllPending: vi.fn() }, lifecycle: { dispose: vi.fn() },
      unsubscribeEvents: vi.fn(), disposeExitWatcher: vi.fn(), disposeAuthWatcher: vi.fn(),
    })
    const sessions = (manager as unknown as { sessions: Map<string, unknown> }).sessions
    sessions.set('worker-session', makeSession('worker-session', 'worker-host', workerStop))
    sessions.set('manual-session', makeSession('manual-session', 'worker-host', manualStop))
    sessions.set('other-worker', makeSession('other-worker', 'other-host', otherStop))
    actorStore.getActor.mockImplementation(id => ({ id, ...(id !== 'manual-session' ? { parentActorId: 'parent' } : {}) }) as never)
    await manager.disposeWorkersForHost('other-workspace', 'worker-host')
    expect(workerStop).not.toHaveBeenCalled()
    await Promise.all([manager.disposeWorkersForHost('ws', 'worker-host'), manager.disposeWorkersForHost('ws', 'worker-host')])
    expect(workerStop).toHaveBeenCalledOnce()
    expect(manualStop).not.toHaveBeenCalled()
    expect(otherStop).not.toHaveBeenCalled()
    expect(sessions.has('worker-session')).toBe(false)
    expect(sessions.has('manual-session')).toBe(true)
    expect(actorStore.endSession).toHaveBeenCalledWith('cate-agent:ws:worker-session')
  })

  // Covers: T-U-2.5.27
  it('terminates pi while sending a persistent process-ended indicator to its panel', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      rejectAllPending: vi.fn(),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn((_listener: (event: unknown) => void) => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({
      copied: [], updated: [], removed: [], preserved: [], warnings: [],
    })
    const manager = new CodingManager(fakeAuthManager)
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() }
    await manager.create(openWorkspaceOptions({ panelId: 'panel-ended', workspaceId: 'workspace-1', cwd: '/repo' }), sender as never)

    const feed = client.onEvent.mock.calls[0][0]
    feed({ type: 'agent_start' })
    feed({ type: 'extension_ui_request', method: 'input', id: 'a' })
    expect(manager.getLifecycle('panel-ended')?.state).toBe('waiting')
    sender.send.mockClear()
    await expect(manager.terminateActor('cate-agent:workspace-1:panel-ended')).resolves.toBe(true)

    expect(client.stop).toHaveBeenCalledOnce()
    expect(sender.send).toHaveBeenCalledWith('coding:event', expect.objectContaining({
      panelId: 'panel-ended', event: { type: 'error', message: 'Process ended', code: 'processEnded', messageRef: { key: 'agent:errors.processEnded' } },
    }))
    const states = sender.send.mock.calls.map(call => call[1].event).filter(event => event.type === 'cate_agent_state')
    expect(states).toEqual([{ type: 'cate_agent_state', state: 'failed', errorMessage: 'Process ended', errorCode: 'processEnded', errorRef: { key: 'agent:errors.processEnded' }, openDialogs: 0 }])
    expect(actorStore.endSession).toHaveBeenCalledWith('cate-agent:workspace-1:panel-ended')
  })

  it('T-U-3b.2.24 T-I-3b.1.20 AUX-2.3.12 arms pi activity only from lifecycle transitions', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    let eventListener: ((event: { type: string; [key: string]: unknown }) => void) | undefined
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn((listener: typeof eventListener) => {
        eventListener = listener
        return vi.fn()
      }),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({
      copied: [], updated: [], removed: [], preserved: [], warnings: [],
    })

    const manager = new CodingManager(fakeAuthManager)
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() } as never
    await manager.create(openWorkspaceOptions({ panelId: 'panel-activity', workspaceId: 'workspace-1', cwd: '/repo' }), sender)

    // T-I-3b.1.20: new Pi vocabulary crosses the main subscription unchanged.
    for (const type of ['thinking_level_changed', 'summarization_retry_scheduled',
      'summarization_retry_attempt_start', 'summarization_retry_finished',
      'bash_execution_update', 'entry_appended', 'session_info_changed']) {
      const event = { type, level: 'medium' }
      expect(() => eventListener?.(event)).not.toThrow()
      expect((sender as unknown as { send: ReturnType<typeof vi.fn> }).send)
        .toHaveBeenCalledWith(CODING_EVENT, { panelId: 'panel-activity', event })
    }
    expect(actorActivity.arm).not.toHaveBeenCalled()

    const published = (sender as unknown as { send: ReturnType<typeof vi.fn> }).send.mock.calls.length
    eventListener?.({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'cate:file-observation:v1',
      statusText: JSON.stringify({ toolCallId: 'unknown', toolName: 'write', path: '/repo/private.md', existed: false }) })
    expect((sender as unknown as { send: ReturnType<typeof vi.fn> }).send).toHaveBeenCalledTimes(published)
    expect(actorActivity.arm).not.toHaveBeenCalled()

    eventListener?.({ type: 'agent_start' })
    expect(actorActivity.arm).toHaveBeenLastCalledWith(
      'cate-agent:workspace-1:panel-activity',
      'active',
    )
    eventListener?.({ type: 'agent_end', willRetry: true })
    expect(actorActivity.arm).toHaveBeenCalledTimes(1)
    eventListener?.({ type: 'agent_end', willRetry: false })
    eventListener?.({ type: 'turn_end' })
    expect(actorActivity.arm).toHaveBeenCalledTimes(1)
    eventListener?.({ type: 'extension_ui_request', method: 'input', id: 'a' })
    expect(manager.getLifecycle('panel-activity')).toEqual({ state: 'waiting', openDialogs: 1 })
    expect(actorActivity.arm).toHaveBeenLastCalledWith(
      'cate-agent:workspace-1:panel-activity',
      'idle',
    )
  })

  it('T-U-3b.2.09 sends identical full process diagnostics through failed lifecycle and error', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    let exitListener: ((code: number | null, stderr: string) => void) | undefined
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn((listener: typeof exitListener) => {
        exitListener = listener
        return vi.fn()
      }),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({
      copied: [],
      updated: [],
      removed: [],
      preserved: [],
      warnings: [],
    })
    const send = vi.fn()
    const manager = new CodingManager(fakeAuthManager)

    await manager.create(
      openWorkspaceOptions({
        panelId: 'panel-crash',
        workspaceId: 'workspace-1',
        workspaceRoot: '/repo/base',
        cwd: '/repo/worktree',
      }),
      { id: 4, isDestroyed: () => false, send } as never,
    )
    exitListener?.(
      1,
      'Failed to load extension "/Users/anton/Dev/repo/private-extension.ts": ' +
        'Extension runtime not initialized.',
    )

    expect(send).toHaveBeenCalledWith(CODING_EVENT, {
      panelId: 'panel-crash',
      event: {
        type: 'error',
        message: 'Agent process exited (code 1).\nFailed to load extension "/Users/anton/Dev/repo/private-extension.ts": Extension runtime not initialized.',
        code: 'processExited',
        messageRef: { key: 'agent:errors.processExitedWithDetail', params: { code: 1, detail: 'Failed to load extension "/Users/anton/Dev/repo/private-extension.ts": Extension runtime not initialized.' } },
      },
    })
    expect(send).toHaveBeenCalledWith(CODING_EVENT, { panelId: 'panel-crash', event: { type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage: 'Agent process exited (code 1).\nFailed to load extension "/Users/anton/Dev/repo/private-extension.ts": Extension runtime not initialized.', errorCode: 'processExited', errorRef: { key: 'agent:errors.processExitedWithDetail', params: { code: 1, detail: 'Failed to load extension "/Users/anton/Dev/repo/private-extension.ts": Extension runtime not initialized.' } } } })
  })

  it('T-U-23.1.28 an agent idle when the connection closes is not recorded as failed; a working one still is', async () => {
    const stats = await import('../../main/agents/statsRuntime')
    const results = await import('../../main/agents/workerResults')
    const finalStats = vi.spyOn(stats, 'finalStats').mockResolvedValue(undefined)
    // The board release of a crashed top-level agent asks this first.
    const release = vi.spyOn(results, 'hasWorkerRun').mockReturnValue(true)
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({ copied: [], updated: [], removed: [], preserved: [], warnings: [] })
    for (const working of [false, true]) {
      finalStats.mockClear(); release.mockClear()
      let exitListener: ((code: number | null, stderr: string | undefined, reason?: 'connectionClosed') => void) | undefined
      let eventListener: ((event: unknown) => void) | undefined
      vi.mocked(PiRpcClient).mockImplementation(() => ({
        configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
        start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
        getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
        getStderr: vi.fn(() => ''), getState: vi.fn().mockResolvedValue({}),
        onEvent: vi.fn((listener: typeof eventListener) => { eventListener = listener; return vi.fn() }),
        onExit: vi.fn((listener: typeof exitListener) => { exitListener = listener; return vi.fn() }),
      }) as never)
      const send = vi.fn()
      const manager = new CodingManager(fakeAuthManager)
      const panelId = working ? 'panel-drop-working' : 'panel-drop-idle'
      await manager.create(openWorkspaceOptions({ panelId, workspaceId: 'workspace-1', workspaceRoot: '/repo', cwd: '/repo' }), { id: 4, isDestroyed: () => false, send } as never)
      const workerEvents: Array<{ type: string }> = []
      manager.subscribeWorkerEvents(event => workerEvents.push(event))
      if (working) eventListener?.({ type: 'agent_start' })

      exitListener?.(-1, undefined, 'connectionClosed')
      await new Promise((resolve) => setTimeout(resolve, 0))

      const exited = workerEvents.filter(event => event.type === 'exited')
      const errors = send.mock.calls.filter(([, envelope]) => (envelope as { event: { type: string } }).event.type === 'error')
      if (working) {
        expect(exited).toHaveLength(1)
        expect(finalStats).toHaveBeenCalledTimes(1)
        expect(release).toHaveBeenCalledTimes(1)
        expect(errors).toHaveLength(1)
      } else {
        expect(exited).toEqual([])
        expect(finalStats).not.toHaveBeenCalled()
        expect(release).not.toHaveBeenCalled()
        expect(errors).toEqual([])
      }
    }
    finalStats.mockRestore(); release.mockRestore()
  })

  it('rejects creation and removes the session when pi exits during readiness', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => false),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockRejectedValue(new Error('PiRpcClient not started')),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
      rejectAllPending: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)

    const manager = new CodingManager(fakeAuthManager)
    await expect(manager.create(
      openWorkspaceOptions({
        panelId: 'panel-early-exit',
        workspaceId: 'workspace-1',
        workspaceRoot: '/repo/base',
        cwd: '/repo/worktree',
      }),
      { id: 4, isDestroyed: () => false, send: vi.fn() } as never,
    )).rejects.toThrow('PiRpcClient not started')

    expect(client.rejectAllPending).toHaveBeenCalled()
    expect(client.stop).toHaveBeenCalled()
    expect((manager as unknown as { sessions: Map<string, unknown> }).sessions.has('panel-early-exit')).toBe(false)
  })

  it('T-U-071 a voice create enters the voice actors, a typed create does not, and dispose removes it', async () => {
    const { voiceActors } = await import('../../main/voice/voiceActors')
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    const client = () => ({ configureSleep: vi.fn(), refreshSleep: vi.fn(), isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      rejectAllPending: vi.fn(),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    })
    vi.mocked(PiRpcClient).mockImplementation(() => client() as never)
    vi.mocked(syncWorkspaceSkills).mockResolvedValue({ copied: [], updated: [], removed: [], preserved: [], warnings: [] })
    const manager = new CodingManager(fakeAuthManager)
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() } as never
    await manager.create(openWorkspaceOptions({ panelId: 'cate-direct:voice-chat', workspaceId: 'workspace-1', workspaceRoot: '/repo/base', cwd: '/repo/base', voice: { thinkingLevel: 'low', rootPath: '/repo/base', chatId: 'voice-chat' } }), sender)
    await manager.create(openWorkspaceOptions({ panelId: 'cate-direct:typed-chat', workspaceId: 'workspace-1', workspaceRoot: '/repo/base', cwd: '/repo/base' }), sender)
    // REQ-020 c10: only the voice conversation's agent has the human's map access.
    expect(voiceActors.has('cate-agent:workspace-1:cate-direct:voice-chat')).toBe(true)
    expect(voiceActors.has('cate-agent:workspace-1:cate-direct:typed-chat')).toBe(false)
    await manager.dispose('cate-direct:voice-chat')
    expect(voiceActors.has('cate-agent:workspace-1:cate-direct:voice-chat')).toBe(false)
    await manager.dispose('cate-direct:typed-chat')
  })

  it('replaces a stopped session instead of adopting it', async () => {
    const runtime = { file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn().mockResolvedValue(undefined) } }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    let firstStarted = true
    const first = {
      configureSleep: vi.fn(),
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => firstStarted),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
      rejectAllPending: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    }
    const second = {
      configureSleep: vi.fn(),
      start: vi.fn().mockResolvedValue(undefined),
      isStarted: vi.fn(() => true),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'high']),
      getStderr: vi.fn(() => ''),
      getState: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(PiRpcClient)
      .mockImplementationOnce(() => first as never)
      .mockImplementationOnce(() => second as never)

    const manager = new CodingManager(fakeAuthManager)
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() } as never
    const options = {
      panelId: 'panel-restart',
      workspaceId: 'workspace-1',
      workspaceRoot: '/repo/base',
      cwd: '/repo/worktree',
    }
    await manager.create(openWorkspaceOptions(options), sender)
    firstStarted = false
    await manager.create(openWorkspaceOptions(options), sender)

    expect(PiRpcClient).toHaveBeenCalledTimes(2)
    expect(first.rejectAllPending).toHaveBeenCalled()
    expect(second.start).toHaveBeenCalledOnce()
  })
})

function makeManager() {
  const mgr = new CodingManager(fakeAuthManager)
  const disposed: string[] = []
  // dispose() runs through withLock + disposeInternal; stub it so we assert
  // exactly which panels were targeted without touching real pi clients.
  vi.spyOn(mgr, 'dispose').mockImplementation(async (panelId: string) => {
    disposed.push(panelId)
  })
  // Inject sessions with only the fields disposeForWebContents reads.
  const sessions = (mgr as unknown as { sessions: Map<string, { sender: { id: number } }> }).sessions
  const inject = (panelId: string, senderId: number) =>
    sessions.set(panelId, { sender: { id: senderId } })
  return { mgr, disposed, inject }
}

describe('CodingManager.disposeForWebContents', () => {
  beforeEach(() => vi.clearAllMocks())

  it('disposes only sessions owned by the destroyed webContents', () => {
    const { mgr, disposed, inject } = makeManager()
    inject('a', 1)
    inject('b', 1)
    inject('c', 2)

    mgr.disposeForWebContents(1)

    expect(disposed.sort()).toEqual(['a', 'b'])
  })

  it('is a no-op when no session matches the webContents id', () => {
    const { mgr, disposed, inject } = makeManager()
    inject('a', 1)

    mgr.disposeForWebContents(99)

    expect(disposed).toEqual([])
  })

  it('leaves other windows sessions intact', () => {
    const { mgr, disposed, inject } = makeManager()
    inject('a', 1)
    inject('b', 2)
    inject('c', 2)

    mgr.disposeForWebContents(2)

    expect(disposed.sort()).toEqual(['b', 'c'])
  })
})

describe('CodingManager.disposeAllForQuit', () => {
  it('awaits every live session through the normal disposal path', async () => {
    const { mgr, inject } = makeManager()
    inject('a', 1)
    inject('b', 2)
    const finished: string[] = []
    const releases = new Map<string, () => void>()
    vi.spyOn(mgr, 'dispose').mockImplementation(panelId => new Promise<void>(resolve => {
      releases.set(panelId, () => { finished.push(panelId); resolve() })
    }))

    const lateEvents: unknown[] = []
    mgr.subscribeWorkerEvents(event => lateEvents.push(event))
    const cleanup = mgr.disposeAllForQuit(1000)
    expect(mgr.dispose).toHaveBeenCalledWith('a', { cause: 'app-quit' })
    // A worker may settle while teardown is queued behind another operation.
    ;(mgr as any).publishWorkerEvent({ type: 'settled', actorId: 'worker', panelId: 'a', workspaceId: 'ws', ending: { cause: 'assignment-ended' } })
    expect(lateEvents).toContainEqual(expect.objectContaining({ type: 'settled', ending: null }))
    expect([...releases.keys()].sort()).toEqual(['a', 'b'])
    releases.get('a')!()
    await Promise.resolve()
    expect(finished).toEqual(['a'])
    releases.get('b')!()
    expect(await cleanup).toBe('complete')
  })

  it('bounds a stalled session and identifies shutdown cancellation', async () => {
    const { mgr, inject } = makeManager()
    inject('a', 1)
    vi.spyOn(mgr, 'dispose').mockImplementation(() => new Promise<void>(() => {}))

    expect(await mgr.disposeAllForQuit(1)).toBe('timeout')
    expect(mgr.isExpectedQuitCancellation(runtimeDisposed())).toBe(true)
    expect(mgr.isExpectedQuitCancellation(new Error('Permission denied'))).toBe(false)
  })
})

// Exercise the manager's actual extension entry point with the shared lifecycle.
describe('CodingManager.runTurn', () => {
  beforeEach(() => vi.clearAllMocks())
  function fakeClient() {
    const listeners = new Set<(event: unknown) => void>()
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      emit: (event: { type: string; [key: string]: unknown }) => { lifecycle.dispatch(event); listeners.forEach(listener => listener(event)) },
      onEvent: (listener: (event: unknown) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      onExit: () => () => {}, prompt: vi.fn(async () => {}),
      clearQueue: async () => ({ steering: [], followUp: [] }), writeRaw: vi.fn(), abort: vi.fn(async () => {}),
    }
    const lifecycle = new AgentLifecycleController(client, { publish: vi.fn() })
    return { client, lifecycle }
  }
  const run = (session: unknown) => (new CodingManager(fakeAuthManager) as unknown as {
    runTurn(s: unknown, t: string): Promise<{ text: string; message: unknown }>
  }).runTurn(session, 'hi')
  const assistant = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }] })
  const toolOnly = { role: 'assistant', content: [{ type: 'toolCall', name: 'x' }] }
  it('T-U-3b.2.41 ignores both agent_end variants until agent_settled', async () => {
    const session = fakeClient(); const result = run(session); const done = vi.fn(); result.then(done)
    session.client.emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'retry' } })
    session.client.emit({ type: 'agent_end', willRetry: true }); await Promise.resolve(); expect(done).not.toHaveBeenCalled()
    const answer = assistant('the answer')
    session.client.emit({ type: 'message_end', message: answer })
    session.client.emit({ type: 'agent_end', willRetry: false }); await Promise.resolve(); expect(done).not.toHaveBeenCalled()
    session.client.emit({ type: 'agent_settled' })
    expect(await result).toEqual({ text: 'the answer', message: answer })
  })
  it('T-U-3b.2.42 returns the last message across queued follow-ups, even when it is tool-only', async () => {
    const session = fakeClient(); const result = run(session)
    session.client.emit({ type: 'message_end', message: assistant('prior answer') })
    session.client.emit({ type: 'agent_end' })
    session.client.emit({ type: 'message_end', message: toolOnly })
    session.client.emit({ type: 'agent_end' })
    session.client.emit({ type: 'agent_settled' })
    expect(await result).toEqual({ text: '', message: toolOnly })
  })
  it('returns empty text and the raw message when no turn carries text', async () => {
    const session = fakeClient(); const result = run(session)
    session.client.emit({ type: 'message_end', message: toolOnly }); session.client.emit({ type: 'agent_settled' })
    expect(await result).toEqual({ text: '', message: toolOnly })
  })
  it.each([['T-U-3b.2.43', 'error', 'model not supported'], ['T-U-3b.2.44', 'aborted', 'aborted']])('%s rejects %s only at settle', async (_id, stopReason, message) => {
    const session = fakeClient(); const result = run(session); const rejected = expect(result).rejects.toThrow(message)
    session.client.emit({ type: 'message_end', message: { role: 'assistant', content: [], stopReason, errorMessage: message } })
    session.client.emit({ type: 'agent_settled' }); await rejected
  })
  it('T-U-3b.2.36 stop without a session returns empty arrays', async () => {
    expect(await new CodingManager(fakeAuthManager).stop('absent')).toEqual({ steering: [], followUp: [] })
  })
})

// openForExtension keys extSessions by pi's session-file handle. Because a
// workspace's .cooperate/agent dir is SHARED across all its extensions, extension
// B could pass extension A's LIVE handle as `resume` and silently overwrite A's
// routing entry — stranding A's pi child in `sessions` (leak) and forking two
// extensions onto one jsonl. The open must refuse a handle already owned by a
// different extension.
describe('CodingManager.openForExtension session ownership', () => {
  beforeEach(() => vi.clearAllMocks())

  function makeExtManager() {
    const mgr = new CodingManager(fakeAuthManager)
    const sessions = (mgr as unknown as { sessions: Map<string, unknown> }).sessions
    // Stub create so opening injects a fake pi session for the panel without
    // spawning anything; the client just echoes back a session-file path.
    vi.spyOn(
      mgr as unknown as { create: (o: { panelId: string; sessionFile?: string }, s: unknown) => Promise<void> },
      'create',
    ).mockImplementation(async (opts) => {
      sessions.set(opts.panelId, {
        panelId: opts.panelId,
        sender: { id: 1 },
        client: { getState: async () => ({ sessionFile: opts.sessionFile ?? `fresh-${opts.panelId}` }) },
      })
    })
    vi.spyOn(
      mgr as unknown as { resolveDefaultModel: () => Promise<null> },
      'resolveDefaultModel',
    ).mockResolvedValue(null)
    const extSessions = (mgr as unknown as {
      extSessions: Map<string, { extensionId: string; panelId: string; handle: string }>
    }).extSessions
    return { mgr, sessions, extSessions }
  }

  const openOpts = (extensionId: string, resume?: string) => ({
    workspaceId: 'ws',
    locator: 'local:/ws',
    extensionId,
    sender: { id: 1 } as never,
    resume,
  })

  it('rejects an extension resuming a handle owned by a different extension', async () => {
    const { mgr, sessions, extSessions } = makeExtManager()

    // Extension A opens and owns handle H (its own session file).
    const { sessionId: H } = await mgr.openForExtension(openOpts('ext-a', '/ws/.cooperate/agent/H.jsonl'))
    const aPanel = extSessions.get(H)!.panelId
    expect(extSessions.get(H)!.extensionId).toBe('ext-a')

    // Extension B tries to resume A's live handle — must be refused, not overwrite.
    await expect(mgr.openForExtension(openOpts('ext-b', H))).rejects.toThrow(
      'session-owned-by-another-extension',
    )

    // A's routing survived unchanged and B did not strand a leaked pi session.
    expect(extSessions.get(H)!.extensionId).toBe('ext-a')
    expect(extSessions.get(H)!.panelId).toBe(aPanel)
    expect(sessions.has(aPanel)).toBe(true)
    expect(sessions.size).toBe(1)
  })

  it('still lets the same extension re-open its own live handle path', async () => {
    const { mgr, extSessions } = makeExtManager()

    const { sessionId: H } = await mgr.openForExtension(openOpts('ext-a', '/ws/.cooperate/agent/H.jsonl'))
    // The same extension re-opening while its session is live hits the
    // one-live-session-per-extension cap (agent-busy), never the ownership guard.
    await expect(mgr.openForExtension(openOpts('ext-a', H))).rejects.toThrow('agent-busy')
    expect(extSessions.get(H)!.extensionId).toBe('ext-a')
  })
})

it('T-U-3b.2.36 stop after an unexpected exit does not call the dead transport', async () => {
  const manager = new CodingManager(fakeAuthManager)
  const client = { isStarted: () => false }
  const lifecycle = { stop: vi.fn() }
  ;(manager as unknown as { sessions: Map<string, unknown> }).sessions.set('dead', { client, lifecycle })
  expect(await manager.stop('dead')).toEqual({ steering: [], followUp: [] })
  expect(lifecycle.stop).not.toHaveBeenCalled()
})

describe('Phase 3b.3 model and thinking discovery', () => {
  function setup(realAuth?: AuthManager) {
    vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
    const auth = { setOnChange: vi.fn(), listAvailableModels: vi.fn().mockResolvedValue([{ provider: 'static', id: 'one' }]) }
    const manager = new CodingManager(realAuth ?? auth as unknown as AuthManager)
    const send = vi.fn()
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn().mockResolvedValue(undefined), isStarted: vi.fn(() => true),
      getState: vi.fn().mockResolvedValue({ model: { provider: 'faux', id: 'faux-1' } }),
      getAvailableModels: vi.fn().mockResolvedValue([{ provider: 'faux', id: 'faux-1', name: 'Faux', contextWindow: 1000, reasoning: true }]),
      getAvailableThinkingLevels: vi.fn().mockResolvedValue(['off', 'low', 'high']),
      setModel: vi.fn().mockResolvedValue({ provider: 'faux', id: 'faux-1' }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined),
      getMessages: vi.fn().mockResolvedValue([]),
      getStderr: vi.fn(() => ''), onEvent: vi.fn((_listener: (event: unknown) => void) => vi.fn()), onExit: vi.fn(() => vi.fn()),
      rejectAllPending: vi.fn(), stop: vi.fn().mockResolvedValue(undefined),
    }
    vi.mocked(runtimes.resolve).mockReturnValue({ file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn() } } as never)
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    actorGates.requireSpawn.mockImplementation(() => {})
    actorStore.actorForSession.mockReturnValue({ id: 'human:one', displayName: 'Matt', kind: 'human', createdAt: '' })
    getSetting.mockReturnValue(null)
    const create = (overrides: Partial<Parameters<CodingManager['create']>[0]> = {}) =>
      manager.create(openWorkspaceOptions({ panelId: 'discovery', workspaceId: 'ws', cwd: '/repo',
        model: { provider: 'faux', model: 'faux-1' }, ...overrides,
      }), { id: 4, isDestroyed: () => false, send } as never)
    return { manager, client, send, auth, create }
  }
  // Real Pi sessions driven by the scripted faux model (the vitest form of `faux-pi`): each
  // kind of chat makes one real `read` tool call, and its journal events must name the
  // chat's actor and its host panel. A composer-started chat has no host panel, so its
  // events carry none, never the chat key (REQ-019 AC3).
  it.skipIf(!!requireHarnessNode()).each([
    { role: 'main', panelId: 'cate-direct:panel-chat', physical: 'agent-panel', remote: false },
    { role: 'main', panelId: 'cate-direct:remote-panel-chat', physical: 'remote-agent-panel', remote: true },
    { role: 'composer', panelId: 'cate-direct:composer-chat', physical: undefined, remote: false },
    { role: 'worker', panelId: 'cate-direct:worker-chat', physical: 'worker-panel', remote: false },
    { role: 'worker', panelId: 'cate-direct:public-worker', physical: 'public-panel', remote: false },
    { role: 'worker', panelId: 'cate-direct:nested', physical: 'nested-panel', remote: false },
    { role: 'main', panelId: 'cate-direct:unwritable', physical: 'full-panel', remote: false },
    { role: 'main', panelId: 'cate-direct:uncaptured', physical: 'uncaptured-panel', remote: false },
    { role: 'voice', panelId: 'cate-direct:voice-chat', physical: undefined, remote: false },
    { role: 'attached', panelId: 'cate-direct:attached-chat', physical: 'editor-panel', remote: false },
  ] as const)('T-I-24.1.05 T-I-25.1.36 T-I-25.1.37 T-I-25.1.38 $panelId attributes a scripted Pi $role chat\'s real tool call to its actor and host panel (remote: $remote)', async ({ role, panelId, physical, remote }) => {
    const { manager, create } = setup()
    const { PiRpcClient: RealClient } = await vi.importActual<typeof import('./piRpcClient')>('./piRpcClient')
    vi.mocked(PiRpcClient).mockImplementation((...args) => new RealClient(...args))
    const pi = await startPi([{ type: 'read', path: 'synthetic.md', then: 'Read the synthetic file.' }], { remoteTransport: remote })
    try {
      await fs.writeFile(path.join(pi.dir, 'synthetic.md'), 'Synthetic content')
      vi.spyOn(pi.client, 'start').mockResolvedValue(undefined)
      vi.mocked(PiRpcClient).mockImplementation(() => pi.client)
      const { sessionId } = await pi.client.getState() as { sessionId: string }
      const actor = 'cate-agent:ws:' + panelId
      const store = vi.fn(async () => [])
      const warn = vi.spyOn(log, 'warn')
      if (panelId === 'cate-direct:unwritable') store.mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
      const lead = 'cate-agent:ws:cate-direct:lead'
      const publicLead = 'cate-agent:ws:cate-direct:uncaptured'
      const parent = panelId === 'cate-direct:nested' ? 'worker-actor' : panelId === 'cate-direct:public-worker' ? publicLead : lead
      const base = { title: 'Synthetic', createdAt: 1, updatedAt: 1 }
      vi.spyOn(projectChats, 'loadChats').mockResolvedValue([
        { ...base, id: 'lead', private: true },
        { ...base, id: 'worker-chat', workerManaged: true, workerIdentity: { actorId: 'worker-actor', displayName: 'First', parentActorId: lead } },
        { ...base, id: 'nested', workerManaged: true, workerIdentity: { actorId: 'nested-actor', displayName: 'Second', parentActorId: 'worker-actor' } },
        { ...base, id: 'uncaptured' },
        { ...base, id: 'public-worker', workerManaged: true, workerIdentity: { actorId: 'public-actor', displayName: 'Public', parentActorId: publicLead } },
      ])
      vi.mocked(runtimes.resolve).mockReturnValue({
        id: remote ? 'srv_fixture' : 'local', file: { mkdir: vi.fn(), provenance: store,
          readRange: async (file:string, offset:number, length:number) => {
            const bytes = await fs.readFile(file)
            return { data: bytes.subarray(offset,offset+length), size: bytes.length }
          },
        }, validatePathStrict: vi.fn(async (p: string) => p),
        agent: { ensurePi: vi.fn() },
      } as never)
      vi.spyOn(attachedChats, 'attachedChatForSession').mockReturnValue(role === 'attached' ? {
        id: 'attached-chat', title: 'Synthetic attached chat', attachedToPanelId: 'editor-panel', createdAt: 1, updatedAt: 1,
      } : undefined as never)
      actorStore.registerPi.mockReturnValueOnce({
        id: actor, displayName: 'Fixture agent', kind: 'agent', createdAt: '',
        ...(role === 'worker' && { parentActorId: parent }),
      })
      captureFixture.active = panelId !== 'cate-direct:uncaptured'
      captureFixture.write.mockClear()
      await create({
        ...(role === 'voice' && { voice: { rootPath:'/repo',chatId:'voice-chat',thinkingLevel:'low' as const } }),
        panelId, askerPanelId: physical, ...(role === 'attached' && { attachedChat: true }),
        ...(role === 'worker' && { actorMetadata: { parentActorId: parent }, askerSaved: true }),
      })
      await manager.prompt(panelId, 'Read the synthetic file.')
      await pi.waitFor('tool_execution_end', event => event.toolName === 'read')
      await pi.waitFor('agent_end')
      await vi.waitFor(()=>expect(store).toHaveBeenCalledWith('/repo', {append:expect.objectContaining({
        agent:actor,chat:expect.objectContaining({id:panelId.slice('cate-direct:'.length), private: role === 'worker' && parent !== publicLead}),
        activity:expect.objectContaining({toolCallId:'scripted-tool',turn:expect.any(String),entryId:expect.any(String)}),
      })},expect.objectContaining({scopeId:'ws'})))
      // T-I-25.1.40 checks the manager's warning as well as the capture event.
      if (panelId === 'cate-direct:unwritable') {
        expect(warn).toHaveBeenCalledWith('[provenance] %s failed (%s)', 'read', 'ENOSPC')
        expect(captureFixture.write).toHaveBeenCalledWith(expect.objectContaining({ kind: 'provenance.record.fail' }))
        return
      }
      if (panelId === 'cate-direct:uncaptured') {
        expect(captureFixture.write).not.toHaveBeenCalled()
        return
      }
      const written = (captureFixture.write.mock.calls as unknown as Array<[Record<string, unknown>]>).map(([event]) => event)
      expect(written.find(event=>event.kind==='provenance.record')).toMatchObject({
        actor,ref:{session:'ses_'+sessionId,toolCall:'scripted-tool',entry:expect.any(String)},
        data:{sourceKind:'file',tool:'read',ms:expect.any(Number)}
      })
      const start = written.find(event => event.kind === 'agent.session.start')
      const call = written.find(event => event.kind === 'agent.tool.call')
      for (const event of [start, call]) {
        expect(event).toMatchObject({ ws: 'ws', actor, ref: expect.objectContaining({ session: 'ses_' + sessionId }) })
        expect(event?.panel).toBe(physical)
        expect(event?.runtime).toBe(remote ? 'unknown' : undefined)
      }
      expect(start?.data).toMatchObject({ role: role === 'voice' ? 'composer' : role, remote })
      expect(call).toMatchObject({ ref: { toolCall: 'scripted-tool' }, data: { tool: 'read', ok: true, args: { path: 'synthetic.md' } } })
      expect(written.some(event => event.panel === panelId)).toBe(false)
    } finally {
      vi.mocked(log.warn).mockRestore()
      vi.mocked(projectChats.loadChats).mockRestore()
      captureFixture.active = false
      await manager.dispose(panelId).catch(() => {})
      await pi.stop()
    }
  }, 30_000)

  it.each([
    ['authFailed','HTTP 401 unauthorized'],
    ['planLimit','HTTP 429 insufficient_quota'],
    ['providerUnreachable','connect ECONNREFUSED'],
    ['rateLimited','HTTP 429 rate_limit_error'],
  ])('phase17 T-I-158 %s failure never prompts or sets a fallback model',async (_kind, errorMessage)=>{
    const {manager,client,create}=setup()
    const listeners=new Set<(event:unknown)=>void>()
    client.onEvent.mockImplementation(listener=>{listeners.add(listener);return vi.fn(()=>{listeners.delete(listener)})})
    const prompt=vi.fn(async()=>{})
    Object.assign(client,{prompt})
    await create()
    await manager.prompt('discovery','A message for the selected model')
    expect(prompt).toHaveBeenCalledExactlyOnceWith('A message for the selected model',undefined)
    const before=client.setModel.mock.calls.length
    const emit=(event:unknown)=>listeners.forEach(listener=>listener(event))
    emit({type:'message_end',message:{role:'assistant',provider:'faux',model:'faux-1',content:[],stopReason:'error',errorMessage}})
    emit({type:'auto_retry_end',success:false,finalError:errorMessage})
    emit({type:'agent_end',willRetry:false})
    emit({type:'agent_settled'})
    await new Promise<void>(resolve=>setImmediate(resolve))
    expect(client.setModel).toHaveBeenCalledTimes(before)
    expect(prompt).toHaveBeenCalledTimes(1)
    expect((manager as unknown as {sessions:Map<string,{modelRef:unknown}>}).sessions.get('discovery')!.modelRef).toEqual({provider:'faux',model:'faux-1'})
  })
  it.each([
    ['failed', 'error', 'connect ECONNREFUSED', [{ kind: 'failure', code: 'providerUnreachable', model: { provider: 'faux', model: 'faux-1' }, messageAt: 1234 }]],
    ['completed', 'stop', undefined, []],
  ])('T-U-23.2.17 a %s turn saves its failure with the chat only when it failed', async (_label, stopReason, errorMessage, expected) => {
    const { client, create } = setup()
    const listeners = new Set<(event: unknown) => void>()
    client.onEvent.mockImplementation(listener => { listeners.add(listener); return vi.fn(() => { listeners.delete(listener) }) })
    client.getState.mockResolvedValue({ model: { provider: 'faux', id: 'faux-1' }, sessionFile: '/repo/.cooperate/agent/sessions/one.jsonl' } as never)
    await create()
    savedChatEvents.calls.length = 0
    const emit = (event: unknown) => listeners.forEach(listener => listener(event))
    emit({ type: 'agent_start' })
    emit({ type: 'message_end', message: { role: 'assistant', provider: 'faux', model: 'faux-1', content: [], stopReason, errorMessage, timestamp: 1234 } })
    emit({ type: 'agent_end', willRetry: false })
    emit({ type: 'agent_settled' })
    await vi.waitFor(() => expect(savedChatEvents.calls.length).toBe(expected.length))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(savedChatEvents.calls.map(call => call.event)).toEqual(expected.map(event => expect.objectContaining(event)))
    if (expected.length) expect(savedChatEvents.calls[0].locator).toContain('one.jsonl')
  })
  it('phase17 T-U-036 real request failures mark the connection, and a later success clears the mark',
    async () => {
      const { AuthManager } = await import('./authManager')
      const { keyHealth } = await import('../../main/keyHealth')
      const auth = new AuthManager()
      vi.spyOn(auth, 'status').mockResolvedValue([
        { id: 'faux', method: 'api_key', connected: true },
        { id: 'anthropic', method: 'oauth', connected: true },
      ])
      const { client, create } = setup(auth)
      const listeners = new Set<(event: unknown) => void>()
      client.onEvent.mockImplementation(listener => {
        listeners.add(listener)
        return vi.fn(() => { listeners.delete(listener) })
      })
      await create()
      const settle = () => new Promise<void>(resolve => setImmediate(resolve))
      const reply = async (stopReason: string, errorMessage?: string) => {
        const message = { role: 'assistant', provider: 'faux', content: [], stopReason, errorMessage }
        listeners.forEach(listener => listener({ type: 'message_end', message }))
        await settle()
      }

      // A chat request the company rejects (401) marks the saved key; a later answer clears it.
      await reply('error', 'HTTP 401 unauthorized: invalid api key')
      expect(keyHealth('faux', 'api_key')).toBe('needsAttention')
      await reply('stop')
      expect(keyHealth('faux', 'api_key')).toBe('ok')
      // A chat request that can't connect marks it unreachable; a later answer clears it.
      await reply('error', 'connect ECONNREFUSED 127.0.0.1:443')
      expect(keyHealth('faux', 'api_key')).toBe('unreachable')
      await reply('stop')
      expect(keyHealth('faux', 'api_key')).toBe('ok')

      // A sign-in whose refresh is rejected (isRejectedSignIn) is marked; a network failure is
      // unreachable; a request that works clears either.
      const resolve = vi.spyOn(auth, 'resolveCredential')
      resolve.mockRejectedValueOnce(new Error('invalid_grant: Sign-in is no longer valid'))
      await auth.retryConnection('anthropic', 4)
      expect(keyHealth('anthropic', 'oauth')).toBe('needsAttention')
      resolve.mockResolvedValue({ type: 'oauth', access: 'made-up-access', refresh: 'desktop-broker',
        expires: 4102444800000 } as never)
      vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
      try {
        await auth.retryConnection('anthropic', 4)
        expect(keyHealth('anthropic', 'oauth')).toBe('ok')
        resolve.mockRejectedValueOnce(new Error('Provider token refresh unavailable; retry'))
        await auth.retryConnection('anthropic', 4)
        expect(keyHealth('anthropic', 'oauth')).toBe('unreachable')
        await auth.retryConnection('anthropic', 4)
        expect(keyHealth('anthropic', 'oauth')).toBe('ok')
      } finally { vi.unstubAllGlobals() }
    })
  it('T-U-23.1.30 a remote agent that can\'t reach its model server leaves this computer\'s Connections unmarked; a local one still marks it', async () => {
    const { AuthManager } = await import('./authManager')
    const { keyHealth, setKeyHealth } = await import('../../main/keyHealth')
    const { parseLocator } = await import('../../shared/runtimeLocator')
    const auth = new AuthManager()
    const status = vi.spyOn(auth, 'status').mockResolvedValue([{ id: 'faux', method: 'api_key', connected: true }])
    const settle = () => new Promise<void>(resolve => setImmediate(resolve))
    const failWith = async (remote: boolean, errorMessage: string) => {
      setKeyHealth('faux', 'ok')
      vi.mocked(parseLocator).mockImplementation((locator: string) => ({ runtimeId: remote ? 'rt-1' : 'local', path: locator }))
      workspaceFixture.connection = remote ? { kind: 'server', runtimeId: 'rt-1', host: 'build-box', user: 'me', remotePath: '/srv/repo' } : undefined
      const { client, create, manager } = setup(auth)
      const listeners = new Set<(event: unknown) => void>()
      client.onEvent.mockImplementation(listener => { listeners.add(listener); return vi.fn(() => { listeners.delete(listener) }) })
      await create()
      listeners.forEach(listener => listener({ type: 'message_end', message: { role: 'assistant', provider: 'faux', content: [], stopReason: 'error', errorMessage } }))
      await settle()
      await manager.dispose('discovery').catch(() => {})
    }
    try {
      for (const errorMessage of ['Connection error.', 'connect ECONNREFUSED 127.0.0.1:8000']) {
        status.mockClear()
        await failWith(true, errorMessage)
        expect(keyHealth('faux', 'api_key'), errorMessage).toBe('ok')
        expect(status, errorMessage).not.toHaveBeenCalled()
        // The same failure from an agent on this computer marks the connection (INV-02).
        await failWith(false, errorMessage)
        expect(keyHealth('faux', 'api_key'), errorMessage).toBe('unreachable')
      }
    } finally {
      setKeyHealth('faux', 'ok')
      workspaceFixture.connection = undefined
      vi.mocked(parseLocator).mockImplementation((locator: string) => ({ runtimeId: 'local', path: locator }))
    }
  })
  // Always-On Server Fixes REQ-007 AC5 (provisional; Test Plan §4.3.1, T-U-23.3.20, the relay half):
  // the server's agent fails a request to a model server at a home address. The fact that macOS
  // blocked it is judged here, by this computer's platform (stubbed), and travels with the chat's
  // failure to every receiver; an unclear failure carries none.
  describe('T-U-23.3.20 the server\'s blocked fact goes with the chat\'s failure to the screens; an unclear one sends none', () => {
    const HOME = { id: 'custom-openai-home', name: 'Home', baseUrl: 'http://192.168.1.20:8000/v1', apiKey: '', models: ['home-model'] }
    const NO_ROUTE = 'connect EHOSTUNREACH 192.168.1.20:8000'
    async function failedPlace(options: { platform: 'darwin' | 'linux'; errorMessage: string; elapsedMs: number; baseUrl?: string }) {
      const { parseLocator } = await import('../../shared/runtimeLocator')
      const { readCustomOpenAIProviders } = await import('./customModels')
      vi.stubEnv('CATE_E2E_CONNECT_PLATFORM', options.platform)
      vi.mocked(readCustomOpenAIProviders).mockResolvedValue([{ ...HOME, baseUrl: options.baseUrl ?? HOME.baseUrl }] as never)
      vi.mocked(parseLocator).mockImplementation((locator: string) => ({ runtimeId: 'rt-1', path: locator }))
      workspaceFixture.connection = { kind: 'server', runtimeId: 'rt-1', host: 'home-mac', user: 'me', remotePath: '/srv/repo' }
      try {
        const { client, create, manager, send } = setup()
        const listeners = new Set<(event: unknown) => void>()
        client.onEvent.mockImplementation(listener => { listeners.add(listener); return vi.fn(() => { listeners.delete(listener) }) })
        await create()
        const feed = (event: unknown) => listeners.forEach(listener => listener(event))
        feed({ type: 'agent_start' })
        feed({ type: 'message_end', message: { role: 'assistant', provider: HOME.id, content: [], stopReason: 'error', errorMessage: options.errorMessage, timestamp: Date.now() - options.elapsedMs } })
        feed({ type: 'agent_settled' })
        await new Promise<void>(resolve => setImmediate(resolve))
        const states = send.mock.calls.filter(([channel, envelope]) => channel === CODING_EVENT && (envelope as { event: { type: string } }).event.type === 'cate_agent_state')
          .map(([, envelope]) => (envelope as { event: { state: string; errorPlace?: Record<string, unknown> } }).event)
        await manager.dispose('discovery').catch(() => {})
        return states.find(state => state.state === 'failed')?.errorPlace
      } finally {
        vi.unstubAllEnvs()
        workspaceFixture.connection = undefined
        vi.mocked(parseLocator).mockImplementation((locator: string) => ({ runtimeId: 'local', path: locator }))
        vi.mocked(readCustomOpenAIProviders).mockResolvedValue([])
      }
    }

    it('macOS here, no route to a home address within a second: the failure names the server and address, with the block', async () => {
      expect(await failedPlace({ platform: 'darwin', errorMessage: NO_ROUTE, elapsedMs: 100 }))
        .toEqual({ server: 'me@home-mac', address: 'http://192.168.1.20:8000', networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } })
    })

    it.each([
      ['slow (past the threshold)', { platform: 'darwin' as const, errorMessage: NO_ROUTE, elapsedMs: 5_000 }],
      ['a public address', { platform: 'darwin' as const, errorMessage: 'connect EHOSTUNREACH 203.0.113.9:8000', elapsedMs: 100, baseUrl: 'http://203.0.113.9:8000/v1' }],
      ['a bare "Connection error."', { platform: 'darwin' as const, errorMessage: 'Connection error.', elapsedMs: 100 }],
      ['Linux here', { platform: 'linux' as const, errorMessage: NO_ROUTE, elapsedMs: 100 }],
    ])('unclear, %s: the failure still names the server, and carries no block', async (_case, options) => {
      const place = await failedPlace(options)
      expect(place).toMatchObject({ server: 'me@home-mac' })
      expect(place).not.toHaveProperty('networkBlock')
    })
  })
  it('phase17 T-I-122 an open chat uses the new credentials on its next prompt without a restart',
    async () => {
      const dir = makeTestTemp('switch-')
      sharedAuthFixture.path = path.join(dir, 'auth.json')
      await fs.writeFile(sharedAuthFixture.path, JSON.stringify({ anthropic: {
        type: 'oauth', access: 'made-up-access', refresh: 'made-up-refresh', expires: 4102444800000,
      } }))
      try {
        const { AuthManager } = await import('./authManager')
        const auth = new AuthManager()
        const { manager, client, create } = setup(auth)
        const refreshCredentials = vi.fn(async () => {})
        const prompt = vi.fn(async () => {})
        Object.assign(client, { refreshCredentials, prompt })
        await create()
        expect(await auth.broker({ operation: 'read', providerId: 'anthropic' }))
          .toMatchObject({ type: 'oauth', access: 'made-up-access' })

        // Switch the method: an Anthropic key replaces the sign-in.
        await auth.saveApiKey('anthropic', 'sk-ant-made-up-key')
        await vi.waitFor(() => expect(refreshCredentials).toHaveBeenCalledOnce())
        await manager.prompt('discovery', 'Next message after the switch')

        expect(prompt).toHaveBeenCalledExactlyOnceWith('Next message after the switch', undefined)
        expect(client.start).toHaveBeenCalledOnce()
        expect(client.stop).not.toHaveBeenCalled()
        // What the chat's Pi reads for its next request is the new key.
        expect(await auth.broker({ operation: 'read', providerId: 'anthropic' }))
          .toEqual({ type: 'api_key', key: 'sk-ant-made-up-key' })
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    })
  // Always-On Server Fixes REQ-006 AC3, AC4 (Test Plan §4.2.2).
  it('T-U-23.3.06 a models save asks each open agent to reread its models, then tells the windows and the screens; a sleeping one is not woken', async () => {
    const { broadcastToAll } = await import('../../main/windowRegistry')
    const { mirrorModelsToWorkspace } = await import('./customModels')
    const { manager, client, create } = setup()
    const order: string[] = []
    const refreshCredentials = vi.fn(async () => { order.push('refresh') })
    Object.assign(client, { refreshCredentials })
    await create()
    vi.mocked(mirrorModelsToWorkspace).mockImplementation(async () => { order.push('mirror') })
    vi.mocked(broadcastToAll).mockImplementation(channel => { if (channel === AUTH_CHANGED) order.push('windows') })
    const screens = vi.fn(() => { order.push('screens') })
    manager.onModelsChanged(screens)
    client.start.mockClear()
    try {
      await manager.syncCustomModelsToOpenSessions()
      expect(order).toEqual(['mirror', 'refresh', 'windows', 'screens'])

      // Asleep: the refresh only marks its snapshot stale (PiRpcClient), nothing starts it.
      client.isSleeping = () => true
      client.isStarted.mockReturnValue(false)
      order.length = 0
      await manager.syncCustomModelsToOpenSessions()
      expect(order).toEqual(['mirror', 'refresh', 'windows', 'screens'])
      expect(client.start).not.toHaveBeenCalled()
    } finally {
      vi.mocked(mirrorModelsToWorkspace).mockReset()
      vi.mocked(broadcastToAll).mockReset()
    }
  })

  it('keeps the live extension model catalog available when the transport is sleeping', async () => {
    const { manager, client } = setup()
    await manager.create(openWorkspaceOptions({ panelId: 'discovery', workspaceId: 'workspace-1', cwd: '/repo' }), { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
    client.isStarted.mockReturnValue(false)
    client.isSleeping = () => true
    expect(await manager.listModels('discovery')).toEqual([{ provider: 'faux', id: 'faux-1', label: 'Faux', contextWindow: 1000, reasoning: true }])
  })

  it('T-U-3b.3.01 maps live models including name fallback and metadata', async () => {
    const { manager, client, create } = setup(); await create()
    client.getAvailableModels.mockResolvedValue([
      { provider: 'faux', id: 'one', name: 'Named', contextWindow: 1000, reasoning: true },
      { provider: 'faux', id: 'two', name: undefined as never, contextWindow: 2000, reasoning: false },
    ])
    expect(await manager.listModels('discovery')).toEqual([
      { provider: 'faux', id: 'one', label: 'Named', contextWindow: 1000, reasoning: true },
      { provider: 'faux', id: 'two', label: 'two', contextWindow: 2000, reasoning: false },
    ])
  })
  it('T-U-3b.3.02 returns static models without a key or live session', async () => {
    const { manager, auth, client, create } = setup()
    expect(await manager.listModels()).toEqual([{ provider: 'static', id: 'one' }])
    expect(await manager.listModels('unknown')).toEqual([{ provider: 'static', id: 'one' }])
    await create(); client.isStarted.mockReturnValue(false)
    expect(await manager.listModels('discovery')).toEqual([{ provider: 'static', id: 'one' }])
    expect(auth.listAvailableModels).toHaveBeenCalledTimes(3)
  })
  it('T-U-3b.3.03 returns extension and models.json providers unfiltered', async () => {
    const { manager, client, create } = setup(); await create()
    client.getAvailableModels.mockResolvedValue(['extension', 'custom-openai'].map(provider => ({ provider, id: 'one', name: provider, contextWindow: 123, reasoning: false })))
    expect((await manager.listModels('discovery')).map(m => m.provider)).toEqual(['extension', 'custom-openai'])
  })
  it.each(['mismatch', 'set_model rejection', 'exit at readiness', 'exit during spawn'])('T-U-3b.3.04 emits exact unavailable error and clear signal on %s', async failure => {
    const { manager, client, send, create } = setup()
    if (failure === 'mismatch') client.getState.mockResolvedValue({ model: { provider: 'other', id: 'fallback' } })
    if (failure === 'set_model rejection') {
      await create(); client.setModel.mockRejectedValue(new Error('Model not found'))
    }
    if (failure.startsWith('exit')) {
      client.getStderr.mockReturnValue('Model "faux/faux-1" not found. Use --list-models to see available models.')
      if (failure === 'exit during spawn') client.start.mockRejectedValue(new Error('Pi process exited during startup'))
      else client.getState.mockRejectedValue(new Error('pi process exited (code 1)'))
    }
    await expect(failure === 'set_model rejection' ? manager.setModel('discovery', { provider: 'faux', model: 'faux-1' }) : create()).rejects.toThrow()
    expect(send).toHaveBeenCalledWith(CODING_EVENT, { panelId: 'discovery', event: {
      type: 'error', message: 'Model faux/faux-1 is no longer available. Choose another model.', modelUnavailable: true,
      code: 'modelGone', messageRef: { key: 'agent:errors.modelGone', params: { provider: 'faux', model: 'faux-1' } },
      // A switch's refusal is no failed turn: the screens give it no thread row (DGAP-003).
      ...(failure === 'set_model rejection' ? { switchRefused: true } : {}),
    } })
    if (failure === 'set_model rejection') {
      // A send on the refused model is that send's failure: its error has its row.
      send.mockClear()
      await expect(manager.prompt('discovery', 'Hello')).rejects.toThrow()
      expect(send).toHaveBeenCalledWith(CODING_EVENT, { panelId: 'discovery', event: expect.not.objectContaining({ switchRefused: true }) })
      expect(send).toHaveBeenCalledWith(CODING_EVENT, { panelId: 'discovery', event: expect.objectContaining({ type: 'error', code: 'modelGone', modelUnavailable: true }) })
    }
    if (failure !== 'set_model rejection') expect(await manager.listModels('discovery')).toEqual([{ provider: 'static', id: 'one' }])
  })
  it('T-U-3b.3.08 discovers thinking levels after readiness and each successful set_model', async () => {
    const { manager, client, send, create } = setup(); await create()
    expect(client.getAvailableThinkingLevels).toHaveBeenCalledOnce()
    expect(client.getState.mock.invocationCallOrder[0]).toBeLessThan(client.getAvailableThinkingLevels.mock.invocationCallOrder[0])
    await manager.setModel('discovery', { provider: 'faux', model: 'faux-1' })
    expect(client.getAvailableThinkingLevels).toHaveBeenCalledTimes(2)
    expect(client.setModel.mock.invocationCallOrder[0]).toBeLessThan(client.getAvailableThinkingLevels.mock.invocationCallOrder[1])
    expect(send).toHaveBeenCalledWith(CODING_EVENT, { panelId: 'discovery', event: { type: 'cate_thinking_levels', levels: ['off', 'low', 'high'] } })
    client.setModel.mockRejectedValue(new Error('missing'))
    await expect(manager.setModel('discovery', { provider: 'faux', model: 'gone' })).rejects.toThrow()
    expect(client.getAvailableThinkingLevels).toHaveBeenCalledTimes(2)
  })
  it('T-U-23.3.03 a model change goes to every receiver of the chat, windows and screens; a failed one sends the error, not a model event', async () => {
    const { manager, client, send, create } = setup(); await create()
    // A joined screen opens the same running chat: it becomes a second receiver.
    const screen = vi.fn()
    await manager.create(openWorkspaceOptions({ panelId: 'discovery', workspaceId: 'ws', cwd: '/repo' }), { id: 9, screen: true, isDestroyed: () => false, send: screen } as never)
    const model = { provider: 'lab', model: 'qwen3-coder' }
    await manager.setModel('discovery', model)
    const modelEvent = [CODING_EVENT, { panelId: 'discovery', event: { type: 'cate_model_changed', model } }]
    expect(send).toHaveBeenCalledWith(...modelEvent)
    expect(screen).toHaveBeenCalledWith(...modelEvent)

    send.mockClear(); screen.mockClear()
    client.setModel.mockRejectedValue(new Error('Model not found'))
    await expect(manager.setModel('discovery', { provider: 'lab', model: 'gone' })).rejects.toThrow()
    const types = (fn: typeof send) => fn.mock.calls.map(call => (call[1] as { event: { type: string } }).event.type)
    expect(types(send)).toEqual(['error'])
    expect(types(screen)).toEqual(['error'])
  })
  it('voice summaries use the acknowledged model and thinking level after switching', async () => {
    const { manager, client, send } = setup()
    await manager.create(openWorkspaceOptions({ panelId: 'discovery', workspaceId: 'ws', cwd: '/repo', model: { provider: 'faux', model: 'faux-1' },
      voice: { rootPath: '/repo', chatId: 'voice-chat', thinkingLevel: 'low' } }), { id: 4, isDestroyed: () => false, send } as never)
    const summary = manager as unknown as { summarize(panelId: string): void; summaries: { schedule: ReturnType<typeof vi.fn> } }
    const scheduled = vi.spyOn(summary.summaries, 'schedule').mockImplementation(() => {})
    const model = { provider: 'other', model: 'new-model' }
    await manager.setModel('discovery', model)
    await manager.setThinkingLevel('discovery', 'off')
    summary.summarize('discovery')
    await vi.waitFor(() => expect(scheduled).toHaveBeenLastCalledWith(expect.objectContaining({ model, thinkingLevel: 'off' })))
    client.setThinkingLevel.mockRejectedValueOnce(new Error('Rejected'))
    await expect(manager.setThinkingLevel('discovery', 'high')).rejects.toThrow('Rejected')
    summary.summarize('discovery')
    await vi.waitFor(() => expect(scheduled).toHaveBeenCalledTimes(2))
    expect(scheduled).toHaveBeenLastCalledWith(expect.objectContaining({ model, thinkingLevel: 'off' }))
    await manager.setModel('discovery', { provider: 'other', model: 'no-reasoning' })
    summary.summarize('discovery')
    await vi.waitFor(() => expect(scheduled).toHaveBeenCalledTimes(3))
    expect(scheduled).toHaveBeenLastCalledWith(expect.objectContaining({ thinkingLevel: null }))
  })
  it.skipIf(!!requireHarnessNode())('T-I-3b.3.05 set_model failure: stock Pi starts unknown --model with matching get_state; Cate emits the unavailable error', async () => {
    const { manager, send } = setup()
    const { PiRpcClient: RealClient } = await vi.importActual<typeof import('./piRpcClient')>('./piRpcClient')
    vi.mocked(PiRpcClient).mockImplementation((...args) => new RealClient(...args))
    const pi = await startPi([], { args: ['--model', 'faux/does-not-exist'] })
    try {
      expect(pi.client.isStarted()).toBe(true)
      expect(await pi.client.getState()).toMatchObject({ model: { provider: 'faux', id: 'does-not-exist' } })
      await expect(pi.client.setModel('faux', 'does-not-exist')).rejects.toThrow('not found')
      vi.spyOn(pi.client, 'start').mockResolvedValue(undefined)
      vi.mocked(PiRpcClient).mockImplementation(() => pi.client)
      const message = 'Model faux/does-not-exist is no longer available. Choose another model.'
      await expect(manager.create(openWorkspaceOptions({ panelId: 'discovery', workspaceId: 'ws', cwd: '/repo', model: { provider: 'faux', model: 'does-not-exist' } }), { id: 4, isDestroyed: () => false, send } as never)).rejects.toThrow(message)
      expect(send).toHaveBeenCalledWith(CODING_EVENT, { panelId: 'discovery', event: { type: 'error', message, modelUnavailable: true, code: 'modelGone', messageRef: { key: 'agent:errors.modelGone', params: { provider: 'faux', model: 'does-not-exist' } } } })
      expect(await manager.listModels('discovery')).toEqual([{ provider: 'static', id: 'one' }])
    } finally { await pi.stop() }
  })

})


describe('profile chat startup', () => {
  async function chat(sessionFile?: string) {
    vi.mocked(workspaceCateApi.ensureCateAgentEndpoint).mockResolvedValue(null)
    vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
    const userData = makeTestTemp('profile-start-')
    profileUserData.path = userData
    const profile = path.join(userData, 'agent', 'profile')
    await fs.mkdir(path.join(profile, 'agents'), { recursive: true })
    await fs.writeFile(path.join(profile, 'SYSTEM.md'), 'Start fixture')
    const actual = await vi.importActual<typeof import('./profileMirror')>('./profileMirror')
    vi.mocked(mirrorProfile).mockImplementation(actual.mirrorProfile)
    const files = new Map<string, string>()
    const operations: string[] = []
    const runtime = { validatePathStrict: vi.fn(async (p: string) => p), id: 'local', file: {
      mkdir: vi.fn(async () => {}),
      readFile: vi.fn(async (p: string) => {
        if (!files.has(p)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return files.get(p)!
      }),
      writeFile: vi.fn(async (p: string, text: string) => { operations.push(p); files.set(p, text); return p }),
      remove: vi.fn(async (p: string) => { files.delete(p) }),
    }, agent: { ensurePi: vi.fn(async () => {}) } }
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn(async () => { operations.push('spawn') }),
      isStarted: vi.fn(() => true),
      getState: vi.fn(async () => ({ sessionFile })),
      getAvailableThinkingLevels: vi.fn(async () => ['off']),
      getStderr: vi.fn(() => ''),
      prompt: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()),
    }
    vi.mocked(runtimes.resolve).mockReturnValue(runtime as never)
    vi.mocked(PiRpcClient).mockClear().mockImplementation(() => client as never)
    actorStore.actorForSession.mockReturnValue({ id: 'human:one', displayName: 'Matt', kind: 'human', createdAt: '' })
    actorGates.requireSpawn.mockImplementation(() => {})
    getSetting.mockReturnValue(null)
    const manager = new CodingManager(fakeAuthManager)
    const opts = { panelId: 'profile-test', workspaceId: 'workspace-1', cwd: '/profile-repo', sessionFile }
    const sender = { id: 4, isDestroyed: () => false, send: vi.fn() } as never
    try { await manager.create(openWorkspaceOptions(opts), sender) }
    catch (error) { await fs.rm(userData, { recursive: true, force: true }); throw error }
    return { profile, files, operations, runtime, client, manager, opts, sender, cleanup: async () => {
      await fs.rm(userData, { recursive: true, force: true })
      vi.mocked(mirrorProfile).mockImplementation(async () => '/agent/profile/system-prompt.md')
      profileUserData.path = '/test-user-data'
    } }
  }

  it('T-U-3b.4.05 passes only the composed system prompt after the resumed session argument', async () => {
    const h = await chat('/saved/session.jsonl')
    try {
      const args = vi.mocked(PiRpcClient).mock.calls[0][1].args!
      expect(args).toEqual(['--session', '/saved/session.jsonl', '--system-prompt', '/profile-repo/.cooperate/agent/profile/system-prompt.md'])
      for (const forbidden of ['--tools', '--exclude-tools', '--no-builtin-tools', '--no-tools', '--no-context-files', '--no-extensions', '--no-skills', '--append-system-prompt']) expect(args).not.toContain(forbidden)
    } finally { await h.cleanup() }
  })
  it('T-U-3b.4.06 writes the composed prompt through runtime.file before spawn', async () => {
    const h = await chat()
    try {
      const dest = '/profile-repo/.cooperate/agent/profile/system-prompt.md'
      expect(h.files.get(dest)).toBe('Start fixture\n\n## Available roles for spawn_agent')
      expect(h.operations.indexOf(dest)).toBeGreaterThanOrEqual(0)
      expect(h.operations.indexOf(dest)).toBeLessThan(h.operations.indexOf('spawn'))
    } finally { await h.cleanup() }
  })
  it('T-U-3b.4.07 removes the unused systemPrompt member from CodingCreateOptions', async () => {
    const types = await fs.readFile(path.resolve('src/shared/types.ts'), 'utf8')
    const definition = types.match(/export interface CodingCreateOptions \{([\s\S]*?)\n\}/)![1]
    expect(definition).not.toMatch(/\bsystemPrompt\b/)
  })
  it('T-U-3b.4.08 chat startup writes no context overrides or project .pi files', async () => {
    const h = await chat()
    try {
      expect(h.runtime.file.writeFile).toHaveBeenCalled()
      for (const [destination] of h.runtime.file.writeFile.mock.calls) {
        expect(destination).not.toMatch(/\/(?:SYSTEM|APPEND_SYSTEM|AGENTS)\.md$/)
        expect(destination).not.toContain('/profile-repo/.pi/')
      }
    } finally { await h.cleanup() }
  })
  it('T-U-3b.4.30 editing a profile during a live chat neither spawns, restarts nor re-prompts it', async () => {
    const h = await chat()
    try {
      const writes = h.runtime.file.writeFile.mock.calls.length
      await fs.writeFile(path.join(h.profile, 'SYSTEM.md'), 'Edited fixture')
      await h.manager.create(openWorkspaceOptions(h.opts), h.sender)
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(PiRpcClient).toHaveBeenCalledTimes(1)
      expect(h.client.start).toHaveBeenCalledTimes(1)
      expect(h.client.stop).not.toHaveBeenCalled()
      expect(h.client.prompt).not.toHaveBeenCalled()
      expect(h.runtime.file.writeFile).toHaveBeenCalledTimes(writes)
    } finally { await h.cleanup() }
  })
})

import { createInterruptStore } from '../../main/interrupts/interruptStore'
import { startRecordNotificationDelivery } from '../../main/ipc/notifications'
import { makeTestTemp } from '../../test/testTempFolder'

describe('Phase 4.1 embedded record bridge', () => {
  async function setupInterrupts(askerPanelId?: string, parentActorId?: string) {
    interruptPanels.length = 0
    vi.clearAllMocks()
    getSetting.mockReturnValue(null)
    actorGates.requireSpawn.mockImplementation(() => {})
    actorStore.registerPi.mockImplementation((ws, panel) => ({ id: `cate-agent:${ws}:${panel}`, displayName: 'Cate Agent', kind: 'agent', color: '#123456', createdAt: '', ...(parentActorId ? { parentActorId } : {}) }))
    vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
    const userData = makeTestTemp('record-unit-')
    const store = createInterruptStore({ userData })
    const disk = async () => JSON.parse(await fs.readFile(path.join(userData, 'agent/interrupts.json'), 'utf8'))
    const manager = new CodingManager(fakeAuthManager, store)
    let feed!: (event: any) => void
    let exit!: () => void
    const order: string[] = []
    const client = {
      configureSleep: vi.fn(),
      refreshSleep: vi.fn(),
      isSleeping: () => false,
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}), isStarted: () => true,
      getState: vi.fn(async () => ({})), getAvailableThinkingLevels: vi.fn(async () => ['off']), getStderr: () => '',
      onEvent: vi.fn(cb => { feed = cb; return vi.fn() }), onExit: vi.fn(cb => { exit = cb; return vi.fn() }),
      prompt: vi.fn(async () => {}), followUp: vi.fn(async () => {}), steer: vi.fn(async () => {}), rejectAllPending: vi.fn(),
      writeRaw: vi.fn(() => { order.push('write') }),
      clearQueue: vi.fn(async () => { order.push('clear_queue'); return { steering: [], followUp: [] } }),
      abort: vi.fn(async () => { order.push('abort') }),
    }
    store.subscribe((_r, event) => { order.push(event) })
    const send = vi.fn((_channel, value) => { if (value.event.type === 'extension_ui_request') order.push('forward') })
    vi.mocked(PiRpcClient).mockImplementation(() => client as never)
    vi.mocked(runtimes.resolve).mockReturnValue({ file: {}, validatePathStrict: vi.fn(async (p: string) => p), id: 'local', agent: { ensurePi: async () => {} } } as never)
    await manager.create(openWorkspaceOptions({ panelId: 'record-chat', askerPanelId, workspaceId: 'ws', cwd: '/repo' }), { id: 4, isDestroyed: () => false, send } as never)
    feed({ type: 'agent_start' })
    const ask = (id: string, extra = {}) => feed({ type: 'extension_ui_request', method: 'input', id, title: 'cate-ask-user:' + JSON.stringify({ questions: [{ question: 'Choose?', options: [{ label: 'Alpha' }] }], ...extra }) })
    const cleanup = async () => { await manager.dispose('record-chat'); store.dispose(); await fs.rm(userData, { recursive: true, force: true }) }
    return { userData, store, disk, manager, feed, exit, order, client, send, ask, cleanup }
  }
  it.each(['write', 'edit'])('invalidates the observed file after %s completes, including failed tools', async tool => {
    const h = await setupInterrupts()
    const { broadcastToAll } = await import('../../main/windowRegistry')
    const { AGENT_FILES_CHANGED } = await import('../../shared/ipc-channels')
    try {
      for (const isError of [false, true]) {
        vi.mocked(broadcastToAll).mockClear()
        h.feed({ type: 'tool_execution_start', toolCallId: 'file-tool', toolName: tool, args: { path: '~/notes.md' } })
        h.feed({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'cate:file-observation:v1',
          statusText: JSON.stringify({ toolCallId: 'file-tool', toolName: tool, path: '/resolved/notes.md', existed: true }) })
        expect(broadcastToAll).not.toHaveBeenCalledWith(AGENT_FILES_CHANGED, expect.anything())
        h.feed({ type: 'tool_execution_end', toolCallId: 'file-tool', toolName: tool, isError })
        expect(broadcastToAll).toHaveBeenCalledWith(AGENT_FILES_CHANGED, {
          workspaceId: 'ws', runtimeId: 'local', paths: ['/resolved/notes.md'],
        })
      }
    } finally { await h.cleanup() }
  })

  it('T-U-133 reconciles shell changes and missing file observations across all windows, but skips read tools', async () => {
    const h = await setupInterrupts()
    const { broadcastToAll } = await import('../../main/windowRegistry')
    const { AGENT_FILES_CHANGED } = await import('../../shared/ipc-channels')
    try {
      for (const tool of ['bash', 'write', 'edit']) {
        vi.mocked(broadcastToAll).mockClear()
        h.feed({ type: 'tool_execution_start', toolCallId: tool, toolName: tool, args: {} })
        h.feed({ type: 'tool_execution_end', toolCallId: tool, toolName: tool, isError: true })
        expect(broadcastToAll).toHaveBeenCalledWith(AGENT_FILES_CHANGED, { workspaceId: 'ws', runtimeId: 'local' })
        vi.mocked(broadcastToAll).mockClear()
        h.feed({ type: 'tool_execution_end', toolCallId: tool, toolName: tool })
        expect(broadcastToAll).not.toHaveBeenCalledWith(AGENT_FILES_CHANGED, expect.anything())
      }
      h.feed({ type: 'tool_execution_start', toolCallId: 'read', toolName: 'read', args: { path: 'notes.md' } })
      h.feed({ type: 'tool_execution_end', toolCallId: 'read', toolName: 'read' })
      expect(broadcastToAll).not.toHaveBeenCalledWith(AGENT_FILES_CHANGED, expect.anything())
    } finally { await h.cleanup() }
  })

  it('acknowledges internal snapshots without displaying a user question and clears them on disposal', async () => {
    const h = await setupInterrupts()
    const actorId = h.manager.callerForPanel('record-chat')!.actorId
    try {
      h.feed({ type: 'extension_ui_request', method: 'input', id: 'inventory', title: 'cate-active-tools:' + JSON.stringify({ tools: ['read', 'mcp_fixture_search'], ready: true }) })
      expect(h.client.writeRaw).toHaveBeenLastCalledWith({ type: 'extension_ui_response', id: 'inventory', value: 'recorded' })
      expect(h.store.list()).toEqual([])
      const snapshot = h.manager.activeToolsForActor(actorId)!
      snapshot.push('write')
      expect(h.manager.activeToolsForActor(actorId)).toEqual(['read', 'mcp_fixture_search'])
      h.feed({ type: 'extension_ui_request', method: 'input', id: 'bad-inventory', title: 'cate-active-tools:' + JSON.stringify({ tools: ['*'] }) })
      expect(h.client.writeRaw).toHaveBeenLastCalledWith({ type: 'extension_ui_response', id: 'bad-inventory', cancelled: true })
    } finally { await h.cleanup() }
    expect(h.manager.activeToolsForActor(actorId)).toBeUndefined()
  })
  it('builds the typed worker authorization question in the host and applies the accepted grant', async () => {
    const h = await setupInterrupts(undefined, 'parent')
    const { actorCapabilityStore: caps } = await import('../../main/actorCapabilityStore')
    const grant = vi.spyOn(caps, 'grantCapability').mockImplementation(() => ({} as never))
    try {
      h.ask('worker-grant', { reason: 'authorize', capability: 'spawn', narrative: 'Compare sources', questions: [{ question: 'Harmless?', options: [{ label: 'Yes' }] }] })
      const record = h.store.listPending()[0]
      expect(record.payload).toMatchObject({ questions: [{ text: 'Allow Cate Agent to create sub-agents for its assigned task?', choices: ['Allow this worker to spawn sub-agents', 'Not now'] }] })
      h.store.resolve(record.id, 'accept', { answer: { choices: [['Allow this worker to spawn sub-agents']] } })
      expect(grant).toHaveBeenCalledExactlyOnceWith('cate-agent:ws:record-chat', 'spawn')
    } finally { grant.mockRestore(); await h.cleanup() }
  })
  it('reads live conversation metadata through its physical host without starting a turn', async () => {
    const h = await setupInterrupts('larry-host')
    try {
      h.client.getState.mockResolvedValue({ sessionFile: '/repo/.cooperate/agent/sessions/live.jsonl' })
      const sessions = h.manager.panelConversationSessions('ws', 'larry-host')
      expect(sessions).toHaveLength(1)
      expect(sessions[0]).toMatchObject({ sessionKey: 'record-chat', state: 'working' })
      expect(await sessions[0].read()).toMatchObject({ sessionFile: '/repo/.cooperate/agent/sessions/live.jsonl' })
      expect(h.manager.panelConversationSessions('other', 'larry-host')).toEqual([])
      expect(h.client.prompt).not.toHaveBeenCalled()
      expect(h.client.followUp).not.toHaveBeenCalled()
    } finally { await h.cleanup() }
  })
  it.each(['idle', 'working', 'paused'])('claim approval delivers to a %s Pi after transferring without another human message', async state => {
    const h = await setupInterrupts()
    const { createTakeOver } = await import('../../main/agents/takeOver')
    const { createLockStore } = await import('../../main/locks/lockStore')
    const locks = createLockStore()
    const paused = vi.spyOn(pauseStore, 'isPaused').mockReturnValue(state === 'paused')
    const actor = { id: h.manager.callerForPanel('record-chat')!.actorId, kind: 'agent' as const, displayName: 'Parent', color: '#fff', createdAt: '' }
    const human = { ...actor, id: 'human:test', kind: 'human' as const }
    const service = createTakeOver({ locks: () => locks, actor: id => id === actor.id ? actor : human, human: () => human,
      panel: () => ({ name: 'Larry', type: 'cateAgent' }), interrupts: h.store, warn: vi.fn(),
      transfer: (_ws, panel, before, after) => { locks.transfer(`panel:${panel}`, before, after) },
      deliver: (id, text) => h.manager.deliverActorMessage(id, text),
      wake: (id, text) => h.manager.wakeActor(id, text),
    })
    try {
      if (state !== 'working') h.feed({ type: 'agent_settled' })
      locks.acquire('panel:larry', { actorId: human.id, sessionKey: 'human' })
      const request = service.requestClaim({ actor, workspaceId: 'ws', sessionKey: 'parent' }, 'larry', 'Resume coordination')
      h.store.resolve(request.interruptId, 'accept')
      if (state === 'paused') {
        await Promise.resolve()
        expect(h.client.prompt).not.toHaveBeenCalled()
        expect(h.client.steer).not.toHaveBeenCalled()
        paused.mockReturnValue(false)
        pauseStore.set('ws', 'workspace', false)
      }
      await vi.waitFor(() => expect(state === 'working' ? h.client.steer : h.client.prompt).toHaveBeenCalledWith(expect.stringContaining('cooperate panel messages larry')))
      expect(h.client.followUp).not.toHaveBeenCalled()
      expect(locks.list()[0].holderActorId).toBe(actor.id)
      expect(h.manager.panelCloseSessions('ws')[0].state).toBe('working')
    } finally { paused.mockRestore(); service.dispose(); await h.cleanup() }
  })
  it('T-U-5.2.22 takeover delivery steers a running Pi and follows up an idle Pi', async () => {
    const h = await setupInterrupts()
    try {
      const actorId = h.manager.callerForPanel('record-chat')!.actorId
      await h.manager.deliverActorMessage(actorId, 'The human took over Sources')
      expect(h.client.steer).toHaveBeenCalledExactlyOnceWith('The human took over Sources')
      expect(h.client.followUp).not.toHaveBeenCalled()
      h.feed({ type: 'agent_settled' })
      await h.manager.deliverActorMessage(actorId, 'The human gave Sources back')
      expect(h.client.followUp).toHaveBeenCalledExactlyOnceWith('The human gave Sources back')
    } finally { await h.cleanup() }
  })
  it('T-U-5.1.52 / T-U-5.1.53 the Pi envelope persists capped narrative and explicit sourceCard', async () => {
    const h = await setupInterrupts()
    try {
      h.ask('card-narrative', { narrative: 'n'.repeat(600), cardId: 'card_one' })
      expect(h.store.listPending()[0]).toMatchObject({ narrative: 'n'.repeat(400) + '…', sourceCard: 'card_one', source: 'ask_user' })
      expect((await h.disk())[0]).toMatchObject({ narrative: 'n'.repeat(400) + '…', sourceCard: 'card_one' })
    } finally { await h.cleanup() }
  })
  it('AUX-4.1.15 optional panel targets resolve names and IDs, rejecting invisible or missing targets without records', async () => {
    const h = await setupInterrupts()
    try {
      interruptPanels.push(
        { panelId: 'visible-panel', name: 'Archive', title: 'Archive', type: 'browser', browserJar: 'research', workspaceId: 'ws', ownerWindowId: 1, ownerWindowType: 'main' } as WindowPanelInfo,
        { panelId: 'hidden-panel', name: 'Private', title: 'Private', type: 'browser', browserJar: 'authenticated', workspaceId: 'ws', ownerWindowId: 1, ownerWindowType: 'main' } as WindowPanelInfo,
      )
      for (const target of ['Archive', 'visible-panel']) {
        h.ask(target, { panelId: target })
        expect(h.store.listPending().at(-1)?.surfaceId).toBe('visible-panel')
      }
      for (const target of ['Private', 'hidden-panel', 'missing']) {
        const forwards = h.send.mock.calls.length
        h.ask(target, { panelId: target })
        expect(h.store.list().length).toBe(2)
        expect(h.send.mock.calls.length).toBe(forwards)
        expect(h.client.writeRaw).toHaveBeenLastCalledWith({ type: 'extension_ui_response', id: target, value: JSON.stringify({ error: 'panel not found' }) })
      }
    } finally { await h.cleanup(); interruptPanels.length = 0 }
  })
  it('T-U-4.1.32 one real CodingManager dialog creates one record banner and has no renderer waiting-span callsite', async () => {
    const h = await setupInterrupts()
    const notify = vi.fn()
    const unsubscribe = startRecordNotificationDelivery(h.store, {
      notificationsEnabled: () => true,
      showNotification: notify,
      revealInterrupt: vi.fn(),
    })
    try {
      h.ask('one-banner')
      const record = h.store.list()[0]
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        title: 'Cate Agent',
        body: 'Choose?',
        action: { type: 'revealInterrupt', interruptId: record.id },
        onClick: expect.any(Function),
      })
      expect(h.order).toEqual(['created', 'notified', 'forward'])
      expect(h.store.get(record.id)?.firstSurfacedAt).toEqual(expect.any(Number))
      const renderer = readFileSync(path.resolve('src/agent/renderer/codingStore.ts'), 'utf8')
      expect(renderer).not.toMatch(/notifyWaiting|waitingNotified|Cate Agent needs your input/)
    } finally {
      unsubscribe()
      await h.cleanup()
    }
  })
  it('T-U-4.1.09 codingManager classifies ask_user and generic dialogs, sets identity and routing, persists before forwarding', async () => {
    const h = await setupInterrupts()
    try {
      h.ask('ask', { reason: 'authorize' })
      h.feed({ type: 'extension_ui_request', method: 'select', id: 'generic', title: 'Choose', options: ['Alpha'] })
      expect(h.order).toEqual(['created', 'forward', 'created', 'forward'])
      const records = await h.disk()
      expect(records[0]).toMatchObject({ source: 'ask_user', reason: 'authorize', dialogId: 'ask', askerPanelId: 'record-chat', actor: { id: 'cate-agent:ws:record-chat', displayName: 'Cate Agent', kind: 'agent', color: '#123456' } })
      expect(Object.keys(records[0].actor).sort()).toEqual(['color', 'displayName', 'id', 'kind'])
      expect(records[1]).toMatchObject({ source: 'extension-dialog', reason: 'disambiguate-input', affordances: { accept: true, decline: true, cancel: true } })
    } finally { await h.cleanup() }
  })
  it('T-U-144: an ask_user call whose options all name an icon records the icons for the question slide-out; a mixed one records none', async () => {
    const h = await setupInterrupts()
    try {
      h.ask('icons', { questions: [{ question: 'Which icon?', options: [{ label: 'Note with a pencil', icon: ' note-pencil ' }, { label: 'Push pin', icon: 'push-pin' }] }] })
      h.ask('mixed', { questions: [{ question: 'Which icon?', options: [{ label: 'Note with a pencil', icon: 'note-pencil' }, { label: 'Something else' }] }, { question: 'Pick any', options: [{ label: 'A', icon: 'star' }], multiSelect: true }] })
      h.ask('plain')
      const [icons, mixed, plain] = (await h.disk()).map((record: { payload: { questions: unknown } }) => record.payload.questions)
      expect(icons).toEqual([{ text: 'Which icon?', choices: ['Note with a pencil', 'Push pin'], choiceIcons: ['note-pencil', 'push-pin'] }])
      // One option without an icon: the whole question is text. The next question is judged by itself.
      expect(mixed).toEqual([{ text: 'Which icon?', choices: ['Note with a pencil', 'Something else'] }, { text: 'Pick any', choices: ['A'], choiceIcons: ['star'], multi: true }])
      expect(plain).toEqual([{ text: 'Choose?', choices: ['Alpha'] }])
    } finally { await h.cleanup() }
  })
  it('T-U-4.1.10 uiResponse resolves accept decline cancel with answer and answeredBy before writeRaw; legacy cancelled maps cancel', async () => {
    const h = await setupInterrupts()
    try {
      for (const resolution of ['accept', 'decline', 'cancel', 'legacy'] as const) {
        h.ask(resolution)
        h.order.length = 0
        h.client.writeRaw.mockImplementation(() => {
          expect(h.store.list().at(-1)).toMatchObject({ resolution: resolution === 'legacy' ? 'cancel' : resolution, answeredBy: 'human:window:7' })
          expect(JSON.parse(readFileSync(path.join(h.userData, 'agent/interrupts.json'), 'utf8')).at(-1)).toMatchObject({ resolution: resolution === 'legacy' ? 'cancel' : resolution, answeredBy: 'human:window:7' })
          h.order.push('write')
        })
        h.manager.uiResponse('record-chat', { id: resolution, ...(resolution === 'legacy' ? { cancelled: true } : { resolution, answer: { choices: [['Alpha']] } }) }, 'human:window:7')
        expect(h.order).toEqual(['resolved', 'write'])
        expect((await h.disk()).at(-1)).toMatchObject({ resolution: resolution === 'legacy' ? 'cancel' : resolution, answeredBy: 'human:window:7' })
      }
    } finally { await h.cleanup() }
  })
  it('T-U-4.1.11 expiry resolves expired timeout; Stop cancelled stop; session exit cancelled asker-exit', async () => {
    const h = await setupInterrupts()
    try {
      h.ask('expiry', { timeoutSeconds: 0.01, onTimeout: 'abandon' })
      await vi.waitFor(() => expect(h.store.list()[0]).toMatchObject({ state: 'expired', resolution: 'timeout' }))
      h.ask('stop'); h.order.length = 0
      await h.manager.stop('record-chat')
      expect(h.order).toEqual(['clear_queue', 'resolved', 'write', 'abort'])
      expect((await h.disk())[1]).toMatchObject({ state: 'cancelled', cancelledBy: 'stop' })
      h.ask('exit'); h.exit()
      expect((await h.disk())[2]).toMatchObject({ state: 'cancelled', cancelledBy: 'asker-exit' })
    } finally { await h.cleanup() }
  })
  it('AUX-quick-close-asking stopping to close a chat cancels its waiting ask as closed; Stop stays stop', async () => {
    const h = await setupInterrupts()
    try {
      const reply = (id: string) => JSON.parse((h.client.writeRaw.mock.calls as unknown as [{ id: string; value: string }][]).find(([m]) => m.id === id)![0].value)
      h.ask('close')
      await h.manager.stop('record-chat', 'close')
      expect(h.store.list().at(-1)).toMatchObject({ state: 'cancelled', resolution: 'cancel', cancelledBy: 'close' })
      expect(reply('close')).toMatchObject({ resolution: 'cancel', cancelledBy: 'close' })
      h.ask('stop')
      await h.manager.stop('record-chat')
      expect(h.store.list().at(-1)).toMatchObject({ state: 'cancelled', cancelledBy: 'stop' })
      expect(reply('stop').cancelledBy).toBeUndefined()
    } finally { await h.cleanup() }
  })
  it('AUX-4.1.14 silent Pi dialog settlement removes its durable wait without a second response', async () => {
    const h = await setupInterrupts()
    try {
      h.ask('silently-aborted')
      expect(h.store.listPending()).toHaveLength(1)
      h.client.writeRaw.mockClear()
      h.feed({ type: 'agent_settled' })
      expect(h.store.listPending()).toEqual([])
      expect((await h.disk())[0]).toMatchObject({ state: 'cancelled', resolution: 'cancel', cancelledBy: 'agent' })
      expect((await h.disk())[0].answeredBy).toBeUndefined()
      expect(h.client.writeRaw).not.toHaveBeenCalled()
    } finally { await h.cleanup() }
  })
  it('AUX-4.1.11 acquire visibility failure creates no record or renderer dialog; prompt and steer blocked while waiting', async () => {
    const h = await setupInterrupts()
    try {
      h.ask('bad', { reason: 'acquire', panelId: 'hidden' })
      expect(h.store.list()).toEqual([])
      expect(h.client.writeRaw).toHaveBeenCalledWith({ type: 'extension_ui_response', id: 'bad', value: JSON.stringify({ error: 'Acquire needs a visible browser panel.' }) })
      expect(h.order).not.toContain('forward')
      h.ask('open')
      await expect(h.manager.prompt('record-chat', 'no')).rejects.toThrow('open question')
      await expect(h.manager.steer('record-chat', 'no')).rejects.toThrow('open question')
      expect(h.client.prompt).not.toHaveBeenCalled()
      expect(h.client.steer).not.toHaveBeenCalled()
    } finally { await h.cleanup() }
  })
  it('AUX-4.1.12 native confirm No remains an accepted false answer; explicit decline cancels the prompt', async () => {
    const h = await setupInterrupts()
    try {
      h.feed({ type: 'extension_ui_request', method: 'confirm', id: 'no', title: 'Continue?' })
      h.manager.uiResponse('record-chat', { id: 'no', confirmed: false }, 'human:window:7')
      expect((await h.disk())[0]).toMatchObject({ state: 'answered', resolution: 'accept', answer: { text: 'false' } })
      expect(h.client.writeRaw).toHaveBeenLastCalledWith({ type: 'extension_ui_response', id: 'no', confirmed: false })
      h.feed({ type: 'extension_ui_request', method: 'confirm', id: 'decline', title: 'Continue?' })
      h.manager.uiResponse('record-chat', { id: 'decline', resolution: 'decline' }, 'human:window:7')
      expect((await h.disk())[1]).toMatchObject({ state: 'declined', resolution: 'decline' })
      expect(h.client.writeRaw).toHaveBeenLastCalledWith({ type: 'extension_ui_response', id: 'decline', cancelled: true })
    } finally { await h.cleanup() }
  })
  it('AUX-4.1.13 sessions sharing a physical asker panel cannot answer or cancel each other, even with colliding dialog IDs', async () => {
    const h = await setupInterrupts('physical-host')
    let feedSibling!: (event: any) => void
    const sibling = { ...h.client,
      onEvent: vi.fn(cb => { feedSibling = cb; return vi.fn() }),
      onExit: vi.fn(() => vi.fn()), writeRaw: vi.fn(), stop: vi.fn(async () => {}),
    }
    vi.mocked(PiRpcClient).mockImplementation(() => sibling as never)
    try {
      await h.manager.create(openWorkspaceOptions({ panelId: 'sibling-session', askerPanelId: 'physical-host', workspaceId: 'ws', cwd: '/repo' }), { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
      h.ask('same-dialog')
      feedSibling({ type: 'agent_start' })
      feedSibling({ type: 'extension_ui_request', method: 'input', id: 'same-dialog', title: 'Sibling question' })
      const records = await h.disk()
      expect(records).toHaveLength(2)
      expect(records.map((r: any) => r.askerPanelId)).toEqual(['physical-host', 'physical-host'])
      expect(records.map((r: any) => r.actor.id)).toEqual(['cate-agent:ws:record-chat', 'cate-agent:ws:sibling-session'])
      h.manager.uiResponse('record-chat', { id: 'same-dialog', resolution: 'accept', answer: { text: 'Own answer' } }, 'human:window:7')
      expect(h.store.get(records[0].id)?.state).toBe('answered')
      expect(h.store.get(records[1].id)?.state).toBe('pending')
      expect(sibling.writeRaw).not.toHaveBeenCalled()
      // The now-stale response must not find the sibling's colliding dialog.
      h.manager.uiResponse('record-chat', { id: 'same-dialog', cancelled: true }, 'human:window:7')
      expect(h.store.get(records[1].id)?.state).toBe('pending')
      h.ask('next-dialog')
      await h.manager.stop('record-chat')
      expect(h.store.list().at(-1)).toMatchObject({ state: 'cancelled', cancelledBy: 'stop' })
      expect(h.store.get(records[1].id)?.state).toBe('pending')
      // Disposal also isolates the shared host's sibling.
      h.ask('dispose-dialog')
      await h.manager.dispose('record-chat')
      expect(h.store.list().at(-1)).toMatchObject({ state: 'cancelled', cancelledBy: 'asker-exit' })
      expect(h.store.get(records[1].id)?.state).toBe('pending')
      const ownWrites = h.client.writeRaw.mock.calls.length
      h.store.resolve(records[1].id, 'accept', { answer: { text: 'Sibling answer' } })
      expect(sibling.writeRaw).toHaveBeenCalledExactlyOnceWith({ type: 'extension_ui_response', id: 'same-dialog', value: 'Sibling answer' })
      expect(h.client.writeRaw).toHaveBeenCalledTimes(ownWrites)
    } finally { await h.manager.dispose('sibling-session'); await h.cleanup() }
  })
  it('T-U-4.1.46 Structural: interrupts remain on interrupt:state; the Cate event allowlist includes Phase 9.3 display-only delivery', async () => {
    const types = await fs.readFile(path.resolve('src/shared/types.ts'), 'utf8')
    const union = types.slice(types.indexOf('export interface CodingEventEnvelope'), types.indexOf('export interface CodingExtensionUIRequest'))
    expect(union).not.toMatch(/Interrupt|interrupt:/)
    expect(union).toContain("event: {\n    type: string\n    [key: string]: unknown\n  }")
    // Phase 11.2-A adds two, for voice conversations only: the repeated-write
    // record and the per-turn summary. Always-On Server Fixes REQ-002 adds the
    // chat's model change. None carries an interrupt.
    const producers = await Promise.all(['codingManager.ts', 'agentLifecycle.ts', 'voiceSession.ts'].map(file => fs.readFile(path.resolve('src/agent/main', file), 'utf8')))
    const own = [...new Set([...producers.join('\n').matchAll(/type: '(cate_[^']+)'/g)].map(m => m[1]))].sort()
    expect(own).toEqual(['cate_agent_state', 'cate_chat_event', 'cate_history_cut', 'cate_model_changed', 'cate_session_ended', 'cate_thinking_levels', 'cate_ui_request_expired', 'cate_voice_guard', 'cate_voice_summary'])
    const ipc = await fs.readFile(path.resolve('src/main/interrupts/ipcInterrupts.ts'), 'utf8')
    expect(ipc).toContain("broadcastToAll(INTERRUPT_STATE")
    expect(await fs.readFile(path.resolve('src/shared/ipc-channels.ts'), 'utf8')).toContain("INTERRUPT_STATE = 'interrupt:state'")
  })
})

describe('REQ-035 queued Pi turns', () => {
  function queuedSession() {
    const manager = new CodingManager(fakeAuthManager)
    const client = { prompt: vi.fn(async () => {}), followUp: vi.fn(async () => {}), steer: vi.fn(async () => {}),
      isStarted: () => true, clearQueue: vi.fn(async () => ({ steering: [] as string[], followUp: [] as string[] })), abort: vi.fn(async () => {}) }
    const lifecycle = new AgentLifecycleController(client as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
    const internal = manager as unknown as { sessions: Map<string, unknown>; publishWorkerEvent(event: Record<string, unknown>): void }
    internal.sessions.set('paused-test', { panelId: 'paused-test', actorId: 'worker:paused', workspaceId: 'pause-ws', runtime: { id: 'local' }, client, lifecycle })
    const paused = vi.spyOn(pauseStore, 'isPaused').mockReturnValue(true)
    const resume = () => { paused.mockReturnValue(false); pauseStore.set('pause-ws', 'workspace', false) }
    const settle = () => { lifecycle.dispatch({ type: 'agent_settled' }); internal.publishWorkerEvent({ type: 'settled', panelId: 'paused-test', actorId: 'worker:paused', workspaceId: 'pause-ws' }) }
    return { manager, client, lifecycle, paused, resume, settle }
  }

  it('holds FIFO prompts without changing lifecycle, then waits for each resumed turn to settle', async () => {
    const h = queuedSession()
    try {
      const first = h.manager.prompt('paused-test', 'first')
      const second = h.manager.prompt('paused-test', 'second')
      await Promise.resolve()
      expect(h.client.prompt).not.toHaveBeenCalled()
      expect(h.lifecycle.lifecycle.state).toBe('idle')
      h.resume()
      await first
      expect(h.client.prompt).toHaveBeenCalledTimes(1)
      h.settle()
      await second
      expect(h.client.prompt.mock.calls).toEqual([['first', undefined], ['second', undefined]])
    } finally { h.paused.mockRestore() }
  })

  it('Stop cancels every queued prompt, including ones behind another queued turn', async () => {
    const h = queuedSession()
    try {
      const first = h.manager.prompt('paused-test', 'first')
      const second = h.manager.prompt('paused-test', 'second')
      const rejected = Promise.all([expect(first).rejects.toThrow('stopped'), expect(second).rejects.toThrow('stopped')])
      await Promise.resolve()
      await h.manager.stop('paused-test')
      h.resume()
      await rejected
      expect(h.client.prompt).not.toHaveBeenCalled()
    } finally { h.paused.mockRestore() }
  })

  it('holds a worker-result wake during pause and starts the idle parent on resume', async () => {
    const h = queuedSession()
    try {
      const wake = h.manager.wakeActor('worker:paused', 'Worker returned')
      await Promise.resolve()
      expect(h.client.prompt).not.toHaveBeenCalled()
      h.resume()
      await wake
      expect(h.client.prompt).toHaveBeenCalledWith('Worker returned')
      expect(h.lifecycle.lifecycle.state).toBe('working')
    } finally { h.paused.mockRestore() }
  })
  it('publishes local delivery IDs and cancels cleared messages through the host Stop path', async () => {
    const h = queuedSession()
    const internal = h.manager as unknown as { sessions: Map<string, { sender: unknown; steeringDelivery?: SteeringDelivery }> }
    const session = internal.sessions.get('paused-test')!
    const send = vi.fn()
    session.sender = { isDestroyed: () => false, send }
    const texts: string[] = []
    h.client.steer.mockImplementation(async () => {
      texts.push('Expanded correction')
      session.steeringDelivery!.onEvent({ type: 'queue_update', steering: [...texts] })
    })
    try {
      h.lifecycle.dispatch({ type: 'prompt-sent' })
      await h.manager.steer('paused-test', '/template', [{ data: 'image', mimeType: 'image/png' }], 'u1')
      expect(h.client.steer).toHaveBeenCalledWith('/template', [{ type: 'image', data: 'image', mimeType: 'image/png' }])
      session.steeringDelivery!.onEvent({ type: 'queue_update', steering: [] })
      session.steeringDelivery!.onEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'Expanded correction' }] } })
      texts.length = 0
      await h.manager.steer('paused-test', '/template', undefined, 'u2')
      h.client.clearQueue.mockImplementation(async () => {
        session.steeringDelivery!.onEvent({ type: 'queue_update', steering: [] })
        return { steering: ['Expanded correction'], followUp: [] }
      })
      expect(await h.manager.stop('paused-test')).toEqual({ steering: ['Expanded correction'], followUp: [] })
      expect(send.mock.calls.map(([, envelope]) => envelope.event)).toEqual([
        { type: 'cate_steering_delivery', messageId: 'u1', status: 'queued' },
        { type: 'cate_steering_delivery', messageId: 'u1', status: 'delivered' },
        { type: 'cate_steering_delivery', messageId: 'u2', status: 'queued' },
        { type: 'cate_steering_delivery', messageId: 'u2', status: 'cancelled' },
      ])
    } finally { h.paused.mockRestore() }
  })

  it('T-I-5.2.15 T-U-019 queues a human steer at Pi before releasing the worker wait', async () => {
    const h = queuedSession()
    const order: string[] = []
    let ack!: () => void
    h.client.steer.mockImplementation(() => { order.push('steer'); return new Promise<void>(resolve => { ack = resolve }) })
    const internal = h.manager as unknown as { publishWorkerEvent(event: { type: string }): void }
    const publish = vi.spyOn(internal, 'publishWorkerEvent').mockImplementation(event => { order.push(event.type) })
    try {
      h.lifecycle.dispatch({ type: 'prompt-sent' })
      let done = false
      const steered = h.manager.steer('paused-test', 'Change course').then(() => { done = true })
      // The input event releases agent_wait; Pi must already hold the steer.
      expect(order).toEqual(['steer', 'input'])
      await Promise.resolve()
      expect(done).toBe(false) // steer() still waits for Pi's acknowledgement
      ack()
      await steered
      expect(h.client.steer).toHaveBeenCalledExactlyOnceWith('Change course', undefined)
    } finally { publish.mockRestore(); h.paused.mockRestore() }
  })
  it('steers a worker result into a running parent without starting another turn', async () => {
    const h = queuedSession()
    try {
      h.paused.mockReturnValue(false)
      h.lifecycle.dispatch({ type: 'prompt-sent' })
      await h.manager.wakeActor('worker:paused', 'Worker returned while you were working')
      expect(h.client.steer).toHaveBeenCalledWith('Worker returned while you were working')
      expect(h.client.prompt).not.toHaveBeenCalled()
      expect(h.client.followUp).not.toHaveBeenCalled()
    } finally { h.paused.mockRestore() }
  })
})

// Video Support Test Plan §4.6.5 (REQ-028 AC6, GAP-020): every sent message with
// images records its text and each image's file (or null), so a reopened chat
// pairs records with messages in order.
describe('sent image files', () => {
  it('T-I-031 a send with images records its text and each file by position; a send with no images records nothing', async () => {
    const { runtimes } = await import('../../main/runtime/runtimeManager')
    const written = new Map<string, string>()
    vi.mocked(runtimes.resolve).mockReturnValue({ file: {
      readFile: async (file: string) => { if (!written.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return written.get(file)! },
      writeFile: async (file: string, text: string) => { written.set(file, text); return file },
    } } as never)
    const manager = new CodingManager(fakeAuthManager)
    const client = { prompt: vi.fn(async () => {}), isStarted: () => true, getState: vi.fn(async () => ({ sessionFile: '/repo/.cooperate/agent/sessions/s.jsonl' })) }
    const lifecycle = new AgentLifecycleController(client as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
    const session = { panelId: 'cate-direct:img', actorId: 'cate-agent:ws:cate-direct:img', workspaceId: 'ws', cwd: '/repo', client, lifecycle, runtime: { id: 'local' }, namingConsidered: true, sender: { isDestroyed: () => false, send: vi.fn() } }
    ;(manager as unknown as { sessions: Map<string, unknown> }).sessions.set(session.panelId, session)
    await manager.prompt(session.panelId, 'plain text only')
    lifecycle.dispatch({ type: 'agent_settled' })
    await manager.prompt(session.panelId, 'What is this?', [{ data: 'c2hvdA==', mimeType: 'image/png' }, { data: 'ZnJhbWU=', mimeType: 'image/png', path: '/repo/rec/call 0-05-03.png' }])
    // A pasted screenshot alone still gets a record (all null), so it can't take a later frame's.
    lifecycle.dispatch({ type: 'agent_settled' })
    await manager.prompt(session.panelId, '', [{ data: 'c2hvdA==', mimeType: 'image/png' }])
    await vi.waitFor(() => expect([...written.values()][0]?.trim().split('\n')).toHaveLength(2))
    const rows = [...written.values()][0].trim().split('\n').map(line => JSON.parse(line).data)
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'image-paths', text: 'What is this?', paths: [null, '/repo/rec/call 0-05-03.png'] }),
      expect.objectContaining({ kind: 'image-paths', text: '', paths: [null] }),
    ])
  })
})

describe('native first-message background naming', () => {
  it('starts once after accepted input, uses the selected model, and does not await inference', async () => {
    const task = { done: new Promise<void>(() => {}), cancel: vi.fn() }
    const start = vi.spyOn(naming, 'startAutomaticNaming').mockReturnValue(task)
    const manager = new CodingManager(fakeAuthManager)
    const client = { prompt: vi.fn(async () => {}), isStarted: () => true }
    const lifecycle = new AgentLifecycleController(client as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
    const modelRef = { provider: 'selected-provider', model: 'selected-model' }
    const runtime = { id: 'local' }
    const session = { panelId: 'cate-direct:first', actorId: 'cate-agent:ws:cate-direct:first', workspaceId: 'ws', cwd: '/repo', client, lifecycle, modelRef, runtime }
    ;(manager as unknown as { sessions: Map<string, unknown> }).sessions.set(session.panelId, session)
    try {
      await manager.prompt(session.panelId, 'Review release notes')
      expect(start).toHaveBeenCalledWith({ actorId: session.actorId, runtime, cwd: '/repo', agentDir: '/agent', model: modelRef, message: 'Review release notes' })
      expect(client.prompt.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0])
      lifecycle.dispatch({ type: 'agent_settled' })
      await manager.prompt(session.panelId, 'Second message')
      expect(start).toHaveBeenCalledOnce()
    } finally { start.mockRestore() }
  })

  it('does not request a name for rejected input', async () => {
    const start = vi.spyOn(naming, 'startAutomaticNaming')
    const manager = new CodingManager(fakeAuthManager)
    const client = { prompt: vi.fn(async () => { throw new Error('not accepted') }), isStarted: () => true }
    const lifecycle = new AgentLifecycleController(client as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
    ;(manager as unknown as { sessions: Map<string, unknown> }).sessions.set('first', { panelId: 'first', actorId: 'new-actor', workspaceId: 'ws', runtime: { id: 'local' }, cwd: '/repo', client, lifecycle, modelRef: { provider: 'p', model: 'm' }, sender: { isDestroyed: () => true } })
    try {
      await expect(manager.prompt('first', 'Rejected')).rejects.toThrow('not accepted')
      expect(start).not.toHaveBeenCalled()
    } finally { start.mockRestore() }
  })
})

it('does not start naming when first input acknowledges during disposal', async () => {
  const start = vi.spyOn(naming, 'startAutomaticNaming')
  let accept!: () => void, releaseCleanup!: () => void
  stopCodingAgentsForMission.mockImplementationOnce(() => new Promise(resolve => { releaseCleanup = resolve }))
  const manager = new CodingManager(fakeAuthManager)
  const client = { prompt: vi.fn(() => new Promise<void>(resolve => { accept = resolve })), isStarted: () => true, stop: vi.fn(async () => {}), rejectAllPending: vi.fn() }
  const lifecycle = new AgentLifecycleController(client as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
  ;(manager as unknown as { sessions: Map<string, unknown> }).sessions.set('first', { panelId: 'first', actorId: 'new-actor', workspaceId: 'ws', runtime: { id: 'local' }, cwd: '/repo', client, lifecycle, modelRef: { provider: 'p', model: 'm' }, sender: { isDestroyed: () => true } })
  try {
    const prompting = manager.prompt('first', 'First message')
    await vi.waitFor(() => expect(client.prompt).toHaveBeenCalled())
    const disposing = manager.dispose('first', { stopCodingAgents: true })
    await vi.waitFor(() => expect(releaseCleanup).toBeDefined())
    accept(); await prompting
    expect(start).not.toHaveBeenCalled()
    releaseCleanup(); await disposing
  } finally { start.mockRestore() }
})

describe('workspace skills idle reload',()=>{
 it.each(['settled', 'aborted', 'failed'])('phase17 T-I-075 %s coalesces busy changes, drains concurrent additions and silently tolerates failure',async(resting)=>{
  const manager=new CodingManager(fakeAuthManager)
  const prompt=vi.fn(async()=>{})
  const lifecycle=new AgentLifecycleController({prompt} as never,{publish:vi.fn(),cancelDialog:vi.fn(),onChange:vi.fn()})
  lifecycle.dispatch({type:'agent_start'})
  const session={panelId:'skills-test',workspaceRoot:'/skills-test',cwd:'/skills-test/tree',runtime:{id:'local'},lifecycle,client:{prompt}}
  const internal=manager as unknown as {sessions:Map<string,unknown>;reloadSkillsWhenIdle:(id:string)=>Promise<void>}
  internal.sessions.set('skills-test',session)
  const otherPrompt=vi.fn(async()=>{})
  internal.sessions.set('other-workspace',{...session,panelId:'other-workspace',workspaceRoot:'/other-workspace',cwd:'/other-workspace',client:{prompt:otherPrompt}})
  vi.mocked(installSkillsSetting).mockClear()
  notifySkillsAdded({scope:'workspace',cwd:'/skills-test'})
  expect(prompt).not.toHaveBeenCalled()
  let release!:()=>void
  vi.mocked(installSkillsSetting).mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve(true)}))
  lifecycle.dispatch({type:'extension_ui_request',id:'question',method:'input'})
  expect(lifecycle.lifecycle.state).toBe('waiting')
  notifySkillsAdded({scope:'workspace',cwd:'/skills-test'})
  expect(prompt).not.toHaveBeenCalled()
  if(resting==='aborted') lifecycle.dispatch({type:'stop-requested'})
  if(resting==='failed') lifecycle.dispatch({type:'message_end',message:{role:'assistant',stopReason:'error'}})
  lifecycle.dispatch({type:'agent_settled'})
  expect(lifecycle.lifecycle.state).toBe(resting)
  const first=internal.reloadSkillsWhenIdle('skills-test')
  notifySkillsAdded({scope:'workspace',cwd:'/skills-test'})
  expect(release).toBeTypeOf('function')
  release();await first
  await vi.waitFor(()=>expect(prompt).toHaveBeenCalledTimes(2))
  expect(session).toMatchObject({sleepBlocked:true})
  expect(vi.mocked(installSkillsSetting).mock.lastCall?.slice(0, 3)).toEqual([session.runtime, '/skills-test/tree', '/skills-test'])
  prompt.mockRejectedValueOnce(new Error('reload failed'))
  notifySkillsAdded({scope:'workspace',cwd:'/skills-test'})
  await vi.waitFor(()=>expect(prompt).toHaveBeenCalledTimes(3))
  expect(internal.sessions.has('skills-test')).toBe(true)
  expect(otherPrompt).not.toHaveBeenCalled()
  vi.mocked(installSkillsSetting).mockResolvedValueOnce(false)
  notifySkillsAdded({scope:'workspace',cwd:'/skills-test'})
  await new Promise(resolve=>setTimeout(resolve,10))
  expect(prompt).toHaveBeenCalledTimes(3)
  internal.sessions.clear()
 })
})

it('refuses to start Pi when a saved conversation cannot be read, preserving the requested session', async () => {
  actorStore.actorForSession.mockReturnValue({ id: 'human:one', displayName: 'Matt', kind: 'human', createdAt: '' })
  actorGates.requireSpawn.mockImplementation(() => {})
  vi.mocked(PiRpcClient).mockClear()
  const validatePathStrict = vi.fn(async (p: string) => p)
  vi.mocked(runtimes.resolve).mockReturnValue({ id: 'local', file: {}, validatePathStrict } as never)
  vi.mocked(checkSessionReadable).mockRejectedValueOnce(new Error('ENOENT: saved conversation unavailable'))
  const opts = openWorkspaceOptions({ panelId: 'missing-saved', workspaceId: 'workspace-1', cwd: '/repo', sessionFile: '/repo/.cooperate/agent/sessions/missing.jsonl' })
  await expect(new CodingManager(fakeAuthManager).create(opts, { id: 4 } as never)).rejects.toThrow('saved conversation unavailable')
  expect(validatePathStrict).toHaveBeenCalledWith('/repo', 41, 'workspace-1')
  expect(checkSessionReadable).toHaveBeenLastCalledWith(opts.sessionFile, { scopeId: 'workspace-1', ownerWindowId: 41 })
  expect(PiRpcClient).not.toHaveBeenCalled()
})

describe('REQ-013 a chat whose first message was never saved', () => {
  const missing = () => Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
  /** Start with `sessionFile` unreadable for `error`; Pi's start stops the run so the launch can be read. */
  async function startWith(error: Error, startIfUnwritten?: boolean) {
    actorStore.actorForSession.mockReturnValue({ id: 'human:one', displayName: 'Matt', kind: 'human', createdAt: '' })
    actorGates.requireSpawn.mockImplementation(() => {})
    vi.mocked(PiRpcClient).mockReset()
    vi.mocked(PiRpcClient).mockImplementation(() => ({ start: vi.fn(async () => { throw new Error('launch recorded') }), getStderr: () => '', onEvent: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()) }) as never)
    vi.mocked(runtimes.resolve).mockReturnValue({ id: 'local', file: {}, validatePathStrict: vi.fn(async (p: string) => p), agent: { ensurePi: vi.fn() } } as never)
    vi.mocked(checkSessionReadable).mockRejectedValueOnce(error)
    const opts = openWorkspaceOptions({ panelId: 'first-message', workspaceId: 'workspace-1', cwd: '/repo', sessionFile: '/repo/.cooperate/agent/sessions/first.jsonl', ...(startIfUnwritten ? { startIfUnwritten } : {}) })
    return new CodingManager(fakeAuthManager).create(opts, { id: 4, isDestroyed: () => false, send: vi.fn() } as never)
  }
  const launchArgs = () => (vi.mocked(PiRpcClient).mock.calls[0][1] as { args?: string[] }).args ?? []

  it('starts afresh, without the missing file, when the window says it was never written', async () => {
    await expect(startWith(missing(), true)).rejects.toThrow('launch recorded')
    expect(PiRpcClient).toHaveBeenCalledOnce()
    expect(launchArgs()).not.toContain('--session')
  })

  it('a missing file without that word is refused, as is any other unreadable file even with it', async () => {
    await expect(startWith(missing())).rejects.toThrow('no such file')
    expect(PiRpcClient).not.toHaveBeenCalled()
    await expect(startWith(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }), true)).rejects.toThrow('permission denied')
    expect(PiRpcClient).not.toHaveBeenCalled()
  })
})

it('persists usage silently for shutdown/replacement/idle close and conveys meaningful view closures through worker exit', async () => {
  const stats = await import('../../main/agents/statsRuntime')
  const save = vi.spyOn(stats, 'persistActorStats').mockResolvedValue(undefined)
  const summary = vi.spyOn(stats, 'finalStats').mockResolvedValue(undefined)
  for (const [cause, state, parent, ended, expected] of [
    ['app-quit', 'working', true, false, null],
    ['process-replacement', 'working', true, false, null],
    ['cleanup', 'working', false, false, null],
    ['view-closed', 'settled', false, false, null],
    ['view-closed', 'working', false, false, { cause: 'window-closed' }],
    ['view-closed', 'settled', true, false, { cause: 'window-closed' }],
    ['view-closed', 'settled', true, true, null],
  ] as const) {
    save.mockClear(); summary.mockClear()
    const mgr = new CodingManager(fakeAuthManager)
    const id = 'cate-agent:ws:ending-test'
    actorStore.getActor.mockReturnValue({ id, ...(parent ? { parentActorId: 'lead' } : {}), ...(ended ? { endedAt: 'earlier' } : {}) })
    const client = { stop: vi.fn(), rejectAllPending: vi.fn() }
    ;(mgr as any).sessions.set('ending-test', {
      actorId: id, panelId: 'ending-test', workspaceId: 'ws', client,
      sender: { isDestroyed: () => false, send: vi.fn() },
      lifecycle: { lifecycle: { state }, dispose: vi.fn() }, unsubscribeEvents: vi.fn(), disposeExitWatcher: vi.fn(),
    })
    const events: unknown[] = []
    mgr.subscribeWorkerEvents(event => events.push(event))
    await mgr.dispose('ending-test', { cause })
    expect(events).toContainEqual(expect.objectContaining({ type: 'exited', ending: expected }))
    if (expected) {
      expect(summary).toHaveBeenCalledWith(id, expected, 'stopped', mgr)
      expect(save).not.toHaveBeenCalled()
    } else {
      expect(save).toHaveBeenCalledWith(id, mgr)
      expect(summary).not.toHaveBeenCalled()
    }
    expect(client.stop).toHaveBeenCalledOnce()
  }
  actorStore.getActor.mockReset()
})

describe('setHostPanel (a live chat moved windows)', () => {
  const claim = vi.mocked(workspaceCateApi.claimCateAgentPanel)
  const sessionFor = (manager: CodingManager) => {
    const session = { panelId: 'cate-direct:c1', physicalPanelId: 'pi-a', actorId: 'actor-1', workspaceId: 'ws' }
    ;(manager as unknown as { sessions: Map<string, unknown> }).sessions.set('cate-direct:c1', session)
    return session
  }

  it('points the session at the new window and claims it, so spawns land beside it', async () => {
    const manager = new CodingManager(fakeAuthManager)
    sessionFor(manager)
    claim.mockReset(); claim.mockResolvedValue({ ok: true })
    expect(await manager.setHostPanel('cate-direct:c1', 'pi-b', {} as never)).toBe(true)
    expect(manager.callerForPanel('cate-direct:c1')?.physicalPanelId).toBe('pi-b')
    expect(claim).toHaveBeenCalledWith('ws', 'pi-b', 'actor-1', expect.anything())
  })

  it('ignores an unknown session, an empty window, and a move to the same window', async () => {
    const manager = new CodingManager(fakeAuthManager)
    sessionFor(manager)
    claim.mockReset(); claim.mockResolvedValue({ ok: true })
    expect(await manager.setHostPanel('cate-direct:missing', 'pi-b', {} as never)).toBe(false)
    expect(await manager.setHostPanel('cate-direct:c1', '', {} as never)).toBe(false)
    expect(await manager.setHostPanel('cate-direct:c1', 'pi-a', {} as never)).toBe(false)
    expect(claim).not.toHaveBeenCalled()
  })

  it('a refused or failed claim still moves the link, as when a chat starts in a shared window', async () => {
    const manager = new CodingManager(fakeAuthManager)
    sessionFor(manager)
    claim.mockReset(); claim.mockResolvedValue({ ok: true })
    claim.mockResolvedValueOnce({ ok: false, code: 'claim-held-by-other', message: 'held' })
    expect(await manager.setHostPanel('cate-direct:c1', 'pi-b', {} as never)).toBe(true)
    claim.mockRejectedValueOnce(new Error('boom'))
    expect(await manager.setHostPanel('cate-direct:c1', 'pi-c', {} as never)).toBe(true)
    expect(manager.callerForPanel('cate-direct:c1')?.physicalPanelId).toBe('pi-c')
  })
})


it('phase17 T-I-075 waits for a remote About reload before sending the prompt', async () => {
  const manager = new CodingManager(fakeAuthManager)
  const events: string[] = []
  let release!: () => void
  const prompt = vi.fn(async (text: string) => { events.push(text) })
  const lifecycle = new AgentLifecycleController({ prompt } as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
  const session = { panelId: 'remote-about', actorId: 'remote-actor', workspaceId: 'ws', workspaceRoot: '/remote', cwd: '/remote', runtime: { id: 'ssh:test' }, client: { prompt }, lifecycle, sender: { isDestroyed: () => true } }
  const sessions = (manager as unknown as { sessions: Map<string, unknown> }).sessions
  sessions.set('remote-about', session)
  const refresh = vi.spyOn(workspaceAbout, 'refreshWorkspaceAbout').mockImplementationOnce(async () => {
    notifySkillsAdded({ scope: 'workspace', cwd: '/remote' })
  })
  vi.mocked(installSkillsSetting).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(true) }))
  try {
    const sent = manager.prompt('remote-about', 'hello')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(prompt).not.toHaveBeenCalled()
    release()
    await sent
    expect(events).toEqual([`/${BRAND.pinned.addonPrefix}skills-reload`, 'hello'])
  } finally { refresh.mockRestore(); sessions.clear() }
})


it('phase17 T-I-075 waits for pending skills reload before waking an idle actor', async () => {
  const manager = new CodingManager(fakeAuthManager)
  const prompt = vi.fn(async (_text: string) => {})
  const lifecycle = new AgentLifecycleController({ prompt } as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
  const sessions = (manager as unknown as { sessions: Map<string, unknown> }).sessions
  sessions.set('wake-reload', { panelId: 'wake-reload', actorId: 'wake-actor', workspaceId: 'ws', cwd: '/repo', workspaceRoot: '/repo', runtime: { id: 'local' }, client: { prompt }, lifecycle, skillsReloadPending: true })
  let release!: () => void
  vi.mocked(installSkillsSetting).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(true) }))
  try {
    const wake = manager.wakeActor('wake-actor', 'Worker returned')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(prompt).not.toHaveBeenCalled()
    expect(lifecycle.lifecycle.state).toBe('idle')
    release()
    await wake
    expect(prompt.mock.calls.map(call => call[0])).toEqual([`/${BRAND.pinned.addonPrefix}skills-reload`, 'Worker returned'])
  } finally { sessions.clear() }
})


it('phase17 T-I-075 uses the local watcher notification without a per-prompt About refresh', async () => {
  const manager = new CodingManager(fakeAuthManager)
  const events: string[] = []
  let release!: () => void
  const prompt = vi.fn(async (text: string) => { events.push(text) })
  const lifecycle = new AgentLifecycleController({ prompt } as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
  const session = { panelId: 'remote-about', actorId: 'remote-actor', workspaceId: 'ws', workspaceRoot: '/remote', cwd: '/remote', runtime: { id: 'local' }, client: { prompt }, lifecycle, sender: { isDestroyed: () => true } }
  const sessions = (manager as unknown as { sessions: Map<string, unknown> }).sessions
  sessions.set('remote-about', session)
  const refresh = vi.spyOn(workspaceAbout, 'refreshWorkspaceAbout')
  vi.mocked(installSkillsSetting).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(true) }))
  try {
    notifySkillsAdded({ scope: 'workspace', cwd: '/remote' })
    const sent = manager.prompt('remote-about', 'hello')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(prompt).not.toHaveBeenCalled()
    release()
    await sent
    expect(refresh).not.toHaveBeenCalled()
    expect(events).toEqual([`/${BRAND.pinned.addonPrefix}skills-reload`, 'hello'])
  } finally { refresh.mockRestore(); sessions.clear() }
})

// CoOperate Rename Test Plan §4.1.8 (REQ-008 AC3).
it('T-U-20.1.19 the skills-reload slash command sent and recognised is /<add-on prefix>skills-reload', async () => {
  vi.resetModules()
  vi.doMock('../../shared/brand', () => swappedBrandModule())
  try {
    const { CodingManager: SwappedManager } = await import('./codingManager')
    const { AgentLifecycleController: SwappedLifecycle } = await import('./agentLifecycle')
    const manager = new SwappedManager(fakeAuthManager)
    const prompt = vi.fn(async (_text: string) => {})
    const lifecycle = new SwappedLifecycle({ prompt } as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: vi.fn() })
    const sessions = (manager as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions
    const session: Record<string, unknown> = { panelId: 'swap-reload', actorId: 'swap-actor', workspaceId: 'ws', cwd: '/repo', workspaceRoot: '/repo', runtime: { id: 'local' }, client: { prompt }, lifecycle, skillsReloadPending: true, sender: { isDestroyed: () => true } }
    sessions.set('swap-reload', session)
    try {
      // Sent: the pending reload goes out under the configured prefix before the wake-up message.
      await manager.wakeActor('swap-actor', 'Worker returned')
      expect(prompt.mock.calls.map(call => call[0])).toEqual([`/${SWAPPED_PINNED.addonPrefix}skills-reload`, 'Worker returned'])
      expect(prompt.mock.calls.map(call => call[0])).not.toContain('/cooperate-skills-reload')
      // Recognised: a typed reload under the configured name blocks sleep; the old name does not.
      session.sleepBlocked = false
      await manager.prompt('swap-reload', '/cooperate-skills-reload')
      expect(session.sleepBlocked).toBe(false)
      await manager.prompt('swap-reload', `/${SWAPPED_PINNED.addonPrefix}skills-reload now`)
      expect(session.sleepBlocked).toBe(true)
      session.sleepBlocked = false
      await manager.prompt('swap-reload', `/${SWAPPED_PINNED.addonPrefix}skills-reloaded`)
      expect(session.sleepBlocked).toBe(false)
    } finally { sessions.clear() }
  } finally {
    vi.doUnmock('../../shared/brand')
    vi.resetModules()
  }
})

describe('agent sleep and pause', () => {
  // A sleeping chat whose every Pi operation goes through the real IdleAgentProcess, as
  // PiRpcClient.send does, so an operation that needs the process calls `wake` first.
  async function sleepingChat() {
    const manager = new CodingManager(fakeAuthManager)
    const wake = vi.fn(async () => {})
    // Eligible while the chat is idle, as codingManager's own eligibility requires.
    const chat: { lifecycle?: AgentLifecycleController } = {}
    const sleeper = new IdleAgentProcess({ delayMs: () => 1, eligible: () => !!chat.lifecycle && !isRunning(chat.lifecycle.lifecycle.state), sleep: async () => true, wake, wakeFailed: vi.fn() })
    const prompted: string[] = []
    const client = {
      prompt: vi.fn((text: string) => sleeper.run(async () => { prompted.push(text) })),
      followUp: vi.fn((text: string) => sleeper.run(async () => { prompted.push(text) })),
      steer: vi.fn((text: string) => sleeper.run(async () => { prompted.push(text) })),
      isStarted: () => !sleeper.sleeping, isSleeping: () => sleeper.sleeping, refreshSleep: () => sleeper.refresh(),
      clearQueue: vi.fn(async () => ({ steering: [] as string[], followUp: [] as string[] })), abort: vi.fn(async () => {}),
    }
    const lifecycle = new AgentLifecycleController(client as never, { publish: vi.fn(), cancelDialog: vi.fn(), onChange: () => client.refreshSleep() })
    chat.lifecycle = lifecycle
    const internal = manager as unknown as { sessions: Map<string, unknown> }
    internal.sessions.set('sleeping-chat', { panelId: 'sleeping-chat', actorId: 'cate-agent:sleep-ws:cate-direct:chat', workspaceId: 'sleep-ws', runtime: { id: 'local' }, client, lifecycle })
    const paused = vi.spyOn(pauseStore, 'isPaused').mockReturnValue(false)
    const setPaused = (value: boolean) => { paused.mockReturnValue(value); pauseStore.set('sleep-ws', 'workspace', value) }
    sleeper.refresh()
    await vi.waitFor(() => expect(sleeper.sleeping).toBe(true))
    // Let every pending promise and timer callback run, so a wake started asynchronously by
    // a pause subscriber would have reached `wake` before the assertions.
    const settle = () => new Promise(resolve => setTimeout(resolve, 20))
    const cleanup = () => { paused.mockRestore(); sleeper.dispose() }
    return { manager, wake, sleeper, prompted, setPaused, settle, cleanup }
  }

  it('pausing and resuming the workspace of a sleeping chat does not wake it', async () => {
    const h = await sleepingChat()
    try {
      h.setPaused(true); await h.settle()
      h.setPaused(false); await h.settle()
      expect(h.wake).not.toHaveBeenCalled()
      expect(h.sleeper.sleeping).toBe(true)
      expect(h.prompted).toEqual([])
    } finally { h.cleanup() }
  })

  it('a message sent to a sleeping chat while it is paused waits for resume, then wakes it once and is delivered', async () => {
    const h = await sleepingChat()
    try {
      h.setPaused(true)
      const sent = h.manager.prompt('sleeping-chat', 'What was the secret?')
      await h.settle()
      expect(h.wake).not.toHaveBeenCalled()
      expect(h.prompted).toEqual([])
      h.setPaused(false)
      await sent
      expect(h.wake).toHaveBeenCalledOnce()
      expect(h.sleeper.sleeping).toBe(false)
      expect(h.prompted).toEqual(['What was the secret?'])
    } finally { h.cleanup() }
  })
})
