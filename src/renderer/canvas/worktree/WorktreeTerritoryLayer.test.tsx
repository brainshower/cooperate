// @vitest-environment jsdom
// REQ-016 (UF-2): the territory layer never paints inside a store notification.
// Test Plan: ui-performance §4.5.1, ui-performance §4.5.3, ui-performance §4.6.5, ui-performance §4.7.5
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => {
  const canvasListeners = new Set<(s: unknown, p: unknown) => void>()
  const uiListeners = new Set<(s: unknown, p: unknown) => void>()
  const dragListeners = new Set<(s: unknown, p: unknown) => void>()
  const canvasState = { zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, nodes: {} as Record<string, unknown>, nodeActiveWorktreeId: {}, containerSize: { width: 800, height: 600 } }
  const uiState = { focusedWorktreeId: null as string | null, hoveredWorktreeId: null as string | null, marquee: null as unknown }
  const dragState = { source: null as null | { origin: { kind: string; nodeId: string } }, cursor: null as null | { insideWindow: boolean; client: { x: number; y: number } }, grab: null as null | { x: number; y: number }, pendingDetach: [] as unknown[] }
  const sub = (set: Set<(s: unknown, p: unknown) => void>) => (l: (s: unknown, p: unknown) => void) => { set.add(l); return () => set.delete(l) }
  return {
    glAvailable: true,
    drawGL: vi.fn(), disposeGL: vi.fn(), setViewGL: vi.fn(), uploadGL: vi.fn(),
    groups: [{ worktreeId: 'a', color: '#e5484d', nodeIds: ['n1'] }] as { worktreeId: string; color: string; nodeIds: string[] }[],
    canvasListeners, uiListeners, dragListeners, canvasState, uiState, dragState,
    canvasApi: { getState: () => canvasState, subscribe: sub(canvasListeners) },
    uiStore: { getState: () => uiState, subscribe: sub(uiListeners) },
    dragStore: { getState: () => dragState, subscribe: sub(dragListeners) },
  }
})
vi.mock('../../stores/CanvasStoreContext', () => ({ useCanvasStoreApi: () => h.canvasApi }))
vi.mock('../../stores/uiStore', () => ({ useUIStore: h.uiStore }))
vi.mock('../../drag', () => ({ useDragStore: h.dragStore }))
vi.mock('./territoryCapability', () => ({ webgl2Available: () => h.glAvailable, subscribeWebGL2: () => () => {}, cpuFallbackReason: () => 'WebGL2 with fragment highp is unavailable on this machine' }))
vi.mock('./useWorktreeMembership', () => ({ useWorktreeMembership: () => ({ groups: h.groups, colorById: { a: '#e5484d' } }) }))
vi.mock('./territoryGL', () => ({
  createTerritoryGL: () => (h.glAvailable ? { resize: vi.fn(), setView: h.setViewGL, uploadGeometry: h.uploadGL, uploadMask: vi.fn(), draw: h.drawGL, dispose: h.disposeGL } : null),
  buildPrimitives: vi.fn(() => ({ count: 0 })),
}))
import WorktreeTerritoryLayer, { __resetCpuFallbackWarningForTest } from './WorktreeTerritoryLayer'

