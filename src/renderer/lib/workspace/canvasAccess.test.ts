// @vitest-environment jsdom
// =============================================================================
// Tests for the live-store snapshot resolvers (Fix 3):
// getWorkspaceCanvasSnapshot / getWorkspaceDockSnapshot.
//
// The live per-canvas CanvasStore and per-workspace DockStore are the single
// in-memory source of truth; the WorkspaceState.canvasNodes/dockState fields are
// persistence-only projections read ONLY through these resolvers. The key
// regression guard: a never-mounted workspace must fall back to its saved
// projection and must NOT create an empty live store (which would serialize `{}`
// over saved children).
//
// Clean exit: no watchers/timers are armed here; teardown unregisters canvas
// ops, releases the dock store, clears the primary-canvas cache, and resets
// appStore.
// =============================================================================
// Test Plans: toolbar-and-sidebar §4.2.4, always-on-server-fixes §4.6.7

import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getWorkspaceCanvasSnapshot,
  getCanvasSnapshotForPanel,
  getWorkspaceCanvasPanelIds,
  getWorkspaceDockSnapshot,
  getCanvasOpsById,
  getToolbarCanvasPanelId,
  useToolbarCanvasPanelId,
  captureCanvasPanel,
} from './canvasAccess'
import {
  getOrCreateWorkspaceDockStore,
  releaseWorkspaceDockStore,
} from './dockRegistry'
import { useAppStore } from '../../stores/appStore'
import { setActivePanel } from '../activePanel'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'

const WS = 'ws-snap'
const CANVAS = 'canvas-panel-1'
const CANVAS2 = 'canvas-panel-2'

function setWorkspace(extra: Record<string, unknown>, panels?: Record<string, unknown>) {
  useAppStore.setState({
    workspaces: [
      {
        id: WS,
        rootPath: '/repo',
        panels: panels ?? { [CANVAS]: { id: CANVAS, type: 'canvas', title: 'Canvas' } },
        ...extra,
      } as any,
    ],
  } as any)
}

function seedCanvas(panelId: string, nodes: Record<string, unknown>) {
  getOrCreateCanvasStoreForPanel(panelId).setState({
    nodes,
    zoomLevel: 2,
    viewportOffset: { x: 5, y: 6 },
  } as any)
}

beforeEach(() => {
  ;(window as any).electronAPI = {}
})

afterEach(() => {
  releaseCanvasStoreForPanel(CANVAS)
  releaseCanvasStoreForPanel(CANVAS2)
  releaseWorkspaceDockStore(WS)
  useAppStore.setState({ workspaces: [] } as any)
  vi.restoreAllMocks()
})

describe(getWorkspaceCanvasSnapshot, () => {
  it('reads the LIVE canvas store when one is registered', () => {
    setWorkspace({
      // A stale persisted projection that must be ignored in favor of live.
      canvasNodes: { old: { id: 'old', panelId: 'p-old' } },
      zoomLevel: 1,
      viewportOffset: { x: 0, y: 0 },
    })
    seedCanvas(CANVAS, { n1: { id: 'n1', panelId: 'p1' } })

    const snap = getWorkspaceCanvasSnapshot(WS)
    expect(snap).not.toBeNull()
    expect(Object.keys(snap!.nodes)).toStrictEqual(['n1'])
    expect(snap!.zoomLevel).toBe(2)
    expect(snap!.viewportOffset).toStrictEqual({ x: 5, y: 6 })
  })

  it('falls back to the persisted projection for a never-mounted workspace (no empty overwrite)', () => {
    setWorkspace({
      canvases: {
        [CANVAS]: {
          id: CANVAS,
          canvasNodes: { saved: { id: 'saved', panelId: 'p-saved' } },
          zoomLevel: 1.5,
          viewportOffset: { x: 10, y: 20 },
        },
      },
    })
    // No ops registered for CANVAS.
    const snap = getWorkspaceCanvasSnapshot(WS)
    expect(Object.keys(snap!.nodes)).toStrictEqual(['saved'])
    expect(snap!.zoomLevel).toBe(1.5)
    expect(snap!.viewportOffset).toStrictEqual({ x: 10, y: 20 })
    // Critical: the resolver must NOT have created a live store for the canvas.
    expect(getCanvasOpsById(CANVAS)).toBeNull()
  })

  it('returns null for an unknown workspace', () => {
    expect(getWorkspaceCanvasSnapshot('nope')).toBeNull()
  })
})

