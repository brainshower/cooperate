// =============================================================================
// Bulk close/remove confirmation — regression tests for the two canonical
// helpers in closePanelWithConfirm.ts:
//
//   • closeAllPanelsWithConfirm runs the dirty-editor + running-terminal gates
//     over ALL of a workspace's panels before appStore.closeAllPanels — a
//     cancel must close nothing.
//   • removeWorkspacesWithConfirm aggregates panels across EVERY listed
//     workspace and runs each gate ONCE (one dialog for the whole batch), then
//     removes the workspaces — previously "Close Workspace" tore panels down
//     unconditionally, skipping the gates entirely.
// =============================================================================

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { PanelState, WorkspaceState } from '../../shared/types'

// ---------------------------------------------------------------------------
// Hoisted fakes (vi.mock factories run before imports). The terminal registry
// fake exposes the panelId→ptyId→workspaceId lookups the running-terminal gate
// performs; dispose/release/disposeWorkspace are inert spies.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  ptyForPanel: new Map<string, string>(),
  wsForPty: new Map<string, string>(),
}))

vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

vi.mock('./terminal/terminalRegistry', () => ({
  terminalRegistry: {
    ptyIdForPanel: (panelId: string) => h.ptyForPanel.get(panelId) ?? null,
    panelIdForPty: (ptyId: string) => {
      for (const [panelId, pty] of h.ptyForPanel) if (pty === ptyId) return panelId
      return null
    },
    workspaceIdForPty: (ptyId: string) => h.wsForPty.get(ptyId),
    dispose: vi.fn(),
    release: vi.fn(),
    releaseForRestore: vi.fn(),
    disposeWorkspace: vi.fn(),
    releaseWorkspace: vi.fn(),
    has: () => false,
    getEntry: () => undefined,
    entries: () => [],
  },
}))

import { useAppStore } from '../stores/appStore'
import { terminalRegistry } from './terminal/terminalRegistry'
import { t } from '../../shared/i18n'
import { useStatusStore } from '../stores/statusStore'
import { releaseWorkspaceDockStore } from './workspace/dockRegistry'
import { closePanelWithConfirm, closeAllPanelsWithConfirm, removeWorkspacesWithConfirm } from './closePanelWithConfirm'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const confirmUnsavedChanges = vi.fn()
const confirmCloseTerminal = vi.fn()

function panel(id: string, type: PanelState['type'], extra: Partial<PanelState> = {}): PanelState {
  return { id, type, title: id, isDirty: false, ...extra } as PanelState
}

function workspace(id: string, panels: PanelState[]): WorkspaceState {
  return {
    id,
    name: `WS ${id}`,
    color: '',
    rootPath: `/tmp/${id}`,
    rootPathError: null,
    isRootPathPending: false,
    worktrees: [],
    panels: Object.fromEntries(panels.map((p) => [p.id, p])),
  } as unknown as WorkspaceState
}

function panelsOf(wsId: string): Record<string, PanelState> {
  return useAppStore.getState().workspaces.find((w) => w.id === wsId)?.panels ?? {}
}

/** Mark a terminal panel's PTY as running a foreground process. */
function markRunning(wsId: string, panelId: string, processName: string): void {
  const ptyId = `pty-${panelId}`
  h.ptyForPanel.set(panelId, ptyId)
  h.wsForPty.set(ptyId, wsId)
  useStatusStore.setState((s) => ({
    workspaces: {
      ...s.workspaces,
      [wsId]: {
        terminals: {
          ...(s.workspaces[wsId]?.terminals ?? {}),
          [ptyId]: {
            activity: { type: 'running', processName },
            agentState: 'notRunning',
            agentName: null,
            agentPresent: false,
            listeningPorts: [],
            cwd: '',
          },
        },
      },
    },
  }))
}

const initialAppState = useAppStore.getState()
let usedWorkspaceIds: string[] = []

function seed(...workspaces: WorkspaceState[]): void {
  usedWorkspaceIds = workspaces.map((w) => w.id)
  useAppStore.setState({ workspaces, selectedWorkspaceId: workspaces[0]?.id } as never)
}

beforeEach(() => {
  for (const id of usedWorkspaceIds) releaseWorkspaceDockStore(id)
  usedWorkspaceIds = []
  useAppStore.setState(initialAppState, true)
  useStatusStore.setState({ workspaces: {} })
  h.ptyForPanel.clear()
  h.wsForPty.clear()
  confirmUnsavedChanges.mockReset()
  confirmCloseTerminal.mockReset()
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    confirmUnsavedChanges,
    confirmCloseTerminal,
    workspaceCreate: vi.fn(async () => ({ ok: true, workspace: {} })),
    workspaceUpdate: vi.fn(async () => ({ ok: true, workspace: {} })),
    workspaceRemove: vi.fn(async () => ({ ok: true })),
    agentDispose: vi.fn(async () => undefined),
  }
})

