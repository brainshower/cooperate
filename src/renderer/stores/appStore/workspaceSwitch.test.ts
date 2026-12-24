// @vitest-environment jsdom
// =============================================================================
// Tests for workspaceIdAtOffset — the pure next/previous-workspace resolver
// backing the customizable workspace-switch shortcut (issue #456). Ordering
// follows the `workspaces` array (same order the sidebar renders), and stepping
// wraps around both ends.
// =============================================================================
// Test Plan: phase-2-actors-and-ownership §4.2

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { WorkspaceState } from '../../../shared/types'

vi.mock('../../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    setPendingRestore: vi.fn(),
    dispose: vi.fn(),
    disposeWorkspace: vi.fn(),
    getEntry: vi.fn(),
    has: vi.fn(() => false),
  },
}))

import { workspaceIdAtOffset } from './workspaceSlice'
import { useAppStore } from '../appStore'
import { setHumanPanelCreatorActorId } from './panelSlice'

const ws = (id: string) => ({ id })

/** A minimal already-activated local workspace: has a rootPath (so it isn't
 *  swept as an uninitialized row) and a non-canvas panel (so selectWorkspace
 *  skips the from-disk hydration path). */
function localWorkspace(id: string): WorkspaceState {
  return {
    id,
    name: id,
    color: '',
    rootPath: `/tmp/${id}`,
    panels: { [`t-${id}`]: { id: `t-${id}`, type: 'terminal', title: 'Terminal', isDirty: false } },
  } as WorkspaceState
}

describe('switchWorkspaceByOffset (store action)', () => {
  beforeEach(() => {
    useAppStore.setState({
      workspaces: [localWorkspace('a'), localWorkspace('b'), localWorkspace('c')],
      selectedWorkspaceId: 'a',
    })
  })

  it('switches to the next workspace', async () => {
    await useAppStore.getState().switchWorkspaceByOffset(1)
    expect(useAppStore.getState().selectedWorkspaceId).toBe('b')
  })

  it('switches to the previous workspace, wrapping to the last', async () => {
    await useAppStore.getState().switchWorkspaceByOffset(-1)
    expect(useAppStore.getState().selectedWorkspaceId).toBe('c')
  })

  it('skips another window in both directions', async () => {
    const original = window.electronAPI.contextWindowId
    window.electronAPI.contextWindowId = () => 1
    try {
      useAppStore.setState({ workspaces: ['a', 'b', 'c'].map(id => ({
        ...localWorkspace(id), holderWindowId: id === 'b' ? 2 : 1,
      })) })
      await useAppStore.getState().switchWorkspaceByOffset(1)
      expect(useAppStore.getState().selectedWorkspaceId).toBe('c')
      await useAppStore.getState().switchWorkspaceByOffset(-1)
      expect(useAppStore.getState().selectedWorkspaceId).toBe('a')
    } finally {
      window.electronAPI.contextWindowId = original
    }
  })

  it('is a no-op with a single workspace', async () => {
    useAppStore.setState({ workspaces: [localWorkspace('solo')], selectedWorkspaceId: 'solo' })
    await useAppStore.getState().switchWorkspaceByOffset(1)
    expect(useAppStore.getState().selectedWorkspaceId).toBe('solo')
  })
})

describe('panel identity state', () => {
  it('T-U-2.2.16 creatorActorId is immutable after panel creation', () => {
    const workspace = localWorkspace('identity')
    workspace.panels = {
      panel: {
        id: 'panel', type: 'browser', title: 'Docs', isDirty: false,
        owner: null, creatorActorId: 'agent:codex:creator',
      },
    }
    useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspace.id })

    useAppStore.getState().initializePanelCreatorActorId(workspace.id, 'panel', 'agent:codex:attempted-change')
    useAppStore.getState().updatePanelOwner(workspace.id, 'panel', 'agent:codex:owner')
    useAppStore.getState().updatePanelName(workspace.id, 'panel', 'Research')
    expect(useAppStore.getState().workspaces[0]?.panels.panel?.creatorActorId)
      .toBe('agent:codex:creator')
  })

  it('AUX-2.2.18 human-created panels use the persistent human actor id', () => {
    const humanActorId = 'human:123e4567-e89b-12d3-a456-426614174000'
    const workspace = localWorkspace('human-creator')
    useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspace.id })
    setHumanPanelCreatorActorId(humanActorId)

    const panelId = useAppStore.getState().createBrowser(workspace.id)

    expect(useAppStore.getState().workspaces[0]?.panels[panelId]?.creatorActorId)
      .toBe(humanActorId)
    expect(useAppStore.getState().workspaces[0]?.panels[panelId]?.creatorActorId)
      .not.toBe('human:process')
  })

  it('AUX-2.2.19 agent creation replaces the initialized human default', () => {
    const humanActorId = 'human:123e4567-e89b-12d3-a456-426614174000'
    const workspace = localWorkspace('agent-creator')
    useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspace.id })
    setHumanPanelCreatorActorId(humanActorId)

    const panelId = useAppStore.getState().createBrowser(workspace.id)
    useAppStore.getState().initializePanelCreatorActorId(
      workspace.id,
      panelId,
      'agent:codex:creator',
    )

    expect(useAppStore.getState().workspaces[0]?.panels[panelId]?.creatorActorId)
      .toBe('agent:codex:creator')
  })
})

describe(workspaceIdAtOffset, () => {
  const three = [ws('a'), ws('b'), ws('c')]

  it('steps forward to the next workspace', () => {
    expect(workspaceIdAtOffset(three, 'a', 1)).toBe('b')
    expect(workspaceIdAtOffset(three, 'b', 1)).toBe('c')
  })

  it('steps backward to the previous workspace', () => {
    expect(workspaceIdAtOffset(three, 'c', -1)).toBe('b')
    expect(workspaceIdAtOffset(three, 'b', -1)).toBe('a')
  })

  it('wraps forward from the last workspace to the first', () => {
    expect(workspaceIdAtOffset(three, 'c', 1)).toBe('a')
  })

  it('wraps backward from the first workspace to the last', () => {
    expect(workspaceIdAtOffset(three, 'a', -1)).toBe('c')
  })

  it('returns null when there are fewer than two workspaces', () => {
    expect(workspaceIdAtOffset([ws('only')], 'only', 1)).toBeNull()
    expect(workspaceIdAtOffset([], 'missing', 1)).toBeNull()
  })

  it('returns null when the current workspace is not in the list', () => {
    expect(workspaceIdAtOffset(three, 'z', 1)).toBeNull()
  })
})