describe('getCanvasSnapshotForPanel (multi-canvas)', () => {
  const twoCanvasPanels = {
    [CANVAS]: { id: CANVAS, type: 'canvas', title: 'Primary' },
    [CANVAS2]: { id: CANVAS2, type: 'canvas', title: 'Secondary' },
  }

  it('reads the LIVE store for a specific canvas panel when mounted', () => {
    setWorkspace({ canvasNodes: {}, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } }, twoCanvasPanels)
    seedCanvas(CANVAS2, { s1: { id: 's1', panelId: 'p-sec' } })

    const snap = getCanvasSnapshotForPanel(CANVAS2)
    expect(Object.keys(snap!.nodes)).toStrictEqual(['s1'])
    expect(snap!.zoomLevel).toBe(2)
    expect(snap!.viewportOffset).toStrictEqual({ x: 5, y: 6 })
  })

  it('falls back to the persisted ws.canvases entry when not mounted', () => {
    setWorkspace(
      {
        canvasNodes: { prim: { id: 'prim', panelId: 'p-prim' } },
        zoomLevel: 1,
        viewportOffset: { x: 0, y: 0 },
        canvases: {
          [CANVAS2]: {
            id: CANVAS2,
            canvasNodes: { sec: { id: 'sec', panelId: 'p-sec' } },
            zoomLevel: 3,
            viewportOffset: { x: 7, y: 8 },
          },
        },
      },
      twoCanvasPanels,
    )

    const snap = getCanvasSnapshotForPanel(CANVAS2)
    expect(Object.keys(snap!.nodes)).toStrictEqual(['sec'])
    expect(snap!.zoomLevel).toBe(3)
    expect(snap!.viewportOffset).toStrictEqual({ x: 7, y: 8 })
    // Critical: a never-mounted secondary canvas must NOT get a live store.
    expect(getCanvasOpsById(CANVAS2)).toBeNull()
  })

  it('a never-mounted canvas with no canvases entry resolves to empty (primary and secondary alike)', () => {
    setWorkspace({}, twoCanvasPanels)
    // No canvases map and neither mounted ⇒ empty nodes for BOTH. The primary is
    // no longer special-cased with a legacy top-level projection.
    expect(getCanvasSnapshotForPanel(CANVAS)!.nodes).toStrictEqual({})
    expect(getCanvasSnapshotForPanel(CANVAS2)!.nodes).toStrictEqual({})
  })

  it('lists every canvas panel id in the workspace', () => {
    setWorkspace({}, twoCanvasPanels)
    expect(getWorkspaceCanvasPanelIds(WS).sort()).toStrictEqual([CANVAS, CANVAS2].sort())
  })
})

describe(getWorkspaceDockSnapshot, () => {
  it('returns the persisted dockState when no live dock store exists', () => {
    const dockState = { zones: { center: { visible: true, layout: null } } }
    setWorkspace({ dockState })
    expect(getWorkspaceDockSnapshot(WS)).toBe(dockState)
  })

  it('reads the LIVE dock store snapshot once one is created', () => {
    setWorkspace({ dockState: undefined })
    const dock = getOrCreateWorkspaceDockStore(WS)
    dock.getState().dockPanel('p-term', 'left')

    const snap = getWorkspaceDockSnapshot(WS)
    expect(snap).toBeDefined()
    expect(getOrCreateWorkspaceDockStore(WS).getState().getPanelLocation('p-term')).toMatchObject({ type: 'dock' })
  })
})

// Toolbar and Sidebar REQ-012: the canvas the right rail's buttons act on.

const RAIL_WS = 'ws-rail'
const OTHER_WS = 'ws-other'
const A = 'canvas-a'
const B = 'canvas-b'
const NESTED = 'canvas-nested'
const DETACHED = 'canvas-detached'
const FOREIGN = 'canvas-foreign'
const ON_A = 'terminal-on-a'
const EDITOR = 'editor-tab'

const tabs = (id: string, panelIds: string[]) => ({ type: 'tabs', id, panelIds, activeIndex: 0 })

