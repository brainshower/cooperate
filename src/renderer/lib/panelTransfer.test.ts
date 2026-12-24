// Regression tests for what a PanelTransferSnapshot must carry across a
// cross-window move: editor unsaved content, canvas children (including tabbed
// ones), and — the live-process part — each child terminal's PTY id + scrollback
// so the receiver reconnects instead of spawning a fresh shell.

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Controllable terminal registry: getEntry drives which children look like live
// terminals; serializeTerminalState / setPendingTransfer are spied.
const entries: Record<string, { ptyId: string }> = {}
const serializeTerminalState = vi.fn<() => string | undefined>(() => 'SCROLLBACK')
const setPendingTransfer = vi.fn()
vi.mock('./terminal/terminalRegistry', () => ({
  terminalRegistry: {
    getEntry: (id: string) => entries[id],
    serializeTerminalState: (...a: unknown[]) => serializeTerminalState(...(a as [])),
    setPendingTransfer: (...a: unknown[]) => setPendingTransfer(...(a as [])),
  },
}))

// Controllable node dock layout so we can exercise tabbed (non-seed) children.
const getNodeDockLayout = vi.fn<() => unknown>(() => null)
vi.mock('./workspace/canvasAccess', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./workspace/canvasAccess')>()),
  getNodeDockLayout: () => getNodeDockLayout(),
}))

import { createTransferSnapshot, depositCanvasChildTransfers, hydrateReceivedPanel } from './panelTransfer'
import { setViewerChanges, useViewerChanges, viewerChanges } from '../artifacts/viewerChanges'
import { getOrCreateCanvasStoreForPanel } from '../stores/canvasStore'
import type { PanelState } from '../../shared/types'

beforeEach(() => {
  for (const k of Object.keys(entries)) delete entries[k]
  serializeTerminalState.mockClear()
  serializeTerminalState.mockReturnValue('SCROLLBACK')
  setPendingTransfer.mockClear()
  getNodeDockLayout.mockReturnValue(null)
})

describe('createTransferSnapshot — editor content survival', () => {
  it('carries unsaved scratch-editor content in the canonical panel record', () => {
    const panel: PanelState = {
      id: 'panel-editor-1',
      type: 'editor',
      title: 'Untitled',
      isDirty: true, owner: null, creatorActorId: 'human:process',
      unsavedContent: 'function hello() { return 42 }',
    }
    const snapshot = createTransferSnapshot(panel, { type: 'canvas', canvasId: 'c-1', canvasNodeId: 'n-1' }, {
      origin: { x: 0, y: 0 },
      size: { width: 600, height: 400 },
    })

    expect(snapshot.panel.unsavedContent).toBe('function hello() { return 42 }')
  })
})

