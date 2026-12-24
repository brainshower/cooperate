// Test Plan: phase-2-actors-and-ownership §4.5
import { beforeEach, describe, expect, vi, it } from 'vitest'
import { createProcessCapability } from './process'

const ptySpawn = vi.hoisted(() => vi.fn())
vi.mock(import('node-pty'), () => ({ spawn: ptySpawn }))

describe('process agent hook preparation', () => {
  beforeEach(() => {
    ptySpawn.mockReset()
    ptySpawn.mockReturnValue({
      pid: 123,
      onData: vi.fn(),
      onExit: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
    })
  })

  it('passes the base workspace cwd through to hook preparation', async () => {
    const prepareWorkspace = vi.fn().mockResolvedValue(undefined)
    const processCapability = createProcessCapability({
      resolveShell: () => ({ path: '/bin/sh', args: [] }),
      getEnv: () => ({ PATH: '/usr/bin:/bin' }),
      hooks: {
        envForPty: async (_ptyId, env) => env,
        prepareWorkspace,
      },
    })

    const handle = await processCapability.create(
      {
        id: 'pty-hooks-worktree',
        cols: 80,
        rows: 24,
        cwd: '/repo/worktree',
        shell: '/bin/sh',
        agentHooks: true,
        agentHookConfig: { codex: 'on' },
        workspaceBaseCwd: '/repo/base',
      },
      () => {},
      () => {},
    )

    expect(prepareWorkspace).toHaveBeenCalledWith(
      '/repo/worktree',
      { codex: 'on' },
      '/repo/base',
    )
    processCapability.kill(handle.id)
  })

  it('spawns an exact trusted command instead of interpolating it through a shell', async () => {
    const processCapability = createProcessCapability({
      resolveShell: () => ({ path: '/bin/sh', args: ['-l'] }),
      getEnv: () => ({ PATH: '/usr/bin:/bin' }),
    })

    const handle = await processCapability.create(
      {
        id: 'pty-codex',
        cols: 80,
        rows: 24,
        cwd: '/repo/worktree',
        command: {
          executable: 'codex',
          args: ['Fix it; touch /tmp/not-shell-syntax'],
        },
      },
      () => {},
      () => {},
    )

    expect(ptySpawn).toHaveBeenCalledWith(
      'codex',
      ['Fix it; touch /tmp/not-shell-syntax'],
      expect.objectContaining({ cwd: '/repo/worktree' }),
    )
    expect(handle.shell).toBe('codex')
    processCapability.kill(handle.id)
  })

  it('AUX-2.5.03 escalates a terminated PTY process group from SIGTERM to SIGKILL', async () => {
    if (process.platform === 'win32') return
    vi.useFakeTimers()
    const processKill = vi.spyOn(process, 'kill').mockReturnValue(true)
    try {
      const processCapability = createProcessCapability({
        resolveShell: () => ({ path: '/bin/sh', args: [] }),
        getEnv: () => ({ PATH: '/usr/bin:/bin' }),
      })
      const handle = await processCapability.create(
        { id: 'pty-graceful-kill', cols: 80, rows: 24, cwd: '/repo/worktree' },
        () => {},
        () => {},
      )

      processCapability.kill(handle.id)

      expect(processKill).toHaveBeenCalledWith(-123, 'SIGTERM')
      expect(processKill).not.toHaveBeenCalledWith(-123, 'SIGKILL')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(processKill).toHaveBeenCalledWith(-123, 'SIGKILL')
    } finally {
      processKill.mockRestore()
      vi.useRealTimers()
    }
  })
})