describe('getToolbarCanvasPanelId (Toolbar and Sidebar REQ-012)', () => {
beforeEach(() => {
  useAppStore.setState({
    selectedWorkspaceId: RAIL_WS,
    workspaces: [
      { id: RAIL_WS, panels: {
        [A]: { id: A, type: 'canvas' },
        [B]: { id: B, type: 'canvas' },
        [NESTED]: { id: NESTED, type: 'canvas' },
        [DETACHED]: { id: DETACHED, type: 'canvas' },
        [ON_A]: { id: ON_A, type: 'terminal' },
        [EDITOR]: { id: EDITOR, type: 'editor' },
      } },
      { id: OTHER_WS, panels: { [FOREIGN]: { id: FOREIGN, type: 'canvas' } } },
    ],
  } as never)
  // A and B are center tabs; the editor is a tab too. DETACHED is a canvas of
  // the workspace that lives in its own window, so this window has no place for it.
  const dock = getOrCreateWorkspaceDockStore(RAIL_WS)
  dock.getState().dockPanel(A, 'center')
  dock.getState().dockPanel(B, 'center')
  dock.getState().dockPanel(EDITOR, 'center')
  // On canvas A: a terminal node and a nested canvas node.
  getOrCreateCanvasStoreForPanel(A).setState({
    nodes: {
      n1: { id: 'n1', dockLayout: tabs('s1', [ON_A]) },
      n2: { id: 'n2', dockLayout: tabs('s2', [NESTED]) },
    },
  } as never)
  getOrCreateCanvasStoreForPanel(B)
  getOrCreateCanvasStoreForPanel(NESTED)
  getOrCreateCanvasStoreForPanel(DETACHED)
  getOrCreateCanvasStoreForPanel(FOREIGN)
})

afterEach(() => {
  for (const id of [A, B, NESTED, DETACHED, FOREIGN]) releaseCanvasStoreForPanel(id)
  releaseWorkspaceDockStore(RAIL_WS)
  setActivePanel(null)
  useAppStore.setState({ selectedWorkspaceId: '', workspaces: [] } as never)
})

it('T-U-028 resolves the active canvas, then the canvas holding the active panel, then the last active, then the primary', () => {
  setActivePanel(null)
  // Nothing active yet and no canvas used: the primary (first center canvas).
  expect(getToolbarCanvasPanelId(RAIL_WS)).toBe(A)
  // 1. The active canvas itself.
  setActivePanel(B)
  expect(getToolbarCanvasPanelId(RAIL_WS)).toBe(B)
  // 2. A panel on canvas A is active: its canvas. Re-resolves on the change.
  setActivePanel(ON_A)
  expect(getToolbarCanvasPanelId(RAIL_WS)).toBe(A)
  // 3. A tab that is on no canvas is active: the canvas last active (B).
  setActivePanel(B)
  setActivePanel(EDITOR)
  expect(getToolbarCanvasPanelId(RAIL_WS)).toBe(B)
  // 4. The last active canvas is gone: the primary.
  useAppStore.setState((s) => ({
    workspaces: s.workspaces.map((ws) => {
      if (ws.id !== RAIL_WS) return ws
      const { [B]: _removed, ...panels } = ws.panels
      return { ...ws, panels }
    }),
  }))
  expect(getToolbarCanvasPanelId(RAIL_WS)).toBe(A)
})

it('T-U-028 the hook follows the active panel and a panel moved to another canvas', () => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const seen: (string | null)[] = []
  const Probe = () => { seen.push(useToolbarCanvasPanelId(RAIL_WS)); return null }
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    setActivePanel(ON_A)
    act(() => root.render(React.createElement(Probe)))
    expect(seen.at(-1)).toBe(A)
    act(() => setActivePanel(B))
    expect(seen.at(-1)).toBe(B)
    // The terminal moves from canvas A to canvas B while it stays active.
    act(() => setActivePanel(ON_A))
    expect(seen.at(-1)).toBe(A)
    act(() => {
      getOrCreateCanvasStoreForPanel(A).setState({ nodes: { n2: { id: 'n2', dockLayout: tabs('s2', [NESTED]) } } } as never)
      getOrCreateCanvasStoreForPanel(B).setState({ nodes: { n1: { id: 'n1', dockLayout: tabs('s1', [ON_A]) } } } as never)
    })
    expect(seen.at(-1)).toBe(B)
  } finally {
    act(() => root.unmount())
  }
})

it('T-U-029 a focused nested canvas is itself; a detached or other-workspace canvas is never chosen', () => {
  setActivePanel(NESTED)
  expect(getToolbarCanvasPanelId(RAIL_WS)).toBe(NESTED)
  setActivePanel(DETACHED)
  expect(getToolbarCanvasPanelId(RAIL_WS)).not.toBe(DETACHED)
  setActivePanel(FOREIGN)
  expect(getToolbarCanvasPanelId(RAIL_WS)).not.toBe(FOREIGN)
  // With every main-window canvas gone, the detached one is still not used.
  useAppStore.setState((s) => ({
    workspaces: s.workspaces.map((ws) => ws.id === RAIL_WS
      ? { ...ws, panels: { [DETACHED]: { id: DETACHED, type: 'canvas' } } } as never
      : ws),
  }))
  setActivePanel(DETACHED)
  expect(getToolbarCanvasPanelId(RAIL_WS)).toBeNull()
})
})

describe('T-U-23.3.24 captureCanvasPanel: a removed node on its way out is not part of the layout', () => {
  it('an exiting node, and the panel it held, are left out; the others stay', () => {
    setWorkspace({})
    const tabs = (id: string) => ({ type: 'tabs', id: `stack-${id}`, panelIds: [id], activeIndex: 0 })
    seedCanvas(CANVAS, {
      kept: { id: 'kept', origin: { x: 0, y: 0 }, size: { width: 400, height: 300 }, zOrder: 1, creationIndex: 1, animationState: 'idle', dockLayout: tabs('p-kept') },
      closed: { id: 'closed', origin: { x: 0, y: 3000 }, size: { width: 400, height: 300 }, zOrder: 2, creationIndex: 2, animationState: 'exiting', dockLayout: tabs('p-closed') },
    })
    const snap = captureCanvasPanel(CANVAS)
    expect(Object.keys(snap.nodes)).toStrictEqual(['kept'])
    expect(snap.panelIds).toStrictEqual(['p-kept'])
  })
})
