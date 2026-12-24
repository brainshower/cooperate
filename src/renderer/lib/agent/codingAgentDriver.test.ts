import { AgentCliHookError } from './agentCliHooks'
import { useWorkspaceConfigStore } from '../../stores/workspaceConfigStore'
import { resolveWorkspaceConfig } from '../../../shared/workspaceConfig'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  app: {} as any,
  failure: null as string | null,
  terminalOutput: 'worker output',
  entry: { ptyId: 'pty-1', alive: true, terminal: {} } as any,
  status: { workspaces: {} } as any,
  appSubscribers: new Set<() => void>(),
  statusSubscribers: new Set<() => void>(),
  failureSubscribers: new Set<() => void>(),
}))
const resolveDriverAgentCli = vi.hoisted(() => vi.fn())
const getOrCreate = vi.hoisted(() => vi.fn())
const submitTerminalText = vi.hoisted(() => vi.fn(async () => true))
const terminate = vi.hoisted(() => vi.fn())
const createWorktreeForWorkspace = vi.hoisted(() => vi.fn())
const discardCreatedWorktreeForWorkspace = vi.hoisted(() => vi.fn())
const reviewCodingAgentWorktree = vi.hoisted(() => vi.fn())
const applyCodingAgentWorktree = vi.hoisted(() => vi.fn())
const keepCodingAgentWorktree = vi.hoisted(() => vi.fn())
const discardCodingAgentWorktree = vi.hoisted(() => vi.fn())

vi.mock('../../stores/appStore', () => ({
  pickWorktreeColor: () => '#123456',
  useAppStore: {
    getState: () => state.app,
    subscribe: vi.fn((listener: () => void) => {
      state.appSubscribers.add(listener)
      return () => state.appSubscribers.delete(listener)
    }),
  },
}))
vi.mock('../../stores/statusStore', () => ({
  useStatusStore: {
    getState: () => state.status,
    subscribe: vi.fn((listener: () => void) => {
      state.statusSubscribers.add(listener)
      return () => state.statusSubscribers.delete(listener)
    }),
  },
}))
vi.mock('../terminal/terminalRegistry', () => ({
  terminalRegistry: {
    getEntry: () => state.entry,
    getFailure: () => state.failure,
    getOrCreate,
    subscribeFailure: vi.fn((listener: () => void) => {
      state.failureSubscribers.add(listener)
      return () => state.failureSubscribers.delete(listener)
    }),
    terminate,
  },
}))
vi.mock(import('../terminal/terminalBuffer'), () => ({
  terminalBufferTail: () => state.terminalOutput,
}))
vi.mock(import('../terminal/terminalDriver'), () => ({ submitTerminalText }))
vi.mock('../workspace/canvasAccess', () => ({
  placementForBackgroundPanel: (_workspaceId: string, placementGroupId: string) => ({
    target: 'canvas',
    placementGroupId,
  }),
}))
vi.mock(import('../../stores/useWorktreeActions'), () => ({
  createWorktreeForWorkspace,
  discardCreatedWorktreeForWorkspace,
}))
vi.mock('../../stores/gitStatusStore', () => ({ gitStatusStore: { refresh: vi.fn() } }))
vi.mock(import('./agentCliHooks'), async importOriginal => ({ ...await importOriginal<typeof import('./agentCliHooks')>(), resolveDriverAgentCli }))
vi.mock(import('./codingAgentIntegration'), () => ({
  reviewCodingAgentWorktree,
  applyCodingAgentWorktree,
  keepCodingAgentWorktree,
  discardCodingAgentWorktree,
}))

import { AGENTS } from '../../../shared/agents'
import { codingAgentSnapshot, handleCodingAgentMethod } from './codingAgentDriver'

