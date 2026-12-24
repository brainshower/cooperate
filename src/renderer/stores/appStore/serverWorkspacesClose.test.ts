// @vitest-environment jsdom
// =============================================================================
// Forget this server (Remote Works Like Local REQ-018 AC5): the server's
// workspaces open in this window close, as closing them does, matched by the
// forgotten record's runtime ids or the server's identity; other workspaces stay.
// =============================================================================

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import { closeServerWorkspaces, useAppStore } from './index'
import type { WorkspaceState } from '../../../shared/types'

const server = (id: string, runtimeId: string, serverId?: string) => ({
  id,
  connection: { kind: 'server', runtimeId, host: 'example-server', user: 'e2e', remotePath: '/srv/site', ...(serverId ? { serverId } : {}) },
}) as unknown as WorkspaceState

const local = (id: string) => ({ id, connection: { kind: 'local' } }) as unknown as WorkspaceState

describe('closeServerWorkspaces (T-I-23.4.27, REQ-018 AC5)', () => {
  const removeWorkspace = vi.fn()

  beforeEach(() => {
    removeWorkspace.mockReset()
    useAppStore.setState({
      workspaces: [local('mine'), server('by-runtime', 'srv-a'), server('by-identity', 'srv-b', 'id-1'), server('other', 'srv-c', 'id-2')],
      removeWorkspace,
    })
  })

  it('closes the forgotten server\'s workspaces by runtime id and by identity, as the person closing them does', () => {
    closeServerWorkspaces({ runtimeIds: ['srv-a'], serverId: 'id-1' })
    expect(removeWorkspace.mock.calls).toStrictEqual([['by-runtime', true], ['by-identity', true]])
  })

  it('leaves local workspaces and other servers\' workspaces open; no identity matches only by runtime id', () => {
    closeServerWorkspaces({ runtimeIds: ['srv-x'] })
    expect(removeWorkspace).not.toHaveBeenCalled()
  })
})