// ---------------------------------------------------------------------------
// closeAllPanelsWithConfirm
// ---------------------------------------------------------------------------

describe('closeAllPanelsWithConfirm', () => {
  it('dirty editor + cancel → returns false and closes nothing', async () => {
    seed(workspace('ws-a', [
      panel('cv', 'canvas'),
      panel('e1', 'editor', { isDirty: true, title: 'file.ts •', filePath: '/x/file.ts' }),
      panel('t1', 'terminal'),
    ]))
    confirmUnsavedChanges.mockResolvedValue('cancel')

    const before = panelsOf('ws-a')
    const ok = await closeAllPanelsWithConfirm('ws-a')

    expect(ok).toBe(false)
    expect(confirmUnsavedChanges).toHaveBeenCalledTimes(1)
    expect(panelsOf('ws-a')).toStrictEqual(before) // untouched — nothing was closed
  })

  it('dirty editor + discard → panels are closed', async () => {
    seed(workspace('ws-b', [
      panel('e1', 'editor', { isDirty: true, title: 'file.ts •', filePath: '/x/file.ts' }),
      panel('t1', 'terminal'),
    ]))
    confirmUnsavedChanges.mockResolvedValue('discard')

    const ok = await closeAllPanelsWithConfirm('ws-b')

    expect(ok).toBe(true)
    expect(panelsOf('ws-b')['e1']).toBeUndefined()
    expect(panelsOf('ws-b')['t1']).toBeUndefined()
  })

  it('running terminal + cancel → returns false, panels remain; close → closed', async () => {
    seed(workspace('ws-c', [panel('t1', 'terminal'), panel('e1', 'editor')]))
    markRunning('ws-c', 't1', 'vim')
    confirmCloseTerminal.mockResolvedValueOnce('cancel')

    expect(await closeAllPanelsWithConfirm('ws-c')).toBe(false)
    expect(confirmCloseTerminal).toHaveBeenCalledWith({ count: 1, processName: 'vim' })
    expect(panelsOf('ws-c')['t1']).toBeDefined()
    expect(panelsOf('ws-c')['e1']).toBeDefined()

    confirmCloseTerminal.mockResolvedValueOnce('close')
    expect(await closeAllPanelsWithConfirm('ws-c')).toBe(true)
    expect(panelsOf('ws-c')['t1']).toBeUndefined()
    expect(panelsOf('ws-c')['e1']).toBeUndefined()
  })

  it('clean panels → closes without showing any dialog', async () => {
    seed(workspace('ws-d', [panel('e1', 'editor'), panel('t1', 'terminal')]))

    const ok = await closeAllPanelsWithConfirm('ws-d')

    expect(ok).toBe(true)
    expect(confirmUnsavedChanges).not.toHaveBeenCalled()
    expect(confirmCloseTerminal).not.toHaveBeenCalled()
    expect(panelsOf('ws-d')['e1']).toBeUndefined()
    expect(panelsOf('ws-d')['t1']).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// removeWorkspacesWithConfirm
// ---------------------------------------------------------------------------

describe('removeWorkspacesWithConfirm', () => {
  it('aggregates dirty editors across ALL workspaces into ONE dialog; cancel keeps both', async () => {
    seed(
      workspace('ws-1', [panel('e1', 'editor', { isDirty: true, title: 'a.ts •', filePath: '/x/a.ts' })]),
      workspace('ws-2', [panel('e2', 'editor', { isDirty: true, title: 'b.ts •', filePath: '/x/b.ts' })]),
    )
    confirmUnsavedChanges.mockResolvedValue('cancel')

    const ok = await removeWorkspacesWithConfirm(['ws-1', 'ws-2'])

    expect(ok).toBe(false)
    // ONE aggregate dialog covering both workspaces' dirty editors.
    expect(confirmUnsavedChanges).toHaveBeenCalledTimes(1)
    expect(confirmUnsavedChanges).toHaveBeenCalledWith(
      expect.objectContaining({ multiple: true, fileCount: 2 }),
    )
    // Main words the sentence from the count; it still reads "2 files".
    expect(t('main:dialogs.unsaved.messageFileCount', { count: 2 })).toBe('Do you want to save the changes you made to 2 files?')
    // Both workspaces (and their panels) remain.
    const ids = useAppStore.getState().workspaces.map((w) => w.id)
    expect(ids).toContain('ws-1')
    expect(ids).toContain('ws-2')
    expect(panelsOf('ws-1')['e1']).toBeDefined()
    expect(panelsOf('ws-2')['e2']).toBeDefined()
  })

  it('confirm → both workspaces are removed', async () => {
    seed(
      workspace('ws-1', [panel('e1', 'editor', { isDirty: true, title: 'a.ts •', filePath: '/x/a.ts' })]),
      workspace('ws-2', [panel('e2', 'editor', { isDirty: true, title: 'b.ts •', filePath: '/x/b.ts' })]),
    )
    confirmUnsavedChanges.mockResolvedValue('discard')

    const ok = await removeWorkspacesWithConfirm(['ws-1', 'ws-2'])

    expect(ok).toBe(true)
    expect(confirmUnsavedChanges).toHaveBeenCalledTimes(1)
    const ids = useAppStore.getState().workspaces.map((w) => w.id)
    expect(ids).not.toContain('ws-1')
    expect(ids).not.toContain('ws-2')
  })

  it('runs the running-terminal gate once for the whole batch', async () => {
    seed(
      workspace('ws-1', [panel('t1', 'terminal')]),
      workspace('ws-2', [panel('t2', 'terminal')]),
    )
    markRunning('ws-1', 't1', 'vim')
    markRunning('ws-2', 't2', 'npm')
    confirmCloseTerminal.mockResolvedValue('close')

    const ok = await removeWorkspacesWithConfirm(['ws-1', 'ws-2'])

    expect(ok).toBe(true)
    expect(confirmCloseTerminal).toHaveBeenCalledTimes(1)
    expect(confirmCloseTerminal).toHaveBeenCalledWith({ count: 2, processName: null })
    const ids = useAppStore.getState().workspaces.map((w) => w.id)
    expect(ids).not.toContain('ws-1')
    expect(ids).not.toContain('ws-2')
  })
})

// Always-On Server REQ-006 AC8 (Matt, 2026-12-08): closing a joined workspace
// on this computer only disconnects, as quitting does.
describe('T-U-23.2.31 closing a joined workspace only disconnects', () => {
  const joinedOnly = (...ids: string[]) => {
    ;(window.electronAPI as unknown as Record<string, unknown>).serveJoinedServer =
      vi.fn(async (id: string) => ids.includes(id) ? { server: 'home-mac' } : null)
  }
  beforeEach(() => { for (const fn of Object.values(terminalRegistry)) if (vi.isMockFunction(fn)) fn.mockClear() })

  it('a joined workspace\'s running terminals are not asked about and keep running; a local one in the same close is asked about and stopped', async () => {
    seed(
      workspace('ws-joined', [panel('tj', 'terminal')]),
      workspace('ws-local', [panel('tl', 'terminal')]),
    )
    markRunning('ws-joined', 'tj', 'npm')
    markRunning('ws-local', 'tl', 'vim')
    joinedOnly('ws-joined')
    confirmCloseTerminal.mockResolvedValue('close')

    expect(await removeWorkspacesWithConfirm(['ws-joined', 'ws-local'])).toBe(true)

    // One confirm, for the local terminal only.
    expect(confirmCloseTerminal).toHaveBeenCalledTimes(1)
    expect(confirmCloseTerminal).toHaveBeenCalledWith({ count: 1, processName: 'vim' })
    // The joined workspace's terminals are let go, never stopped; the local one's are stopped.
    expect(terminalRegistry.releaseWorkspace).toHaveBeenCalledWith('ws-joined')
    expect(terminalRegistry.disposeWorkspace).not.toHaveBeenCalledWith('ws-joined')
    expect(terminalRegistry.dispose).not.toHaveBeenCalledWith('tj')
    expect(terminalRegistry.disposeWorkspace).toHaveBeenCalledWith('ws-local')
    expect(terminalRegistry.dispose).toHaveBeenCalledWith('tl')
    expect(useAppStore.getState().workspaces.map((w) => w.id)).not.toContain('ws-joined')
  })

  it('closing only a joined workspace shows no terminal confirm at all', async () => {
    seed(workspace('ws-joined', [panel('tj', 'terminal')]))
    markRunning('ws-joined', 'tj', 'npm')
    joinedOnly('ws-joined')
    expect(await removeWorkspacesWithConfirm(['ws-joined'])).toBe(true)
    expect(confirmCloseTerminal).not.toHaveBeenCalled()
    expect(terminalRegistry.dispose).not.toHaveBeenCalled()
  })

  it('a workspace whose join recorded the server is left even while the server can\'t be reached, and by any caller of removeWorkspace', async () => {
    const joinedWs = (id: string) => ({ ...workspace(id, [panel(`t-${id}`, 'terminal')]), connection: { kind: 'server', runtimeId: 'srv_x', host: 'home-mac', user: '', remotePath: '/w', serverId: 'srv-id' } }) as WorkspaceState
    seed(joinedWs('ws-away'), joinedWs('ws-dup'))
    markRunning('ws-away', 't-ws-away', 'npm')
    joinedOnly() // main has no live join for it now (asleep, reconnecting)
    expect(await removeWorkspacesWithConfirm(['ws-away'])).toBe(true)
    expect(confirmCloseTerminal).not.toHaveBeenCalled()
    expect(terminalRegistry.releaseWorkspace).toHaveBeenCalledWith('ws-away')
    // A caller that removes it directly (a duplicate of the same server closed after a Connect).
    useAppStore.getState().removeWorkspace('ws-dup')
    expect(terminalRegistry.releaseWorkspace).toHaveBeenCalledWith('ws-dup')
    expect(terminalRegistry.disposeWorkspace).not.toHaveBeenCalled()
    expect(terminalRegistry.dispose).not.toHaveBeenCalled()
  })

  it('closing a joined workspace\'s terminal panel still asks, and stops its terminal after the confirm', async () => {
    seed(workspace('ws-joined', [panel('tj', 'terminal'), panel('ed', 'editor')]))
    markRunning('ws-joined', 'tj', 'npm')
    joinedOnly('ws-joined')
    confirmCloseTerminal.mockResolvedValue('close')
    expect(await closePanelWithConfirm('ws-joined', 'tj')).toBe(true)
    expect(confirmCloseTerminal).toHaveBeenCalledTimes(1)
    expect(terminalRegistry.dispose).toHaveBeenCalledWith('tj')
  })
})

it('revalidates agent ownership after confirmation before removing a panel', async () => {
  const ws = workspace('ws-revalidate', [panel('dirty', 'editor', { isDirty: true })])
  useAppStore.setState({ workspaces: [ws] })
  const validateClose = vi.fn(async () => false)
  confirmUnsavedChanges.mockResolvedValue('discard')
  expect(await closePanelWithConfirm(ws.id, 'dirty', { actor: 'agent', validateClose })).toBe(false)
  expect(validateClose).toHaveBeenCalledWith(['dirty'])
  expect(useAppStore.getState().workspaces[0].panels.dirty).toBeDefined()
})

// ---------------------------------------------------------------------------
// Artifacts REQ-030.1 (T-U-061): a viewer with unsent changes asks before its
// panel, all panels or its workspace close. The dialog itself is
// UnsentChangesDialog.test.tsx's; here the question is answered directly.
// ---------------------------------------------------------------------------

describe('artifact viewers with unsent changes', () => {
  const unsentViewer = (panelId: string) => ({ panelId, label: panelId, send: vi.fn(async () => null), discard: vi.fn() })
  /** Answers each question as it is asked; resolves how many were asked. */
  async function answering(answers: boolean[], run: () => Promise<boolean>): Promise<{ result: boolean; asked: string[][] }> {
    const { useUnsentChanges } = await import('../artifacts/unsentChanges')
    const asked: string[][] = []
    const off = useUnsentChanges.subscribe(state => {
      if (!state.prompt) return
      asked.push(state.prompt.viewers.map(viewer => viewer.panelId))
      const { resolve } = state.prompt
      queueMicrotask(() => resolve(answers.shift() ?? false))
    })
    try { return { result: await run(), asked } } finally { off() }
  }
  beforeEach(async () => {
    const { useUnsentChanges } = await import('../artifacts/unsentChanges')
    useUnsentChanges.setState({ viewers: {}, prompt: null })
  })

  it('T-U-061: closing the panel asks; Cancel keeps it, and going on closes it', async () => {
    const { setUnsentViewer } = await import('../artifacts/unsentChanges')
    seed(workspace('art-one', [panel('viewer', 'artifact'), panel('other', 'artifact')]))
    setUnsentViewer('viewer', unsentViewer('viewer'))
    const cancelled = await answering([false], () => closePanelWithConfirm('art-one', 'viewer'))
    expect(cancelled).toStrictEqual({ result: false, asked: [['viewer']] })
    expect(panelsOf('art-one')['viewer']).toBeDefined()
    const closed = await answering([true], () => closePanelWithConfirm('art-one', 'viewer'))
    expect(closed).toStrictEqual({ result: true, asked: [['viewer']] })
    expect(panelsOf('art-one')['viewer']).toBeUndefined()
    // A viewer without unsent changes closes without a question.
    expect(await answering([], () => closePanelWithConfirm('art-one', 'other'))).toStrictEqual({ result: true, asked: [] })
  })

  it('T-U-061: closing all panels asks once per viewer, and one Cancel closes nothing', async () => {
    const { setUnsentViewer } = await import('../artifacts/unsentChanges')
    seed(workspace('art-all', [panel('a', 'artifact'), panel('e', 'editor'), panel('b', 'artifact')]))
    setUnsentViewer('a', unsentViewer('a')); setUnsentViewer('b', unsentViewer('b'))
    const cancelled = await answering([true, false], () => closeAllPanelsWithConfirm('art-all'))
    expect(cancelled).toStrictEqual({ result: false, asked: [['a'], ['b']] })
    expect(Object.keys(panelsOf('art-all')).sort()).toStrictEqual(['a', 'b', 'e'])
  })

  it('T-U-061: closing a canvas whose viewer has unsent changes asks; Cancel keeps the canvas and the viewer, going on closes both', async () => {
    const { setUnsentViewer } = await import('../artifacts/unsentChanges')
    const { getOrCreateCanvasStoreForPanel } = await import('../stores/canvasStore')
    seed(workspace('art-canvas', [panel('canvas-a', 'canvas'), panel('canvas-b', 'canvas'), panel('viewer', 'artifact'), panel('quiet', 'artifact')]))
    getOrCreateCanvasStoreForPanel('canvas-a').getState().addNode('viewer', 'artifact', { x: 0, y: 0 })
    getOrCreateCanvasStoreForPanel('canvas-a').getState().addNode('quiet', 'artifact', { x: 900, y: 0 })
    setUnsentViewer('viewer', unsentViewer('viewer'))
    const confirmCloseCanvas = vi.fn(async () => 'delete')
    ;(window.electronAPI as unknown as Record<string, unknown>).confirmCloseCanvas = confirmCloseCanvas
    const cancelled = await answering([false], () => closePanelWithConfirm('art-canvas', 'canvas-a', { deleteCanvas: true }))
    expect(cancelled).toStrictEqual({ result: false, asked: [['viewer']] })
    expect(Object.keys(panelsOf('art-canvas')).sort()).toStrictEqual(['canvas-a', 'canvas-b', 'quiet', 'viewer'])
    const closed = await answering([true], () => closePanelWithConfirm('art-canvas', 'canvas-a', { deleteCanvas: true }))
    expect(closed).toStrictEqual({ result: true, asked: [['viewer']] })
    expect(Object.keys(panelsOf('art-canvas'))).toStrictEqual(['canvas-b'])
  })

  it('T-U-061: moving a canvas\'s panels to another canvas closes no viewer, so nothing is asked', async () => {
    const { setUnsentViewer } = await import('../artifacts/unsentChanges')
    const { getOrCreateCanvasStoreForPanel } = await import('../stores/canvasStore')
    seed(workspace('art-move', [panel('canvas-a', 'canvas'), panel('canvas-b', 'canvas'), panel('viewer', 'artifact')]))
    getOrCreateCanvasStoreForPanel('canvas-a').getState().addNode('viewer', 'artifact', { x: 0, y: 0 })
    setUnsentViewer('viewer', unsentViewer('viewer'))
    ;(window.electronAPI as unknown as Record<string, unknown>).confirmCloseCanvas = vi.fn(async () => 'move')
    expect(await answering([], () => closePanelWithConfirm('art-move', 'canvas-a', { deleteCanvas: true }))).toStrictEqual({ result: true, asked: [] })
    expect(panelsOf('art-move')['viewer']).toBeDefined()
  })

  it('T-U-061: closing a workspace asks about its viewers first; Cancel keeps the workspace', async () => {
    const { setUnsentViewer } = await import('../artifacts/unsentChanges')
    seed(workspace('art-ws', [panel('viewer', 'artifact')]), workspace('art-ws-2', [panel('plain', 'artifact')]))
    setUnsentViewer('viewer', unsentViewer('viewer'))
    const cancelled = await answering([false], () => removeWorkspacesWithConfirm(['art-ws', 'art-ws-2']))
    expect(cancelled).toStrictEqual({ result: false, asked: [['viewer']] })
    expect(useAppStore.getState().workspaces.map(item => item.id)).toStrictEqual(expect.arrayContaining(['art-ws', 'art-ws-2']))
  })
})
