// Remote Connection — selecting or restoring a remote workspace shows the state
// main holds — Phase 23, sub-phase 1 (REQ-002 AC3)
// Test Plan: remote-connection §4.1.2
// The window asks main with `origin: 'restore'`; main (RuntimeManager.reassertHeldStatus,
// connection.test.ts) answers a held stop or reconnecting state without probing.

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { dispose: vi.fn(), disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false) },
}))

const runtimeEnsure = vi.fn(async () => ({ ok: false, error: 'not set up' }))

beforeEach(() => {
  runtimeEnsure.mockClear()
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    workspaceCreate: vi.fn(async (input: { id?: string; name?: string; rootPath?: string }) => ({
      ok: true, workspace: { id: input.id ?? 'gen', name: input.name ?? 'Workspace', color: '', rootPath: input.rootPath ?? '' },
    })),
    workspaceUpdate: vi.fn(async (id: string) => ({ ok: true, workspace: { id, name: 'Workspace', color: '', rootPath: '' } })),
    workspaceRemove: vi.fn(async () => ({ ok: true })),
    runtimeEnsure,
  }
})

import { useAppStore } from './index'

describe('REQ-002 selecting a remote workspace', () => {
  it('T-U-23.1.06 a remote workspace that is not the first one asks main for its held state, never a fresh probe', async () => {
    useAppStore.getState().addWorkspace('Local', '/tmp/local-ws', 'ws-local')
    const connection = { kind: 'server', runtimeId: 'srv_held', host: 'mbp', user: 'u', remotePath: '/p/held' }
    useAppStore.setState((s) => ({
      workspaces: [...s.workspaces, { id: 'ws-remote', name: 'mbp', color: '', rootPath: 'cooperate-runtime://srv_held/p/held', panels: {}, connection } as never],
    }))
    await useAppStore.getState().selectWorkspace('ws-remote').catch(() => { /* restore past the ensure is not under test */ })
    expect(runtimeEnsure).toHaveBeenCalledWith(connection, { origin: 'restore' })
    expect(runtimeEnsure).not.toHaveBeenCalledWith(connection)
  })
})