let host: HTMLDivElement, root: Root
const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 0
const requestFrame = vi.fn((cb: FrameRequestCallback) => { const id = ++nextFrame; frames.set(id, cb); return id })
const cancelFrame = vi.fn((id: number) => { frames.delete(id) })
function runFrames(): number { const pending = [...frames.entries()]; frames.clear(); for (const [, cb] of pending) act(() => cb(16)); return pending.length }
/** Notify every store with a change the terrace draws (viewportOffset / focusedWorktreeId / cursor). */
function notifyAll(k: number): void {
  act(() => { for (let i = 0; i < k; i++) {
    for (const l of h.canvasListeners) l({ ...h.canvasState, viewportOffset: { x: i, y: i } }, h.canvasState)
    for (const l of h.uiListeners) l({ ...h.uiState, focusedWorktreeId: `wt${i}` }, h.uiState)
    for (const l of h.dragListeners) l({ ...h.dragState, cursor: { insideWindow: true, client: { x: i, y: i } } }, h.dragState)
  } })
}
const wakes = (fire: () => void) => { requestFrame.mockClear(); act(fire); return requestFrame.mock.calls.length }

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', requestFrame); vi.stubGlobal('cancelAnimationFrame', cancelFrame); vi.stubGlobal('devicePixelRatio', 1)
  h.canvasState.nodes = { n1: { id: 'n1', origin: { x: 10, y: 10 }, size: { width: 100, height: 80 } } }
  h.dragState.source = null
  h.groups = [{ worktreeId: 'a', color: '#e5484d', nodeIds: ['n1'] }]
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(<WorktreeTerritoryLayer containerWidth={800} containerHeight={600} />))
  runFrames() // the mount frame
  h.drawGL.mockClear(); h.setViewGL.mockClear(); h.uploadGL.mockClear(); requestFrame.mockClear()
})
const glCalls = () => h.drawGL.mock.calls.length + h.setViewGL.mock.calls.length + h.uploadGL.mock.calls.length
afterEach(() => { act(() => root.unmount()); host.remove(); frames.clear(); h.canvasListeners.clear(); h.uiListeners.clear(); h.dragListeners.clear(); vi.unstubAllGlobals() })

test('T-U-043 k notifications across the three stores in one frame paint exactly once, on the next frame', () => {
  notifyAll(4)
  expect(h.drawGL).not.toHaveBeenCalled()
  expect(requestFrame).toHaveBeenCalledTimes(1)
  expect(runFrames()).toBe(1)
  expect(h.drawGL).toHaveBeenCalledTimes(1)
  // Nothing dirty after the frame: no further paint without a new notification.
  expect(runFrames()).toBe(0)
  expect(h.drawGL).toHaveBeenCalledTimes(1)
})

test('T-U-044 no paint is ever called from inside a store subscription callback (INV-02)', () => {
  for (const l of h.canvasListeners) { const before = h.drawGL.mock.calls.length; act(() => l({ ...h.canvasState, zoomLevel: 2 }, h.canvasState)); expect(h.drawGL).toHaveBeenCalledTimes(before) }
  for (const l of h.uiListeners) { const before = h.drawGL.mock.calls.length; act(() => l({ ...h.uiState, hoveredWorktreeId: 'a' }, h.uiState)); expect(h.drawGL).toHaveBeenCalledTimes(before) }
  for (const l of h.dragListeners) { const before = h.drawGL.mock.calls.length; act(() => l({ ...h.dragState, grab: { x: 1, y: 1 } }, h.dragState)); expect(h.drawGL).toHaveBeenCalledTimes(before) }
  runFrames()
  expect(h.drawGL).toHaveBeenCalledTimes(1)
})

test('T-U-045 during a canvas-node drag the layer keeps painting once per frame to follow the ghost', () => {
  h.dragState.source = { origin: { kind: 'canvas-node', nodeId: 'n1' } }
  h.dragState.cursor = { insideWindow: true, client: { x: 50, y: 50 } }; h.dragState.grab = { x: 5, y: 5 }
  notifyAll(1)
  expect(h.drawGL).not.toHaveBeenCalled()
  for (let f = 1; f <= 3; f++) { expect(runFrames()).toBe(1); expect(h.drawGL).toHaveBeenCalledTimes(f) }
  h.dragState.source = null
  runFrames(); const settled = h.drawGL.mock.calls.length
  expect(runFrames()).toBe(0)
  expect(h.drawGL).toHaveBeenCalledTimes(settled)
})