describe('createTransferSnapshot — worktree registry threading', () => {
  it('stamps the carried worktrees onto the snapshot so the receiver can tint pills', () => {
    const panel: PanelState = { id: 'p-1', type: 'terminal', title: 'zsh', isDirty: false, owner: null, creatorActorId: 'human:process', worktreeId: 'wt-b' }
    const wts = [
      { id: 'wt-a', path: '/repo', color: '#111111' },
      { id: 'wt-b', path: '/repo/.cooperate/worktrees/b', color: '#22aa55' },
    ]
    const snapshot = createTransferSnapshot(
      panel,
      { type: 'dock', zone: 'center', stackId: 's-1' },
      { origin: { x: 0, y: 0 }, size: { width: 600, height: 400 } },
      { worktrees: wts },
    )
    expect(snapshot.worktrees).toEqual(wts)
  })

  it('leaves worktrees undefined when none (or an empty list) are carried', () => {
    const panel: PanelState = { id: 'p-2', type: 'terminal', title: 'zsh', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const base = createTransferSnapshot(panel, { type: 'dock', zone: 'center', stackId: 's-1' }, {
      origin: { x: 0, y: 0 }, size: { width: 600, height: 400 },
    })
    expect(base.worktrees).toBeUndefined()
    const empty = createTransferSnapshot(panel, { type: 'dock', zone: 'center', stackId: 's-1' }, {
      origin: { x: 0, y: 0 }, size: { width: 600, height: 400 },
    }, { worktrees: [] })
    expect(empty.worktrees).toBeUndefined()
  })
})

describe('createTransferSnapshot — canvas children survival', () => {
  it('captures the canvas store nodes + viewport + child PanelState', () => {
    const panel: PanelState = { id: 'panel-canvas-1', type: 'canvas', title: 'Sub-canvas', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const store = getOrCreateCanvasStoreForPanel(panel.id)
    const nodeId = store.getState().addNode('child-panel-1', 'terminal', { x: 100, y: 80 }, { width: 320, height: 240 })
    store.setState({ zoomLevel: 1.5, viewportOffset: { x: 12, y: 34 } })

    const childPanel: PanelState = { id: 'child-panel-1', type: 'terminal', title: 'zsh', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const snapshot = createTransferSnapshot(
      panel,
      { type: 'canvas', canvasId: 'c-root', canvasNodeId: 'n-root' },
      { origin: { x: 0, y: 0 }, size: { width: 800, height: 600 } },
      { resolveChildPanel: (id) => (id === childPanel.id ? childPanel : undefined) },
    )

    expect(snapshot.canvasState?.zoomLevel).toBe(1.5)
    expect(snapshot.canvasState?.viewportOffset).toEqual({ x: 12, y: 34 })
    expect(snapshot.canvasState?.nodes[nodeId].dockLayout).toMatchObject({ panelIds: ['child-panel-1'] })
    expect(snapshot.canvasState?.childPanels['child-panel-1']).toEqual(childPanel)
  })

  // Live-process transfer: a running child terminal's PTY + scrollback must ride
  // along so the receiver reconnects instead of spawning a fresh shell.
  it('captures each child terminal PTY id + scrollback into childTerminals', () => {
    const panel: PanelState = { id: 'canvas-x', type: 'canvas', title: 'C', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const store = getOrCreateCanvasStoreForPanel(panel.id)
    store.getState().addNode('term-child', 'terminal', { x: 0, y: 0 }, { width: 300, height: 200 })
    entries['term-child'] = { ptyId: 'pty-99' }

    const snapshot = createTransferSnapshot(
      panel,
      { type: 'canvas', canvasId: 'c', canvasNodeId: 'n' },
      { origin: { x: 0, y: 0 }, size: { width: 800, height: 600 } },
      { resolveChildPanel: (id) => ({ id, type: 'terminal', title: 't', isDirty: false, owner: null, creatorActorId: 'human:process' }) },
    )

    expect(snapshot.canvasState?.childTerminals?.['term-child']).toEqual({
      ptyId: 'pty-99',
      scrollback: 'SCROLLBACK',
    })
  })

  // The serialized buffer (styling included) rides along as the child scrollback.
  it('captures the serialized child buffer into childTerminals.scrollback', () => {
    serializeTerminalState.mockReturnValue('SERIALIZED\x1b[0m')
    const panel: PanelState = { id: 'canvas-z', type: 'canvas', title: 'C', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const store = getOrCreateCanvasStoreForPanel(panel.id)
    store.getState().addNode('term-child', 'terminal', { x: 0, y: 0 }, { width: 300, height: 200 })
    entries['term-child'] = { ptyId: 'pty-1' }

    const snapshot = createTransferSnapshot(
      panel,
      { type: 'canvas', canvasId: 'c', canvasNodeId: 'n' },
      { origin: { x: 0, y: 0 }, size: { width: 800, height: 600 } },
      { resolveChildPanel: (id) => ({ id, type: 'terminal', title: 't', isDirty: false, owner: null, creatorActorId: 'human:process' }) },
    )

    expect(snapshot.canvasState?.childTerminals?.['term-child']?.scrollback).toBe('SERIALIZED\x1b[0m')
  })

  it('captures every tabbed child from the canonical node dock layout', () => {
    const panel: PanelState = { id: 'canvas-y', type: 'canvas', title: 'C', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const store = getOrCreateCanvasStoreForPanel(panel.id)
    const nodeId = store.getState().addNode('seed', 'terminal', { x: 0, y: 0 }, { width: 300, height: 200 })
    store.getState().setNodeDockLayout(nodeId, {
      type: 'tabs', id: 'tabs', panelIds: ['seed', 'tab2'], activeIndex: 0,
    })

    const snapshot = createTransferSnapshot(
      panel,
      { type: 'canvas', canvasId: 'c', canvasNodeId: 'n' },
      { origin: { x: 0, y: 0 }, size: { width: 800, height: 600 } },
      { resolveChildPanel: (id) => ({ id, type: 'terminal', title: id, isDirty: false, owner: null, creatorActorId: 'human:process' }) },
    )

    expect(Object.keys(snapshot.canvasState?.childPanels ?? {}).sort()).toEqual(['seed', 'tab2'])
  })

  it('omits canvasState for non-canvas panels', () => {
    const panel: PanelState = { id: 'panel-term-1', type: 'terminal', title: 'zsh', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const snapshot = createTransferSnapshot(
      panel,
      { type: 'canvas', canvasId: 'c-1', canvasNodeId: 'n-1' },
      { origin: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
    )
    expect(snapshot.canvasState).toBeUndefined()
  })
})

// Artifacts REQ-030: a viewer's unsent changes ride along, so the
// receiving window's viewer starts from them instead of the file.
describe('T-U-061 createTransferSnapshot / hydrateReceivedPanel — an artifact viewer\'s unsent changes', () => {
  const changed = { baseline: { done: [] as number[] }, current: { done: [2] } }
  const viewerPanel = (id: string, artifactId = 'art_1'): PanelState => ({ id, type: 'artifact', title: 'Checklist', isDirty: false, owner: null, creatorActorId: 'human:process', artifactId })
  const LOC = { type: 'dock' as const, zone: 'center' as const, stackId: 's1' }
  const GEOM = { origin: { x: 0, y: 0 }, size: { width: 720, height: 640 } }
  beforeEach(() => { useViewerChanges.setState({ panels: {} }) })

  it('carries a viewer\'s unsent changes, and the receiving window holds them for its viewer', () => {
    setViewerChanges('viewer-1', { hash: 'h1', state: changed })
    const snapshot = createTransferSnapshot(viewerPanel('viewer-1'), LOC, GEOM)
    expect(snapshot.artifactChanges).toEqual({ 'viewer-1': { artifactId: 'art_1', hash: 'h1', state: changed } })
    // It crosses the window boundary as plain data.
    const arrived = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot
    // The other window: nothing known about the panel yet.
    useViewerChanges.setState({ panels: {} })
    hydrateReceivedPanel('ws-detached', arrived)
    expect(viewerChanges('viewer-1')).toEqual({ hash: 'h1', state: changed, restore: true, artifact: { workspaceId: 'ws-detached', id: 'art_1' } })
  })

  it('carries nothing for a viewer without changes, without a data block, or for another panel type', () => {
    setViewerChanges('viewer-1', { hash: 'h1', state: { baseline: { done: [] }, current: { done: [] } } })
    expect(createTransferSnapshot(viewerPanel('viewer-1'), LOC, GEOM).artifactChanges).toBeUndefined()
    setViewerChanges('viewer-1', { hash: 'h1', state: null })
    expect(createTransferSnapshot(viewerPanel('viewer-1'), LOC, GEOM).artifactChanges).toBeUndefined()
    expect(createTransferSnapshot(viewerPanel('never-shown'), LOC, GEOM).artifactChanges).toBeUndefined()
    // Changes filed under a panel id that is not an artifact panel are not carried.
    setViewerChanges('term-1', { hash: 'h1', state: changed })
    const terminal: PanelState = { id: 'term-1', type: 'terminal', title: 'zsh', isDirty: false, owner: null, creatorActorId: 'human:process' }
    expect(createTransferSnapshot(terminal, LOC, GEOM).artifactChanges).toBeUndefined()
  })

  it('a canvas carries the unsent changes of the viewers on it, and only theirs', () => {
    const canvas: PanelState = { id: 'panel-canvas-art', type: 'canvas', title: 'Canvas', isDirty: false, owner: null, creatorActorId: 'human:process' }
    const store = getOrCreateCanvasStoreForPanel(canvas.id)
    store.getState().addNode('viewer-a', 'artifact', { x: 0, y: 0 }, { width: 720, height: 640 })
    store.getState().addNode('viewer-b', 'artifact', { x: 800, y: 0 }, { width: 720, height: 640 })
    store.getState().addNode('term-1', 'terminal', { x: 0, y: 700 }, { width: 320, height: 240 })
    setViewerChanges('viewer-a', { hash: 'h1', state: changed })
    setViewerChanges('viewer-b', { hash: 'k1', state: { baseline: 1, current: 1 } })
    setViewerChanges('elsewhere', { hash: 'h1', state: changed })
    const children: Record<string, PanelState> = {
      'viewer-a': viewerPanel('viewer-a'), 'viewer-b': viewerPanel('viewer-b', 'art_2'),
      'term-1': { id: 'term-1', type: 'terminal', title: 'zsh', isDirty: false, owner: null, creatorActorId: 'human:process' },
    }
    const snapshot = createTransferSnapshot(canvas, LOC, GEOM, { resolveChildPanel: id => children[id] })
    expect(snapshot.artifactChanges).toEqual({ 'viewer-a': { artifactId: 'art_1', hash: 'h1', state: changed } })
  })

  it('a snapshot without changes leaves the receiving window as it was', () => {
    setViewerChanges('other', { hash: 'h1', state: changed })
    const before = useViewerChanges.getState().panels
    hydrateReceivedPanel('ws', createTransferSnapshot(viewerPanel('viewer-1'), LOC, GEOM))
    expect(useViewerChanges.getState().panels).toBe(before)
  })
})

describe('depositCanvasChildTransfers — receiver reconnect', () => {
  it('arms a pending transfer for each child terminal so it reconnects on mount', () => {
    depositCanvasChildTransfers({
      nodes: {},
      viewportOffset: { x: 0, y: 0 },
      zoomLevel: 1,
      childPanels: {},
      childTerminals: {
        a: { ptyId: 'pty-a', scrollback: 'AA' },
        b: { ptyId: 'pty-b' },
      },
    })

    expect(setPendingTransfer).toHaveBeenCalledWith('a', 'pty-a', 'AA')
    expect(setPendingTransfer).toHaveBeenCalledWith('b', 'pty-b', undefined)
  })

  it('no-ops when there are no child terminals', () => {
    depositCanvasChildTransfers(undefined)
    expect(setPendingTransfer).not.toHaveBeenCalled()
  })

  // depositCanvasChildTransfers handles LIVE transfers only: a child terminal
  // with a live `ptyId` reconnects via setPendingTransfer. Cold restore does NOT
  // flow through here — the shell arms replay for every terminal panel by its
  // stable panelId.
  it('reconnects live ptyId children', () => {
    depositCanvasChildTransfers({
      nodes: {},
      viewportOffset: { x: 0, y: 0 },
      zoomLevel: 1,
      childPanels: {},
      childTerminals: {
        live: { ptyId: 'pty-live', scrollback: 'LL' },
      },
    })

    expect(setPendingTransfer).toHaveBeenCalledWith('live', 'pty-live', 'LL')
  })
})
