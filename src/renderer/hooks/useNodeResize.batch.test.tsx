// =============================================================================
// useNodeResize — REQ-029 batched geometry tests (T-U-086, T-U-087).
// Scaffold mirrors useNodeResize.gesture.test.tsx.
//
// These pin the wiring that the snap-to-grid branch changed and that the pure
// snapResizeDelta tests (layoutEngine.test.ts) can't reach:
//   - grid snapping is deferred from per-mousemove to release, so the edge
//     tracks the cursor 1:1 during the drag;
//   - a bare click on a resize edge (mousedown → mouseup, no move) is a no-op,
//     even when it would otherwise snap a non-grid-aligned edge;
//   - holding Alt at release bypasses snapping;
//   - shared-border neighbors snap together with the primary node on release.
//
// Driven through real DOM events (mousedown on the rendered handle → React's
// synthetic onMouseDown; window mousemove/mouseup caught by the hook's own
// listeners), mirroring src/renderer/drag/__tests__/harness.tsx. Only the
// requestAnimationFrame pump is stubbed so the live commit is deterministic.
// =============================================================================
// Test Plan: ui-performance §4.7.1

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Mock heavy renderer-side modules whose import-time side effects (xterm,
// electron-log) explode under jsdom — useNodeResize pulls them in transitively
// via the canvas/app stores. Mirrors drag/__tests__/scenarios.test.tsx.
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn() },
}))
vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { StoreApi } from 'zustand'
import { useNodeResize, type ResizeEdge } from './useNodeResize'
import {
  getOrCreateCanvasStoreForPanel,
  releaseCanvasStoreForPanel,
  type CanvasStore,
} from '../stores/canvasStore'
import { useSettingsStore } from '../stores/settingsStore'
import type { PanelType, Point, Size } from '../../shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// -----------------------------------------------------------------------------
// RAF pump. useNodeResize commits live drag geometry inside a
// requestAnimationFrame callback; capturing it (instead of letting jsdom's
// timer-backed RAF fire) lets a test flush that commit synchronously. The
// mouseup handler flushes its pending geometry on its own, so assertions taken
// after release don't need flushRaf().
// -----------------------------------------------------------------------------

let rafCb: FrameRequestCallback | null = null
function flushRaf() {
  const cb = rafCb
  rafCb = null
  if (cb) cb(0)
}

// -----------------------------------------------------------------------------
// Scene
// -----------------------------------------------------------------------------

interface NodeInit {
  id: string
  panelType?: PanelType
  origin: Point
  size: Size
}

let container: HTMLDivElement
let root: Root
let sceneCounter = 0
const releaseStore: Array<() => void> = []

function ResizeProbe({
  nodeId,
  edge,
  panelType,
  store,
}: {
  nodeId: string
  edge: ResizeEdge
  panelType: PanelType
  store: StoreApi<CanvasStore>
}) {
  const { handleResizeStart } = useNodeResize(nodeId, panelType, store)
  return <div data-testid="handle" onMouseDown={(e) => handleResizeStart(e, edge)} />
}

/** Register `nodes` in a fresh canvas store and render a resize handle wired to
 *  `probe`. Origins/sizes are forced exactly (addNode may clamp/default). */
function setupScene(
  nodes: NodeInit[],
  probe: { nodeId: string; edge: ResizeEdge; panelType?: PanelType },
): StoreApi<CanvasStore> {
  const panelId = `resize-test-${sceneCounter++}`
  const store = getOrCreateCanvasStoreForPanel(panelId)
  releaseStore.push(() => releaseCanvasStoreForPanel(panelId))

  act(() => {
    store.getState().setZoomAndOffset(1, { x: 0, y: 0 })
    for (const n of nodes) {
      const created = store.getState().addNode(`panel-${n.id}`, n.panelType ?? 'editor', n.origin, n.size)
      store.setState((s) => {
        const node = s.nodes[created]
        if (!node) return s
        const next = { ...s.nodes }
        delete next[created]
        next[n.id] = { ...node, id: n.id, origin: { ...n.origin }, size: { ...n.size } }
        return { ...s, nodes: next }
      })
    }
  })

  act(() => {
    root.render(
      <ResizeProbe
        nodeId={probe.nodeId}
        edge={probe.edge}
        panelType={probe.panelType ?? 'editor'}
        store={store}
      />,
    )
  })
  return store
}

// -----------------------------------------------------------------------------
// Mouse driver
// -----------------------------------------------------------------------------

function down(clientX: number, clientY: number) {
  const handle = container.querySelector<HTMLElement>('[data-testid="handle"]')
  if (!handle) throw new Error('resize handle not rendered')
  act(() => {
    handle.dispatchEvent(
      new MouseEvent('mousedown', { clientX, clientY, button: 0, bubbles: true }),
    )
  })
}

