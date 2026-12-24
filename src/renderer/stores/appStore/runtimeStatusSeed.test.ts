// @vitest-environment jsdom
// Remote connection — a window opened later shows the right state — Phase: 23, sub-phase 1 (REQ-002)
// Test Plan: remote-connection §4.1.2

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStatusEvent, WorkspaceState } from '../../../shared/types'

vi.mock('../../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { setPendingRestore: vi.fn(), dispose: vi.fn(), disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false) },
}))

import { setupRuntimeStatusSync, useAppStore } from './index'

type Listener = (event: RuntimeStatusEvent) => void

interface Bridge {
  listener: Listener | null
  order: string[]
  resolveSnapshot: (events: RuntimeStatusEvent[]) => void
}

function installBridge(): Bridge {
  const bridge: Bridge = { listener: null, order: [], resolveSnapshot: () => {} }
  const snapshot = new Promise<RuntimeStatusEvent[]>((resolve) => { bridge.resolveSnapshot = resolve })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onRuntimeStatus: (cb: Listener) => { bridge.order.push('subscribe'); bridge.listener = cb; return () => { bridge.listener = null } },
    runtimeLocalStatus: async () => ({ phase: 'connected' }),
    runtimeStatusSnapshot: () => { bridge.order.push('snapshot'); return snapshot },
  }
  return bridge
}

function remoteWorkspace(id: string, runtimeId: string, phase?: RuntimeStatusEvent['phase']): WorkspaceState {
  return {
    id,
    name: id,
    color: '',
    rootPath: `/p/${id}`,
    panels: {},
    connection: { kind: 'server', runtimeId, host: 'mbp', user: 'u', remotePath: `/p/${id}` },
    ...(phase ? { runtime: { phase } } : {}),
  } as unknown as WorkspaceState
}

const flush = () => new Promise((r) => setTimeout(r, 0))
let stop: (() => void) | null = null

beforeEach(() => { useAppStore.setState({ workspaces: [], localRuntimePhase: null }) })
afterEach(() => { stop?.(); stop = null })

describe('runtimeStatusSeed (REQ-002)', () => {
  it('T-U-23.1.06 the window subscribes first, then seeds its remote workspaces from main\'s snapshot', async () => {
    const bridge = installBridge()
    useAppStore.setState({ workspaces: [remoteWorkspace('w1', 'srv_a')] })
    stop = setupRuntimeStatusSync()
    expect(bridge.order).toStrictEqual(['subscribe', 'snapshot'])
    bridge.resolveSnapshot([{ runtimeId: 'srv_a', phase: 'reconnecting', seq: 4, droppedAt: 1000, nextAttemptAt: 9000, attempting: false }])
    await flush()
    expect(useAppStore.getState().workspaces[0].runtime).toMatchObject({ phase: 'reconnecting', droppedAt: 1000, nextAttemptAt: 9000 })
  })

  it('T-U-23.1.06 an event that arrives between subscribing and the snapshot wins over the older snapshot value', async () => {
    const bridge = installBridge()
    useAppStore.setState({ workspaces: [remoteWorkspace('w1', 'srv_a')] })
    stop = setupRuntimeStatusSync()
    bridge.listener!({ runtimeId: 'srv_a', phase: 'connected', seq: 7 })
    bridge.resolveSnapshot([{ runtimeId: 'srv_a', phase: 'reconnecting', seq: 5, droppedAt: 1000 }])
    await flush()
    expect(useAppStore.getState().workspaces[0].runtime?.phase).toBe('connected')
  })

  it('T-U-23.1.06 a workspace merged in later with a connection and no phase gets the status already heard', async () => {
    const bridge = installBridge()
    stop = setupRuntimeStatusSync()
    bridge.resolveSnapshot([{ runtimeId: 'srv_b', phase: 'incompatible', seq: 2, incompatible: { serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18', newer: 'computer' } }])
    await flush()
    useAppStore.setState({ workspaces: [remoteWorkspace('w2', 'srv_b')] })
    expect(useAppStore.getState().workspaces[0].runtime).toMatchObject({ phase: 'incompatible', incompatible: { newer: 'computer' } })
  })

  it('T-U-23.1.06 a workspace that already has a phase is not taken back by the seed; a status for another runtime touches nothing', async () => {
    const bridge = installBridge()
    useAppStore.setState({ workspaces: [remoteWorkspace('w1', 'srv_a', 'connected')] })
    stop = setupRuntimeStatusSync()
    bridge.listener!({ runtimeId: 'srv_other', phase: 'unreachable', seq: 1 })
    bridge.resolveSnapshot([])
    await flush()
    useAppStore.setState({ workspaces: [...useAppStore.getState().workspaces] })
    expect(useAppStore.getState().workspaces[0].runtime?.phase).toBe('connected')
  })

  it('T-U-23.1.06 a failing snapshot read leaves live events working', async () => {
    const bridge = installBridge()
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.runtimeStatusSnapshot = () => Promise.reject(new Error('gone'))
    useAppStore.setState({ workspaces: [remoteWorkspace('w1', 'srv_a')] })
    stop = setupRuntimeStatusSync()
    await flush()
    bridge.listener!({ runtimeId: 'srv_a', phase: 'connected', seq: 1 })
    expect(useAppStore.getState().workspaces[0].runtime?.phase).toBe('connected')
  })
})
