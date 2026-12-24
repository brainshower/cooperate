// =============================================================================
// Tests for workspaceRuntime — the single derive that turns a workspace's
// connection record + runtime phase into the canonical runtime status the
// whole UI switches on (editability, lock overlay, sidebar dot).
// =============================================================================

import { describe, expect, it } from 'vitest'
import { workspaceRuntime } from './workspaceRuntime'
import type { RuntimeConnection, RuntimePhase, WorkspaceState } from '../../../shared/types'

function ws(overrides: Partial<WorkspaceState>): WorkspaceState {
  return {
    id: 'w1',
    name: 'Workspace',
    color: '',
    rootPath: '/repo',
    panels: {},
    ...overrides,
  }
}

const wslConn: RuntimeConnection = { kind: 'wsl', runtimeId: 'abc', distro: 'Ubuntu', distroPath: '/repo' }

function remote(phase: RuntimePhase | undefined, error?: string): WorkspaceState {
  return ws({
    rootPath: 'cooperate-runtime://abc/repo',
    connection: wslConn,
    runtime: phase ? { phase, ...(error ? { error } : {}) } : undefined,
  })
}

describe(workspaceRuntime, () => {
  it('treats a workspace with no connection as local + editable', () => {
    expect(workspaceRuntime(ws({}))).toStrictEqual({ status: 'local', editable: true, hasConnection: false })
  })

  it('treats an explicit local connection as local + editable', () => {
    expect(workspaceRuntime(ws({ connection: { kind: 'local' } }))).toMatchObject({ status: 'local', editable: true })
  })

  it('treats undefined input as local', () => {
    expect(workspaceRuntime(undefined).status).toBe('local')
  })

  it('only connected is editable among remote phases', () => {
    expect(workspaceRuntime(remote('connected')).editable).toBe(true)
    for (const p of ['installing', 'connecting', 'disconnected', 'unreachable', 'missing'] as const) {
      expect(workspaceRuntime(remote(p)).editable).toBe(false)
    }
  })

  it('maps each phase through 1:1 and carries hasConnection', () => {
    for (const p of ['installing', 'connecting', 'connected', 'disconnected', 'unreachable', 'missing'] as const) {
      const r = workspaceRuntime(remote(p))
      expect(r.status).toBe(p)
      expect(r.hasConnection).toBe(true)
    }
  })

  it('surfaces the error for failure phases', () => {
    expect(workspaceRuntime(remote('unreachable', 'host down')).error).toBe('host down')
    expect(workspaceRuntime(remote('missing', 'no bundle')).error).toBe('no bundle')
  })

  it('a remote workspace with no phase yet reads as connecting (blocked)', () => {
    const r = workspaceRuntime(remote(undefined))
    expect(r.status).toBe('connecting')
    expect(r.editable).toBe(false)
  })

  it('an initial connect with a phase seed but no stored connection has hasConnection=false', () => {
    // connectRemoteWorkspace seeds runtime.phase before the connection record
    // is persisted; a failure there must still register as remote (not local)
    // and offer "Edit connection" rather than a retry.
    const w = ws({ rootPath: '', runtime: { phase: 'unreachable', error: 'bad host' } })
    const r = workspaceRuntime(w)
    expect(r.status).toBe('unreachable')
    expect(r.editable).toBe(false)
    expect(r.hasConnection).toBe(false)
  })

  // Phase 23 sub-phase 1 (REQ-004, REQ-005, REQ-010): the new states carry what
  // the connection card and the Server section show.
  it('reconnecting carries when it dropped and the next attempt, and blocks the canvas', () => {
    const w = ws({ ...remote('reconnecting'), runtime: { phase: 'reconnecting', droppedAt: 1000, nextAttemptAt: 5000, attempting: false } })
    expect(workspaceRuntime(w)).toMatchObject({ status: 'reconnecting', editable: false, droppedAt: 1000, nextAttemptAt: 5000, attempting: false })
  })

  it('reconnecting while an attempt runs has no next attempt time', () => {
    const w = ws({ ...remote('reconnecting'), runtime: { phase: 'reconnecting', droppedAt: 1000, nextAttemptAt: 5000, attempting: true } })
    const r = workspaceRuntime(w)
    expect(r.attempting).toBe(true)
    expect(r.nextAttemptAt).toBeUndefined()
  })

  it('incompatible and update needed carry their releases and the server info', () => {
    const server = { setUpCopy: false, serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true }
    const incompatible = { serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18', newer: 'computer' as const }
    expect(workspaceRuntime(ws({ ...remote('incompatible'), runtime: { phase: 'incompatible', incompatible, server } })))
      .toMatchObject({ status: 'incompatible', editable: false, incompatible, server })
    const updateNeeded = { side: 'server' as const, localRelease: '0.1.0-dev.18' }
    expect(workspaceRuntime(ws({ ...remote('updateNeeded'), runtime: { phase: 'updateNeeded', updateNeeded } })))
      .toMatchObject({ status: 'updateNeeded', editable: false, updateNeeded })
  })
})