test('T-U-050 when groups become empty the canvas is cleared once, then paints make no GL calls until groups return', () => {
  h.groups = [] // membership emptied while the layer is still mounted (e.g. every tagged node dragged outside the window)
  // The layer is memoized on props and the membership hook is mocked, so a prop change stands in for the hook's re-render.
  act(() => root.render(<WorktreeTerritoryLayer containerWidth={801} containerHeight={600} />))
  runFrames()
  expect(h.drawGL).toHaveBeenCalledTimes(1) // the one clear
  const afterClear = glCalls()
  notifyAll(3); runFrames()
  expect(glCalls()).toBe(afterClear) // empty groups: no GL work at all
  h.groups = [{ worktreeId: 'a', color: '#e5484d', nodeIds: ['n1'] }]
  act(() => root.render(<WorktreeTerritoryLayer containerWidth={802} containerHeight={600} />))
  runFrames()
  expect(h.drawGL).toHaveBeenCalledTimes(2)
})

test('T-U-078 canvas store: selection / focusEpoch / pendingPlacement changes do not wake the layer; viewportOffset and nodes do (REQ-027)', () => {
  const fire = (next: Record<string, unknown>) => wakes(() => { for (const l of h.canvasListeners) l({ ...h.canvasState, ...next }, h.canvasState) })
  expect(fire({ selection: ['n1'] })).toBe(0)
  expect(fire({ focusEpoch: 7 })).toBe(0)
  expect(fire({ pendingPlacement: { x: 1 } })).toBe(0)
  expect(fire({ selectionActive: true })).toBe(0)
  expect(fire({ viewportOffset: { x: 5, y: 5 } })).toBe(1); runFrames()
  expect(fire({ nodes: { ...h.canvasState.nodes } })).toBe(1); runFrames()
  expect(fire({ zoomLevel: 1.5 })).toBe(1); runFrames()
  expect(fire({ nodeActiveWorktreeId: { n1: 'a' } })).toBe(1); runFrames()
  expect(fire({ containerSize: { width: 1, height: 1 } })).toBe(1); runFrames()
})

test('T-U-079 UI store: setMarquee does not wake the layer; focusedWorktreeId does', () => {
  const fire = (next: Record<string, unknown>) => wakes(() => { for (const l of h.uiListeners) l({ ...h.uiState, ...next }, h.uiState) })
  expect(fire({ marquee: { x: 0, y: 0, w: 10, h: 10 } })).toBe(0)
  expect(fire({ focusedWorktreeId: 'a' })).toBe(1); runFrames()
  expect(fire({ hoveredWorktreeId: 'b' })).toBe(1); runFrames()
})

test('T-U-080 drag store: unrelated fields do not wake the layer; cursor does', () => {
  const fire = (next: Record<string, unknown>) => wakes(() => { for (const l of h.dragListeners) l({ ...h.dragState, ...next }, h.dragState) })
  expect(fire({ target: { kind: 'canvas' } })).toBe(0)
  expect(fire({ isDragging: true })).toBe(0)
  expect(fire({ ghostSize: { width: 1, height: 1 } })).toBe(0)
  expect(fire({ cursor: { insideWindow: true, client: { x: 9, y: 9 } } })).toBe(1); runFrames()
  expect(fire({ source: { origin: { kind: 'dock' } } })).toBe(1); runFrames()
  expect(fire({ grab: { x: 2, y: 2 } })).toBe(1); runFrames()
  expect(fire({ pendingDetach: [{ nodeId: 'n1' }] })).toBe(1); runFrames()
})

test('T-U-094 a CPU fallback logs one warning naming the reason and shows the CPU canvas (REQ-033 c1)', () => {
  act(() => root.unmount()); host.remove()
  __resetCpuFallbackWarningForTest()
  h.glAvailable = false
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    for (let i = 0; i < 2; i++) { // two mounts: still one warning
      host = document.createElement('div'); document.body.append(host); root = createRoot(host)
      act(() => root.render(<WorktreeTerritoryLayer containerWidth={800} containerHeight={600} />))
      const gl = host.querySelector('[data-worktree-territory]') as HTMLElement
      const cpu = host.querySelector('[data-worktree-territory-cpu]') as HTMLElement
      expect(gl.style.display).toBe('none'); expect(cpu.style.display).toBe('block')
      if (i === 0) { act(() => root.unmount()); host.remove() }
    }
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/CPU/)
    expect(String(warn.mock.calls[0][0])).toMatch(/WebGL2|context/)
  } finally { warn.mockRestore(); h.glAvailable = true }
})
