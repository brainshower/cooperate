import { describe, it, expect, beforeEach, vi } from 'vitest'

const removePanelRecord = vi.fn()
const releaseCanvasStoreForPanel = vi.fn()
const release = vi.fn()
const dispose = vi.fn()
const canvasNodes: Record<string, { id: string; dockLayout: { type: 'tabs'; id: string; panelIds: string[]; activeIndex: number } }> = {}
// Per-id panel types resolved by the child agent-dispose lookup.
const panelTypes: Record<string, string> = {}

vi.mock('../../stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      removePanelRecord,
      workspaces: [
        {
          id: 'ws-1',
          panels: Object.fromEntries(
            Object.entries(panelTypes).map(([id, type]) => [id, { id, type }]),
          ),
        },
      ],
    }),
  },
}))

vi.mock('../../stores/canvasStore', () => ({
  getOrCreateCanvasStoreForPanel: () => ({ getState: () => ({ nodes: canvasNodes }) }),
  peekCanvasStoreForPanel: () => ({ getState: () => ({
    nodes: canvasNodes,
    zoomLevel: 1,
    viewportOffset: { x: 0, y: 0 },
  }) }),
  releaseCanvasStoreForPanel: (id: string) => releaseCanvasStoreForPanel(id),
}))

// Force the persisted node dock layout path (no live mini-dock layout).
vi.mock('../workspace/canvasAccess', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../workspace/canvasAccess')>()),
  getNodeDockLayout: () => null,
}))

vi.mock('../terminal/terminalRegistry', () => ({
  terminalRegistry: {
    release: (id: string) => release(id),
    dispose: (id: string) => dispose(id),
  },
}))

import { removePanelFromWindow } from './removePanelFromWindow'
import { releasePanelChatsToSidebar, useChatsStore } from '../../stores/chatsStore'
import { releaseViewerChanges, setViewerChanges, useViewerChanges } from '../../artifacts/viewerChanges'
import { setUnsentViewer, useUnsentChanges } from '../../artifacts/unsentChanges'

function setCanvasNodes(children: string[]) {
  for (const k of Object.keys(canvasNodes)) delete canvasNodes[k]
  children.forEach((panelId, i) => {
    canvasNodes[`n${i}`] = {
      id: `n${i}`,
      dockLayout: { type: 'tabs', id: `s${i}`, panelIds: [panelId], activeIndex: 0 },
    }
  })
}

function setPanelTypes(types: Record<string, string>) {
  for (const k of Object.keys(panelTypes)) delete panelTypes[k]
  Object.assign(panelTypes, types)
}