describe('codingAgentDriver mission integration', () => {
  beforeEach(() => {
    state.failure = null
    state.terminalOutput = 'worker output'
    state.entry = { ptyId: 'pty-1', alive: true, terminal: {} }
    state.status = { workspaces: {} }
    state.appSubscribers.clear()
    state.statusSubscribers.clear()
    state.failureSubscribers.clear()
    useWorkspaceConfigStore.setState({ workspaces: { ws: { editable: true, config: resolveWorkspaceConfig({ version: 1, terminalAgents: { status: { codex: 'on' } } }) } } })
    const panels: Record<string, any> = {}
    state.app = {
      workspaces: [{
        id: 'ws',
        rootPath: '/repo',
        panels,
        worktrees: [],
      }],
      createTerminal: vi.fn((
        _workspaceId: string,
        _initialInput: unknown,
        _position: unknown,
        placement: { placementGroupId: string },
        cwd: string,
        launch: {
          runId: string
          agentId: string
          title?: string
          prompt: string
          ownerPanelId: string
          ownsWorktree?: boolean
          background?: boolean
        },
      ) => {
        panels.worker = {
          id: 'worker',
          type: 'terminal',
          title: launch.title ?? 'Terminal',
          cwd,
          placementGroupId: placement.placementGroupId,
          codingAgentLaunch: launch,
          codingAgentRun: {
            id: launch.runId,
            agentId: launch.agentId,
            title: launch.title,
            panelId: 'worker',
            ownerPanelId: launch.ownerPanelId,
            prompt: launch.prompt,
            ownsWorktree: launch.ownsWorktree,
            background: launch.background,
            createdAt: 1,
          },
        }
        return 'worker'
      }),
      setPanelWorktreeId: vi.fn(),
      setPanelCodingAgentRun: vi.fn((_ws: string, panelId: string, run: unknown) => {
        panels[panelId].codingAgentRun = run
      }),
      updatePanelTitle: vi.fn(),
    }
    resolveDriverAgentCli.mockReset()
    resolveDriverAgentCli.mockResolvedValue(AGENTS.find((agent) => agent.id === 'codex'))
    getOrCreate.mockReset()
    getOrCreate.mockResolvedValue({ ptyId: 'pty-1', alive: true, terminal: {} })
    submitTerminalText.mockClear()
    terminate.mockClear()
    createWorktreeForWorkspace.mockReset()
    discardCreatedWorktreeForWorkspace.mockReset()
    discardCreatedWorktreeForWorkspace.mockResolvedValue(undefined)
    reviewCodingAgentWorktree.mockReset()
    applyCodingAgentWorktree.mockReset()
    keepCodingAgentWorktree.mockReset()
    discardCodingAgentWorktree.mockReset()
  })

  it('automatically selects a hook-ready canonical agent and starts its PTY headlessly', async () => {
    const outcome = await handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { prompt: 'Implement it' },
    )

    expect(outcome.ok).toBe(true)
    expect(outcome).toMatchObject({
      result: {
        status: 'starting',
        alive: true,
      },
    })
    expect(resolveDriverAgentCli).toHaveBeenCalledWith('/repo', '', {
      fallbackLocator: '/repo',
      hookConfig: { codex: 'on' },
    })
    expect(state.app.createTerminal).toHaveBeenCalledWith(
      'ws',
      undefined,
      undefined,
      expect.objectContaining({ placementGroupId: 'coding-agent:primary' }),
      '/repo',
      expect.objectContaining({
        agentId: 'codex',
        ownerPanelId: 'supervisor-1',
        prompt: 'Implement it',
      }),
    )
    expect(getOrCreate).toHaveBeenCalledWith('worker', expect.objectContaining({
      workspaceId: 'ws',
      cwd: '/repo',
      codingAgentLaunch: expect.objectContaining({ ownerPanelId: 'supervisor-1' }),
    }))
  })

  it('keeps a short responsibility title with the worker launch and snapshot', async () => {
    const outcome = await handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { title: 'API implementation', prompt: 'Implement it' },
    )

    expect(outcome).toMatchObject({
      ok: true,
      result: { title: 'API implementation' },
    })
    expect(state.app.createTerminal).toHaveBeenCalledWith(
      'ws', undefined, undefined, expect.any(Object), '/repo',
      expect.objectContaining({ title: 'API implementation', ownsWorktree: false }),
    )
    expect(state.app.workspaces[0].panels.worker.title).toBe('API implementation')
    expect(state.app.updatePanelTitle).not.toHaveBeenCalled()
  })

  it('stores whether the supervisor must wait explicitly for the worker', async () => {
    const outcome = await handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { prompt: 'Implement it', background: false },
    )

    expect(outcome).toMatchObject({
      ok: true,
      result: { background: false },
    })
    expect(state.app.workspaces[0].panels.worker.codingAgentRun.background).toBe(false)
  })

  it('rejects a non-ready explicit agent before creating a terminal', async () => {
    resolveDriverAgentCli.mockRejectedValue(new Error('Codex hooks are disabled'))

    const outcome = await handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { agentId: 'codex', prompt: 'Implement it' },
    )

    expect(outcome).toEqual({
      ok: false,
      error: 'Codex hooks are disabled',
    })
    expect(state.app.createTerminal).not.toHaveBeenCalled()
    expect(getOrCreate).not.toHaveBeenCalled()
  })

  it.each([
    [new AgentCliHookError('none-ready', 'No ready agent'), 'agent-hooks-not-ready:none:not-reporting: No ready agent'],
    [new AgentCliHookError('preferred-not-ready', 'Off', 'codex', 'off'), 'agent-hooks-not-ready:codex:off: Off'],
    [new AgentCliHookError('inspect-failed', 'Inspection failed'), 'Inspection failed'],
    [new AgentCliHookError('unknown-preference', 'Unknown agent foo'), 'Unknown agent foo'],
    [new Error('Missing worktree'), 'Missing worktree'],
  ])('tags only hook-readiness refusals for the chat status card: %s', async (failure, error) => {
    resolveDriverAgentCli.mockRejectedValue(failure)
    await expect(handleCodingAgentMethod('ws', 'supervisor-1', 'cate.codingAgent.create', {prompt:'Implement it'})).resolves.toEqual({ok:false,error})
    expect(state.app.createTerminal).not.toHaveBeenCalled()
  })

  it('removes a newly-created worktree when hook readiness fails', async () => {
    const created = {
      id: 'wt-new',
      path: '/repo/.cooperate/worktrees/agent-test',
      color: '#123456',
    }
    state.app.workspaces[0].worktrees = [created]
    createWorktreeForWorkspace.mockResolvedValue(created)
    resolveDriverAgentCli.mockRejectedValue(new Error('Codex hooks are disabled'))

    await expect(handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { agentId: 'codex', prompt: 'Implement it', newWorktree: 'agent/test' },
    )).resolves.toEqual({
      ok: false,
      error: 'Codex hooks are disabled',
    })

    expect(discardCreatedWorktreeForWorkspace).toHaveBeenCalledWith(
      '/repo',
      'ws',
      'agent/test',
      created,
    )
    expect(state.app.createTerminal).not.toHaveBeenCalled()
  })

  it('returns terminal startup failures as actionable mission diagnostics', async () => {
    state.failure = 'spawn codex ENOENT'

    const outcome = await handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { agentId: 'codex', prompt: 'Implement it' },
    )

    expect(outcome).toMatchObject({
      ok: true,
      result: {
        status: 'failed',
        failureReason: 'spawn codex ENOENT',
      },
    })
  })

  it('targets a registered remote-runtime worktree without losing its runtime', async () => {
    state.app.workspaces[0].rootPath = 'cooperate-runtime://remote-1/repo'
    state.app.workspaces[0].worktrees = [{ id: 'wt-1', path: '/repo-wt' }]

    const outcome = await handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { agentId: 'codex', prompt: 'Implement remotely', worktreeId: 'wt-1' },
    )

    expect(outcome.ok).toBe(true)
    expect(resolveDriverAgentCli).toHaveBeenCalledWith(
      'cooperate-runtime://remote-1/repo-wt',
      'codex',
      expect.any(Object),
    )
    expect(state.app.createTerminal).toHaveBeenCalledWith(
      'ws',
      undefined,
      undefined,
      expect.objectContaining({ placementGroupId: 'coding-agent:wt-1' }),
      'cooperate-runtime://remote-1/repo-wt',
      expect.any(Object),
    )
    expect(state.app.setPanelWorktreeId).toHaveBeenCalledWith('ws', 'worker', 'wt-1')
  })

  it('creates a requested worktree and launches the worker inside it', async () => {
    state.app.workspaces[0].worktrees = [{ id: 'wt-new', path: '/repo/.cate-wt/new' }]
    createWorktreeForWorkspace.mockResolvedValue({ id: 'wt-new' })

    const outcome = await handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      { prompt: 'Implement in isolation', newWorktree: 'agent/test', baseRef: 'main' },
    )

    expect(outcome.ok).toBe(true)
    expect(createWorktreeForWorkspace).toHaveBeenCalledWith('/repo', 'ws', 'agent/test', 'main')
    expect(state.app.createTerminal).toHaveBeenCalledWith(
      'ws',
      undefined,
      undefined,
      expect.any(Object),
      '/repo/.cate-wt/new',
      expect.any(Object),
    )
  })

  it.each([
    [{}, 'prompt-required'],
    [{ prompt: '\0bad' }, 'invalid-prompt'],
    [{ prompt: 'x'.repeat(50_001) }, 'prompt-too-long'],
    [{ prompt: 'task', worktreeId: 'wt', newWorktree: 'new' }, 'choose-worktreeId-or-newWorktree'],
    [{ prompt: 'task', worktreeId: 'missing' }, 'worktree-not-registered'],
  ])('rejects invalid create arguments %# before creating a panel', async (args, error) => {
    await expect(handleCodingAgentMethod(
      'ws',
      'supervisor-1',
      'cate.codingAgent.create',
      args,
    )).resolves.toEqual({ ok: false, error })
    expect(state.app.createTerminal).not.toHaveBeenCalled()
  })

  it("phase17 T-I-097 Pi's coding-agent driver uses this workspace's links and agent mode", async () => {
    // Nothing is loaded for the workspace until the driver asks for it.
    useWorkspaceConfigStore.setState({ workspaces: {} })
    const config = resolveWorkspaceConfig({
      version: 1,
      terminalAgents: { status: { codex: 'on', 'claude-code': 'off' } },
      worktrees: { links: ['node_modules'] },
    })
    const gitWorktreeAdd = vi.fn(async () => undefined)
    vi.stubGlobal('window', {
      electronAPI: {
        workspaceConfigGet: vi.fn(async () => ({ editable: true, config })),
        onWorkspaceConfigChanged: vi.fn(),
        gitWorktreeAdd,
      },
    })
    const actual = await vi.importActual<typeof import('../../stores/useWorktreeActions')>(
      '../../stores/useWorktreeActions',
    )
    createWorktreeForWorkspace.mockImplementation(actual.createWorktreeForWorkspace)
    Object.assign(state.app, {
      upsertWorktree: vi.fn((_ws: string, meta: unknown) => {
        state.app.workspaces[0].worktrees.push(meta)
      }),
      addAdditionalRoot: vi.fn(),
    })
    try {
      const outcome = await handleCodingAgentMethod(
        'ws', 'supervisor-1', 'cate.codingAgent.create',
        { prompt: 'Implement it', newWorktree: 'agent-task' },
      )
      expect(outcome.ok).toBe(true)
      expect(window.electronAPI.workspaceConfigGet).toHaveBeenCalledWith('ws')
      expect(gitWorktreeAdd).toHaveBeenCalledWith(
        '/repo', 'agent-task', '/repo/.cooperate/worktrees/agent-task',
        expect.objectContaining({ symlinkPaths: ['node_modules'] }), 'ws',
      )
      expect(resolveDriverAgentCli).toHaveBeenCalledWith('/repo/.cooperate/worktrees/agent-task', '', {
        fallbackLocator: '/repo',
        hookConfig: { codex: 'on', 'claude-code': 'off' },
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