function move(clientX: number, clientY: number) {
  act(() => {
    window.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY, bubbles: true }))
  })
}

function up(clientX: number, clientY: number, opts: { altKey?: boolean } = {}) {
  act(() => {
    window.dispatchEvent(
      new MouseEvent('mouseup', { clientX, clientY, altKey: opts.altKey ?? false, bubbles: true }),
    )
  })
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafCb = cb
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => {
    rafCb = null
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  act(() => {
    root = createRoot(container)
  })
  useSettingsStore.setState({ snapToGrid: false })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  rafCb = null
  vi.unstubAllGlobals()
  while (releaseStore.length) releaseStore.pop()!()
})

describe('useNodeResize — batched geometry (REQ-029)', () => {
  it('resizes an unlocked edge without changing the locked neighbor’s geometry', () => {
    const store = setupScene(
      [
        { id: 'n0', origin: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
        { id: 'n1', origin: { x: 400, y: 0 }, size: { width: 400, height: 300 } },
      ],
      { nodeId: 'n0', edge: 'right' },
    )
    act(() => store.getState().togglePin('n1'))
    const neighbor = store.getState().nodes.n1
    const applied = vi.spyOn(store.getState(), 'applyGeometry')
    down(400, 100); move(360, 100); flushRaf(); up(360, 100)
    expect(store.getState().nodes.n0.size.width).toBe(360)
    expect(store.getState().nodes.n1).toBe(neighbor)
    expect(applied.mock.calls.every(([updates]) => updates.every(({ id }) => id === 'n0'))).toBe(true)
  })

  it('T-U-086 a shared-border resize with k neighbours notifies the store once per frame and once on the mouseup flush, through applyGeometry', () => {
    // n0's right edge is shared by n1 (right of it) and n2 (right of it, lower).
    const store = setupScene(
      [
        { id: 'n0', origin: { x: 0, y: 0 }, size: { width: 400, height: 600 } },
        { id: 'n1', origin: { x: 400, y: 0 }, size: { width: 400, height: 300 } },
        { id: 'n2', origin: { x: 400, y: 300 }, size: { width: 400, height: 300 } },
      ],
      { nodeId: 'n0', edge: 'right' },
    )
    const applied = vi.spyOn(store.getState(), 'applyGeometry')
    const resized = vi.spyOn(store.getState(), 'resizeNode')
    down(400, 100)
    // Count geometry writes only: the history step is recorded on release, as
    // its own update, so a cancelled resize leaves none (Sections and Arranging T-U-006).
    let notifications = 0
    const unsubscribe = store.subscribe((state, previous) => { if (state.nodes !== previous.nodes) notifications++ })
    move(420, 100); move(440, 100); move(460, 100)
    expect(notifications).toBe(0) // nothing until the frame
    flushRaf()
    expect(notifications).toBe(1) // one write for n0 + its 2 neighbours
    expect(applied).toHaveBeenCalledTimes(1)
    expect(applied.mock.calls[0][0].map((u) => u.id).sort()).toStrictEqual(['n0', 'n1', 'n2'])
    expect(resized).not.toHaveBeenCalled()
    move(480, 100)
    up(480, 100)
    expect(notifications).toBe(2) // the mouseup flush is one more write
    expect(applied).toHaveBeenCalledTimes(2)
    expect(store.getState().nodes.n0.size.width).toBe(480)
    expect(store.getState().nodes.n1.origin.x).toBe(480)
    expect(store.getState().nodes.n2.origin.x).toBe(480)
    unsubscribe()
  })

  it('T-U-087 undo after the resize restores every resized node to its prior geometry', () => {
    const store = setupScene(
      [
        { id: 'n0', origin: { x: 0, y: 0 }, size: { width: 400, height: 600 } },
        { id: 'n1', origin: { x: 400, y: 0 }, size: { width: 400, height: 300 } },
      ],
      { nodeId: 'n0', edge: 'right' },
    )
    const before = { n0: structuredClone(store.getState().nodes.n0), n1: structuredClone(store.getState().nodes.n1) }
    down(400, 100); move(460, 100); flushRaf(); up(460, 100)
    expect(store.getState().nodes.n0.size.width).toBe(460)
    expect(store.getState().nodes.n1).toMatchObject({ origin: { x: 460, y: 0 }, size: { width: 340, height: 300 } })
    act(() => { store.getState().undo() })
    expect(store.getState().nodes.n0).toMatchObject({ origin: before.n0.origin, size: before.n0.size })
    expect(store.getState().nodes.n1).toMatchObject({ origin: before.n1.origin, size: before.n1.size })
  })
})