describe(removePanelFromWindow, () => {
  it('saves a newly learned session file before ending a recently started ordinary chat', async () => {
    const agentDispose = vi.fn(async () => {})
    Object.assign(globalThis, { window: { electronAPI: { agentDispose, agentGetState: vi.fn(async () => ({ sessionFile: '/new-session.jsonl' })), projectChatsSave: vi.fn(async () => {}) } } })
    useChatsStore.setState({ loadedRoots: { '/repo': true }, chatsByRoot: { '/repo': [{ id: 'fresh', title: 'Fresh', hostPanelId: 'physical', createdAt: 1, updatedAt: 1 }] } })
    releasePanelChatsToSidebar('/repo', ['physical'])
    await Promise.resolve()
    await Promise.resolve()
    expect(useChatsStore.getState().getChat('/repo', 'fresh')?.sessionFile).toBe('/new-session.jsonl')
    expect(agentDispose).toHaveBeenCalledWith('cate-direct:fresh')
    useChatsStore.setState({ loadedRoots: {}, chatsByRoot: {} })
  })
  it('close ends ordinary sessions released to History while keeping workers independent', () => {
    const agentDispose = vi.fn(async () => {})
    Object.assign(globalThis, { window: { electronAPI: { agentDispose, projectChatsSave: vi.fn(async () => {}) } } })
    useChatsStore.setState({ loadedRoots: { '/repo': true }, chatsByRoot: { '/repo': [
      { id: 'ordinary', title: 'Saved', hostPanelId: 'physical', sessionFile: '/saved.jsonl', createdAt: 1, updatedAt: 1 },
      { id: 'worker', title: 'Worker', hostPanelId: 'physical', workerManaged: true, createdAt: 1, updatedAt: 1 },
      { id: 'elsewhere', title: 'Other', hostPanelId: 'other', createdAt: 1, updatedAt: 1 },
    ] } })
    releasePanelChatsToSidebar('/repo', ['physical'])
    expect(agentDispose).toHaveBeenCalledExactlyOnceWith('cate-direct:ordinary')
    expect(useChatsStore.getState().getChat('/repo', 'ordinary')).toMatchObject({ sessionFile: '/saved.jsonl', hostPanelId: undefined })
    expect(useChatsStore.getState().getChat('/repo', 'elsewhere')?.hostPanelId).toBe('other')
    useChatsStore.setState({ loadedRoots: {}, chatsByRoot: {} })
  })
  beforeEach(() => {
    removePanelRecord.mockReset()
    releaseCanvasStoreForPanel.mockReset()
    release.mockReset()
    dispose.mockReset()
    setCanvasNodes([])
    setPanelTypes({})
  })

  it('transfer: drops the record and releases (not disposes) a terminal panel', () => {
    removePanelFromWindow('ws-1', 'term1', 'terminal', 'transfer')
    expect(removePanelRecord).toHaveBeenCalledTimes(1)
    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'term1')
    expect(release).toHaveBeenCalledWith('term1') // PTY survives the transfer
    expect(dispose).not.toHaveBeenCalled()
    expect(releaseCanvasStoreForPanel).not.toHaveBeenCalled()
  })

  it('transfer: drops the canvas, its children, releases child xterms + the canvas store', () => {
    setCanvasNodes(['term1', 'term2'])
    removePanelFromWindow('ws-1', 'canvasA', 'canvas', 'transfer')

    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'term1')
    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'term2')
    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'canvasA')
    // Child xterms are released (PTY kept alive for the transfer).
    expect(release).toHaveBeenCalledWith('term1')
    expect(release).toHaveBeenCalledWith('term2')
    expect(dispose).not.toHaveBeenCalled()
    expect(releaseCanvasStoreForPanel).toHaveBeenCalledWith('canvasA')
  })

  it('transfer: treats a Cate Agent child as panel-only state', () => {
    setCanvasNodes(['term1', 'agent1'])
    setPanelTypes({ term1: 'terminal', agent1: 'cateAgent' })
    removePanelFromWindow('ws-1', 'canvasA', 'canvas', 'transfer')

    // Cate Agent sessions are workspace-owned, so moving a view has no agent
    // teardown beyond the registry's harmless non-terminal release.
    expect(release).toHaveBeenCalledWith('term1')
    expect(release).toHaveBeenCalledWith('agent1')
    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'agent1')
  })

  // Artifacts REQ-030: an artifact viewer's unsent changes
  // are window-local content too. They leave with the panel, whatever the reason.
  const heldChanges = (panelId: string) => {
    setViewerChanges(panelId, { hash: 'h1', state: { baseline: { done: [] }, current: { done: [1] } }, restore: true, artifact: { workspaceId: 'ws-1', id: 'art_1' } })
    setUnsentViewer(panelId, { panelId, label: panelId, send: async () => null, discard: () => undefined })
  }

  it('T-U-061 transfer: an artifact viewer moved to another window is no longer held or asked about here', () => {
    heldChanges('viewer1'); heldChanges('stays')
    removePanelFromWindow('ws-1', 'viewer1', 'artifact', 'transfer')
    expect(Object.keys(useViewerChanges.getState().panels)).toStrictEqual(['stays'])
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['stays'])
    releaseViewerChanges('stays')
  })

  it('T-U-061 close: a viewer closed while it was away releases its held data, and so do a closed canvas\'s viewers', () => {
    heldChanges('viewer1'); heldChanges('child-viewer')
    removePanelFromWindow('ws-1', 'viewer1', 'artifact', 'close')
    expect(Object.keys(useViewerChanges.getState().panels)).toStrictEqual(['child-viewer'])
    setCanvasNodes(['term1', 'child-viewer'])
    setPanelTypes({ term1: 'terminal', 'child-viewer': 'artifact' })
    removePanelFromWindow('ws-1', 'canvasA', 'canvas', 'close')
    expect(useViewerChanges.getState().panels).toStrictEqual({})
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
  })

  it('close: disposes (kills PTY) instead of releasing, for the panel and canvas children', () => {
    setCanvasNodes(['term1', 'agent1'])
    setPanelTypes({ term1: 'terminal', agent1: 'cateAgent' })
    removePanelFromWindow('ws-1', 'canvasA', 'canvas', 'close')

    expect(dispose).toHaveBeenCalledWith('term1')
    expect(dispose).toHaveBeenCalledWith('agent1') // no-op for non-terminals
    expect(dispose).toHaveBeenCalledWith('canvasA')
    expect(release).not.toHaveBeenCalled()
    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'term1')
    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'agent1')
    expect(removePanelRecord).toHaveBeenCalledWith('ws-1', 'canvasA')
    expect(releaseCanvasStoreForPanel).toHaveBeenCalledWith('canvasA')
  })
})
