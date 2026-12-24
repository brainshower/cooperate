// @vitest-environment jsdom
// T-U-23.2.05, T-U-23.2.06 (the window's side) — Always-On Server REQ-004 AC2–AC5.
// A joined workspace records its server's identity and the address that worked
// from the connected status; a Connect from the form that reaches the same server
// and folder by another address shows the open workspace (with that address added)
// instead of a second one; one that reaches another server stays its own.
// Test Plan: always-on-server §4.1.4

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../../lib/workspace/sessionSaveNow', () => ({ requestSessionSaveNow: vi.fn() }))

import { useAppStore } from '../appStore'
import { useWorkspaceTrustStore } from '../workspaceTrustStore'
import type { RuntimeConnection, RuntimeStatusEvent } from '../../../shared/types'

const HOME = { host: '192.168.1.20', user: 'fixture-user' }
const TAILNET = { host: 'home-mac.tailnet', user: 'fixture-user' }
const existing: RuntimeConnection = { kind: 'server', runtimeId: 'srv_home', host: HOME.host, user: HOME.user, remotePath: '/fixture/local-account/work' }

let ensureAnswer: (connection: RuntimeConnection) => RuntimeStatusEvent

function connected(runtimeId: string, serverId: string, address: { host: string; user: string }): RuntimeStatusEvent {
  return {
    runtimeId, phase: 'connected',
    server: { setUpCopy: false, localRelease: '1.0.0', processorsMatch: false, canSupply: false, joined: true, serverId, serverFolder: '/fixture/local-account/work', address },
  }
}

beforeEach(() => {
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    runtimeConnect: vi.fn(async (spec: { host: string; user: string; remotePath: string }) => {
      const runtimeId = spec.host === TAILNET.host ? 'srv_tail' : 'srv_other'
      const connection = { kind: 'server', runtimeId, host: spec.host, user: spec.user, remotePath: spec.remotePath }
      return { ok: true, runtimeId, rootPath: `cooperate-runtime://${runtimeId}${spec.remotePath}`, connection }
    }),
    workspaceUpdate: vi.fn(async (id: string, changes: Record<string, unknown>) => {
      const ws = useAppStore.getState().workspaces.find(w => w.id === id)
      return { ok: true, workspace: { id, name: ws?.name ?? '', color: '', rootPath: ws?.rootPath ?? '', ...changes } }
    }),
    workspaceRemove: vi.fn(async () => true),
    runtimeEnsure: vi.fn(async (connection: RuntimeConnection) => {
      // Main's connected status reaches the window before the probe's answer.
      useAppStore.getState().applyRuntimeStatus(
        useAppStore.getState().workspaces.find(w => w.connection && 'runtimeId' in w.connection && w.connection.runtimeId === (connection as { runtimeId: string }).runtimeId)!.id,
        ensureAnswer(connection),
      )
      return { ok: true }
    }),
  }
  useWorkspaceTrustStore.setState({ requestTrust: () => Promise.resolve(true) })
  useAppStore.setState({
    workspaces: [
      { id: 'ws-home', name: 'fixture-user@192.168.1.20', color: '', rootPath: 'cooperate-runtime://srv_home/fixture/local-account/work', connection: existing, panels: {} } as never,
      { id: 'ws-new', name: 'Workspace', color: '', rootPath: '', panels: {} } as never,
    ],
    selectedWorkspaceId: 'ws-new',
  })
})

const workspace = (id: string) => useAppStore.getState().workspaces.find(w => w.id === id)

describe('T-U-23.2.05 the window keeps one workspace per server identity and folder', () => {
  it('an old address-keyed workspace records the identity and the address that worked on its join (AC5)', async () => {
    useAppStore.getState().applyRuntimeStatus('ws-home', connected('srv_home', 'id-home', HOME))
    await vi.waitFor(() => expect(workspace('ws-home')?.connection).toMatchObject({ serverId: 'id-home', serverFolder: '/fixture/local-account/work', addresses: [HOME] }))
    expect(window.electronAPI.workspaceUpdate).toHaveBeenCalledWith('ws-home', { connection: expect.objectContaining({ serverId: 'id-home', runtimeId: 'srv_home' }) })
  })

  it('a status from another runtime id, or not connected, records nothing', () => {
    useAppStore.getState().applyRuntimeStatus('ws-home', connected('srv_else', 'id-home', HOME))
    useAppStore.getState().applyRuntimeStatus('ws-home', { ...connected('srv_home', 'id-home', HOME), phase: 'reconnecting' })
    expect(workspace('ws-home')?.connection).not.toHaveProperty('serverId')
    expect(window.electronAPI.workspaceUpdate).not.toHaveBeenCalled()
  })

  it('Connect by a second address to the same server and folder shows the open workspace, which gains the address first (AC2, AC3)', async () => {
    useAppStore.getState().applyRuntimeStatus('ws-home', connected('srv_home', 'id-home', HOME))
    await vi.waitFor(() => expect(workspace('ws-home')?.connection).toHaveProperty('serverId', 'id-home'))
    ensureAnswer = c => connected((c as { runtimeId: string }).runtimeId, 'id-home', TAILNET)
    const ok = await useAppStore.getState().connectRemoteWorkspace('ws-new', { kind: 'server', host: TAILNET.host, user: TAILNET.user, remotePath: '/fixture/local-account/work' })
    expect(ok).toBe(true)
    expect(useAppStore.getState().workspaces.map(w => w.id)).toStrictEqual(['ws-home'])
    expect(useAppStore.getState().selectedWorkspaceId).toBe('ws-home')
    expect(workspace('ws-home')?.connection).toMatchObject({ runtimeId: 'srv_home', host: HOME.host, addresses: [TAILNET, HOME] })
  })

  it('the same address and folder reaching another server stays a workspace of its own (AC4)', async () => {
    useAppStore.getState().applyRuntimeStatus('ws-home', connected('srv_home', 'id-home', HOME))
    await vi.waitFor(() => expect(workspace('ws-home')?.connection).toHaveProperty('serverId', 'id-home'))
    ensureAnswer = c => connected((c as { runtimeId: string }).runtimeId, 'id-office', { host: '10.0.0.5', user: 'fixture-user' })
    await useAppStore.getState().connectRemoteWorkspace('ws-new', { kind: 'server', host: '10.0.0.5', user: 'fixture-user', remotePath: '/fixture/local-account/work' })
    expect(useAppStore.getState().workspaces.map(w => w.id).sort()).toStrictEqual(['ws-home', 'ws-new'])
    expect(workspace('ws-home')?.connection).not.toHaveProperty('addresses', expect.arrayContaining([{ host: '10.0.0.5', user: 'fixture-user' }]))
  })
})
