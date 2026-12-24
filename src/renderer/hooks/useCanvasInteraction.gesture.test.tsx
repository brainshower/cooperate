// =============================================================================
// useCanvasInteraction — gesture behavior tests.
//
// Pins the canvas pan/zoom feel end-to-end through real DOM events:
//   - wheel-intent disambiguation (Cmd/Ctrl+scroll & pinch → zoom, trackpad
//     two-finger scroll → pan, physical mouse wheel → zoom under the select
//     tool / pan under the hand tool);
//   - cursor-anchored zoom (the canvas point under the cursor must not move in
//     view-space) and ZOOM_MIN/ZOOM_MAX clamping;
//   - right-click drag panning, the 4-px context-menu threshold, and the
//     context-menu canvas-coordinate math under non-default zoom/offset;
//   - momentum coasting after a fast right-drag (decays to a stop; killed
//     instantly by a new drag or a zoom);
//   - rAF lifecycle (wheel-pan throttling, unmount mid-animation).
//
// Driven like useNodeResize.gesture.test.tsx: a real React tree, native events
// dispatched on the rendered canvas div (wheel via a passive:false native
// listener, mirroring Canvas.tsx's wiring), a manually pumped
// requestAnimationFrame stub, and a fake performance.now clock so the
// velocity-sample windows and inertia decay are deterministic.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, vi, test } from 'vitest'

// Heavy renderer modules whose import-time side effects explode under jsdom —
// pulled in transitively via the canvas store. Mirrors the sibling gesture tests.
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn() },
}))
vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../lib/platform', () => ({ IS_MAC: true }))

import type { editor as monacoEditor } from 'monaco-editor'
import { registerEditorWheelSurface } from '../lib/editor/editorWheelSurface'
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import type { StoreApi } from 'zustand'
import { useCanvasInteraction } from './useCanvasInteraction'
import { saveName } from '../canvas/sectionCommands'
import { useNodeResizeCursor } from '../canvas/useNodeResizeCursor'
import {
  getOrCreateCanvasStoreForPanel,
  releaseCanvasStoreForPanel,
  type CanvasStore,
} from '../stores/canvasStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
import { useDragStore } from '../drag'
import { viewToCanvas } from '../lib/canvas/coordinates'
import { zoomToPointer } from '../lib/canvas/zoomToPointer'
import { focusedNodeId } from '../stores/canvas/selectionModel'
import { ZOOM_MIN, ZOOM_MAX } from '../../shared/types'
import type { Point } from '../../shared/types'

// createRoot + act needs this flag, or React logs "environment is not
// configured to support act(...)" to console.error — which the unmount test
// asserts stays clean.
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// -----------------------------------------------------------------------------
// rAF pump — multi-slot (the hook can have a zoom loop, a wheel-pan throttle
// commit, and an inertia loop alive in the same test). cancelAnimationFrame
// must only kill the handle it's given, otherwise "kill momentum on zoom"
// couldn't be told apart from "kill everything".
// -----------------------------------------------------------------------------

let rafCallbacks = new Map<number, FrameRequestCallback>()
let nextRafId = 1

/** Fake clock driving performance.now(); advanced by pumpFrame. */
let fakeNow = 1000

function pendingRafCount() {
  return rafCallbacks.size
}

/** Advance the clock and run every callback that was pending BEFORE the pump
 *  (callbacks scheduled during the pump wait for the next frame, like real rAF). */
function pumpFrame(advanceMs = 16) {
  fakeNow += advanceMs
  const cbs = [...rafCallbacks.values()]
  rafCallbacks.clear()
  for (const cb of cbs) {
    act(() => cb(fakeNow))
  }
}

function pumpUntilIdle(maxFrames = 400) {
  let n = 0
  while (rafCallbacks.size > 0 && n < maxFrames) {
    pumpFrame()
    n++
  }
  if (rafCallbacks.size > 0) throw new Error(`rAF did not settle within ${maxFrames} frames`)
  return n
}

// -----------------------------------------------------------------------------
// Scene
// -----------------------------------------------------------------------------

let container: HTMLDivElement
let root: Root
let rootUnmounted = false
let sceneCounter = 0
const releaseStore: Array<() => void> = []

type Handlers = ReturnType<typeof useCanvasInteraction>

function CanvasProbe({ store, expose, children }: React.PropsWithChildren<{
  store: StoreApi<CanvasStore>
  expose: { current: Handlers | null }
}>) {
  const ref = React.useRef<HTMLDivElement | null>(null)
  const handlers = useCanvasInteraction(ref, store)
  const nodeMouseDown = useNodeResizeCursor().handleMouseDown
  expose.current = handlers

  // Mirror Canvas.tsx: handleWheel is wired through a NATIVE wheel listener
  // (capture, passive:false) so preventDefault works, with the event cast to
  // React's type.
  const wheelRef = React.useRef(handlers.handleWheel)
  wheelRef.current = handlers.handleWheel
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) =>
      wheelRef.current(e as unknown as React.WheelEvent<HTMLDivElement>)
    el.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => el.removeEventListener('wheel', onWheel, { capture: true })
  }, [])

  return (
    <div
      ref={ref}
      data-testid="canvas"
      data-canvas-container
      onMouseDownCapture={handlers.handleMouseDownCapture}
      onClickCapture={handlers.handleClickCapture}
      onMouseDown={handlers.handleMouseDown}
      onMouseMove={handlers.handleMouseMove}
      onMouseUpCapture={handlers.handleMouseUpCapture}
      onContextMenuCapture={handlers.handleContextMenuCapture}
      onMouseUp={handlers.handleMouseUp}
      onContextMenu={handlers.handleContextMenu}
    >
      {/* A fake node — right-clicks targeted here must NOT open the canvas menu. */}
      <div data-node-id="node-A" data-testid="node" onMouseDown={nodeMouseDown}>
        <div data-filedrop="terminal" data-filedrop-id="left" />
        <div data-filedrop="terminal" data-filedrop-id="right" />
        {children}
      </div>
    </div>
  )
}

function setupScene(init?: { zoom?: number; offset?: Point; nestedStore?: StoreApi<CanvasStore> }) {
  const panelId = `canvas-interaction-test-${sceneCounter++}`
  const store = getOrCreateCanvasStoreForPanel(panelId)
  releaseStore.push(() => releaseCanvasStoreForPanel(panelId))
  act(() => {
    store.getState().setZoomAndOffset(init?.zoom ?? 1, init?.offset ?? { x: 0, y: 0 })
  })

  const expose: { current: Handlers | null } = { current: null }
  act(() => {
    root.render(<CanvasProbe store={store} expose={expose}>
      {init?.nestedStore && <CanvasProbe store={init.nestedStore} expose={{ current: null }} />}
    </CanvasProbe>)
  })
  const el = container.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!el) throw new Error('canvas not rendered')
  return { store, el, expose }
}

// -----------------------------------------------------------------------------
// Event drivers
// -----------------------------------------------------------------------------

interface WheelOpts {
  deltaX?: number
  deltaY?: number
  metaKey?: boolean
  ctrlKey?: boolean
  clientX?: number
  clientY?: number
  /** Chromium's non-standard physical-wheel marker (multiples of 120). Leave
   *  undefined to simulate a trackpad. */
  wheelDeltaY?: number
}

function wheel(el: HTMLElement, opts: WheelOpts): WheelEvent {
  const e = new WheelEvent('wheel', {
    deltaX: opts.deltaX ?? 0,
    deltaY: opts.deltaY ?? 0,
    deltaMode: 0,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
    bubbles: true,
    cancelable: true,
  })
  if (opts.wheelDeltaY !== undefined) {
    Object.defineProperty(e, 'wheelDeltaY', { value: opts.wheelDeltaY })
  }
  act(() => {
    el.dispatchEvent(e)
  })
  return e
}

function mouse(el: HTMLElement, type: string, button: number, clientX: number, clientY: number) {
  const event = new MouseEvent(type, { button, clientX, clientY, bubbles: true, cancelable: true })
  act(() => {
    el.dispatchEvent(event)
  })
  return event
}

const rightDown = (el: HTMLElement, x: number, y: number) => mouse(el, 'mousedown', 2, x, y)
const moveTo = (el: HTMLElement, x: number, y: number) => mouse(el, 'mousemove', 2, x, y)
const rightUp = (el: HTMLElement, x: number, y: number) => mouse(el, 'mouseup', 2, x, y)

/** Expected anchored offset for a zoom to `targetZoom` around view point `v`,
 *  given the state at the moment the gesture began. */
function anchoredOffset(v: Point, zoom: number, offset: Point, targetZoom: number): Point {
  const c = viewToCanvas(v, zoom, offset)
  return { x: v.x - c.x * targetZoom, y: v.y - c.y * targetZoom }
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  rafCallbacks = new Map()
  nextRafId = 1
  fakeNow = 1000
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextRafId++
    rafCallbacks.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    rafCallbacks.delete(id)
  })
  vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)

  container = document.createElement('div')
  document.body.appendChild(container)
  rootUnmounted = false
  act(() => {
    root = createRoot(container)
  })

  useSettingsStore.setState({ zoomSpeed: 1.0 })
  useUIStore.setState({ activeTool: 'select', marquee: null })
  useDragStore.setState({ isDragging: false })
})

afterEach(() => {
  if (!rootUnmounted) act(() => root.unmount())
  container.remove()
  rafCallbacks.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.classList.remove('canvas-interacting', 'canvas-dragging', 'canvas-zooming')
  useUIStore.setState({ activeTool: 'select', marquee: null })
  useDragStore.setState({ isDragging: false })
  while (releaseStore.length) releaseStore.pop()!()
})

// =============================================================================
// 1. Wheel intent — zoom vs pan
// =============================================================================

describe('wheel intent', () => {
  function documentSurface(canvas: HTMLElement, preview = false) {
    const content = document.createElement('div')
    content.dataset.panelContent = ''
    const surface = document.createElement('div')
    surface.dataset.editorWheelSurface = ''
    if (preview) {
      surface.dataset.markdownPreview = ''
      surface.style.overflow = 'auto'
    }
    content.appendChild(surface)
    canvas.querySelector('[data-node-id="node-A"]')!.appendChild(content)
    return surface
  }

  it('keeps wheel input over Monaco when it overflows even though its DOM cannot scroll', () => {
    vi.useFakeTimers()
    const { store, el } = setupScene()
    act(() => store.setState({ selection: ['node-A'], selectionActive: true }))
    const surface = documentSurface(el)
    const editorRoot = document.createElement('div')
    editorRoot.className = 'monaco-editor'
    surface.appendChild(editorRoot)
    const editor = {
      getDomNode: () => editorRoot,
      getLayoutInfo: () => ({ height: 100, contentWidth: 200 }),
      getScrollTop: vi.fn(() => 100),
      getScrollHeight: vi.fn(() => 300),
      getScrollWidth: vi.fn(() => 200),
    }
    registerEditorWheelSurface(surface, editor as unknown as monacoEditor.ICodeEditor)

    for (const [scrollTop, deltaY] of [[100, -20], [100, 20], [0, -20], [200, 20]]) {
      editor.getScrollTop.mockReturnValue(scrollTop)
      expect(wheel(editorRoot, { deltaY, wheelDeltaY: -Math.sign(deltaY) * 120 }).defaultPrevented).toBe(false)
      act(() => vi.advanceTimersByTime(151))
    }
    editor.getScrollHeight.mockReturnValue(100)
    editor.getScrollWidth.mockReturnValue(400)
    expect(wheel(editorRoot, { deltaY: 20 }).defaultPrevented).toBe(false)
    act(() => vi.advanceTimersByTime(151))
    editor.getScrollWidth.mockReturnValue(200)
    expect(wheel(editorRoot, { deltaY: 20 }).defaultPrevented).toBe(true)
  })

  it('keeps an overflowing preview in a nested canvas from moving either canvas', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const nestedStore = getOrCreateCanvasStoreForPanel('nested-editor-scroll-test')
    releaseStore.push(() => releaseCanvasStoreForPanel('nested-editor-scroll-test'))
    const { store, el } = setupScene({ nestedStore })
    act(() => nestedStore.setState({ selection: ['node-A'], selectionActive: true }))
    useUIStore.setState({ activeTool: 'hand' })
    const preview = documentSurface(el.querySelector<HTMLElement>('[data-canvas-container]')!, true)
    Object.defineProperties(preview, { scrollHeight: { value: 300, configurable: true }, clientHeight: { value: 100 } })
    preview.scrollTop = 100
    expect(wheel(preview, { deltaY: -20 }).defaultPrevented).toBe(false)
    act(() => vi.advanceTimersByTime(151))
    preview.scrollTop = 0
    expect(wheel(preview, { deltaY: -20 }).defaultPrevented).toBe(false)
    pumpFrame()
    expect(nestedStore.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })
    act(() => vi.advanceTimersByTime(151))
    Object.defineProperty(preview, 'scrollHeight', { value: 100 })
    expect(wheel(preview, { deltaY: 20 }).defaultPrevented).toBe(true)
    pumpFrame()
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })
    expect(nestedStore.getState().viewportOffset.y).toBe(-20)
  })

  it.each(['overlay', 'outside'])('lets the %s question slideout scroll at either edge while preserving zoom', placement => {
    const { el } = setupScene()
    const slideout = document.createElement('div')
    slideout.dataset.questionSlideout = 'ws:agent'
    slideout.dataset.placement = placement
    const content = document.createElement('div')
    slideout.appendChild(content)
    el.appendChild(slideout)
    expect(wheel(content, { deltaY: -20 }).defaultPrevented).toBe(false)
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(false)
    expect(wheel(content, { deltaY: -20, metaKey: true }).defaultPrevented).toBe(true)
  })

  it('routes focused panel gestures by directional scrollability and keeps the destination until quiet', () => {
    vi.useFakeTimers()
    const { store, el } = setupScene()
    act(() => store.setState({ selection: ['node-A'], selectionActive: true }))
    const node = el.querySelector<HTMLElement>('[data-node-id="node-A"]')!
    const content = document.createElement('div')
    content.dataset.panelContent = ''
    content.style.overflowY = 'auto'
    Object.defineProperties(content, {
      scrollHeight: { value: 300 }, clientHeight: { value: 100 },
    })
    node.appendChild(content)

    // At the top, scrolling upward starts a canvas gesture.
    expect(wheel(content, { deltaY: -20 }).defaultPrevented).toBe(true)
    act(() => vi.advanceTimersByTime(151))
    // A downward gesture belongs to the panel, even after it reaches the end.
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(false)
    content.scrollTop = 200
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(false)
    act(() => vi.advanceTimersByTime(151))
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(true)
  })

  it('lets a nested horizontal scroller and a terminal using mouse reporting handle gestures', () => {
    vi.useFakeTimers()
    const { store, el } = setupScene()
    act(() => store.setState({ selection: ['node-A'], selectionActive: true }))
    const content = document.createElement('div')
    content.dataset.panelContent = ''
    const scroller = document.createElement('div')
    scroller.style.overflowX = 'auto'
    Object.defineProperties(scroller, { scrollWidth: { value: 300 }, clientWidth: { value: 100 } })
    content.appendChild(scroller)
    el.querySelector('[data-node-id="node-A"]')!.appendChild(content)
    expect(wheel(scroller, { deltaX: 20 }).defaultPrevented).toBe(false)
    act(() => vi.advanceTimersByTime(151))
    scroller.className = 'xterm enable-mouse-events'
    expect(wheel(scroller, { deltaY: 20 }).defaultPrevented).toBe(false)
  })

  it('pans over a focused panel whose content fits', () => {
    const { store, el } = setupScene()
    act(() => store.setState({ selection: ['node-A'], selectionActive: true }))
    const content = document.createElement('div')
    content.dataset.panelContent = ''
    el.querySelector('[data-node-id="node-A"]')!.appendChild(content)
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(true)
  })

  it('Cmd+trackpad-scroll zooms about the cursor: zoom changes, the canvas point under the cursor stays fixed', () => {
    const { store, el } = setupScene()
    const cursor = { x: 400, y: 300 }
    const before = store.getState()

    // deltaY -100 → target = 1 + 100*0.01*zoomSpeed = 2.0
    const e = wheel(el, { deltaY: -100, metaKey: true, clientX: cursor.x, clientY: cursor.y })
    expect(e.defaultPrevented).toBe(true)

    // Smooth zoom is rAF-driven; nothing applied synchronously beyond frame 0.
    pumpUntilIdle()

    const after = store.getState()
    expect(after.zoomLevel).toBeCloseTo(2.0, 6)
    // Anchor invariance: the canvas point under the cursor before == after.
    const canvasBefore = viewToCanvas(cursor, before.zoomLevel, before.viewportOffset)
    const canvasAfter = viewToCanvas(cursor, after.zoomLevel, after.viewportOffset)
    expect(canvasAfter.x).toBeCloseTo(canvasBefore.x, 6)
    expect(canvasAfter.y).toBeCloseTo(canvasBefore.y, 6)
    // Exact anchored offset: (400,300) at zoom 1/offset 0 → offset (-400,-300).
    expect(after.viewportOffset.x).toBeCloseTo(-400, 6)
    expect(after.viewportOffset.y).toBeCloseTo(-300, 6)
  })

  it('trackpad pinch (ctrlKey synthesized by Chromium) zooms about the cursor', () => {
    const { store, el } = setupScene()
    const cursor = { x: 100, y: 50 }

    wheel(el, { deltaY: -50, ctrlKey: true, clientX: cursor.x, clientY: cursor.y })
    pumpUntilIdle()

    const after = store.getState()
    expect(after.zoomLevel).toBeCloseTo(1.5, 6)
    const expected = anchoredOffset(cursor, 1, { x: 0, y: 0 }, 1.5)
    expect(after.viewportOffset.x).toBeCloseTo(expected.x, 6)
    expect(after.viewportOffset.y).toBeCloseTo(expected.y, 6)
  })

  it('clamps zoom at ZOOM_MAX (huge zoom-in) and ZOOM_MIN (huge zoom-out)', () => {
    const { store, el } = setupScene()

    // 1 + 1000*0.01 = 11 → clamped to ZOOM_MAX.
    wheel(el, { deltaY: -1000, metaKey: true, clientX: 200, clientY: 200 })
    pumpUntilIdle()
    expect(store.getState().zoomLevel).toBeCloseTo(ZOOM_MAX, 6)

    // From 3.0: 3 - 1000*0.01 = -7 → clamped to ZOOM_MIN.
    wheel(el, { deltaY: 1000, metaKey: true, clientX: 200, clientY: 200 })
    pumpUntilIdle()
    expect(store.getState().zoomLevel).toBeCloseTo(ZOOM_MIN, 6)
  })

  it('rapid zoom wheels accumulate from the in-flight target, not the live zoom', () => {
    const { store, el } = setupScene()

    // Two -50 deltas before any frame runs: 1.0 → target 1.5 → target 2.0.
    wheel(el, { deltaY: -50, metaKey: true, clientX: 300, clientY: 300 })
    wheel(el, { deltaY: -50, metaKey: true, clientX: 300, clientY: 300 })
    pumpUntilIdle()

    expect(store.getState().zoomLevel).toBeCloseTo(2.0, 6)
  })

  it('advances zoom by elapsed time so dropped frames do not slow the animation', () => {
    const delayed = setupScene()
    wheel(delayed.el, { deltaY: -100, metaKey: true, clientX: 300, clientY: 200 })
    pumpFrame(64)

    const elapsedFrames = 64 / (1000 / 60)
    const expectedEase = 1 - Math.pow(1 - 0.15, elapsedFrames)
    expect(delayed.store.getState().zoomLevel).toBeCloseTo(1 + expectedEase, 6)
  })

  it('plain trackpad two-finger scroll pans (rAF-throttled, deltas coalesced into one commit)', () => {
    const { store, el } = setupScene()

    // No modifiers, no wheelDeltaY, deltaMode 0 → classified as trackpad → pan.
    const e1 = wheel(el, { deltaX: 30, deltaY: 50 })
    expect(e1.defaultPrevented).toBe(true)
    expect(document.body.classList.contains('canvas-interacting')).toBe(true)

    // Second wheel before the frame fires — must coalesce into ONE rAF commit.
    wheel(el, { deltaX: -10, deltaY: 20 })
    expect(pendingRafCount()).toBe(1)
    // Nothing applied until the frame runs.
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })

    pumpFrame()
    // offset -= summed deltas: (30-10, 50+20) = (20, 70).
    expect(store.getState().viewportOffset).toStrictEqual({ x: -20, y: -70 })
    expect(store.getState().zoomLevel).toBe(1)

    // Throttle is drained — extra frames change nothing.
    pumpFrame()
    expect(store.getState().viewportOffset).toStrictEqual({ x: -20, y: -70 })
  })

  it('releases the canvas-interacting body class ~150ms after the wheel goes quiet', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { el } = setupScene()

    wheel(el, { deltaX: 0, deltaY: 40 })
    pumpFrame()
    expect(document.body.classList.contains('canvas-interacting')).toBe(true)

    // Another wheel within the quiet window re-arms the timer.
    act(() => vi.advanceTimersByTime(100))
    wheel(el, { deltaX: 0, deltaY: 10 })
    act(() => vi.advanceTimersByTime(100))
    expect(document.body.classList.contains('canvas-interacting')).toBe(true)

    act(() => vi.advanceTimersByTime(60)) // past 150ms since the last wheel
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  })

  // Requirement: REQ-034: When the pointer is over a floating quick chat, the app shall leave unmodified scrolling to the chat.
  it('T-U-26.2.31 an ordinary wheel over quick chat leaves the canvas camera in place', () => {
    const { store, el } = setupScene()
    const chat = document.createElement('section')
    chat.dataset.quickFloating = 'quick'
    el.append(chat)

    expect(wheel(chat, { deltaY: 100, wheelDeltaY: -120 }).defaultPrevented).toBe(false)
    pumpUntilIdle()
    expect(store.getState().zoomLevel).toBe(1)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })
  })

  it('physical mouse wheel zooms proportionally under the select tool', () => {
    const { store, el } = setupScene()
    const cursor = { x: 200, y: 150 }

    // wheelDeltaY ±120 + deltaX 0 → physical mouse notch → zoom, not pan.
    wheel(el, { deltaY: -100, wheelDeltaY: 120, clientX: cursor.x, clientY: cursor.y })
    pumpUntilIdle()

    const after = store.getState()
    // One notch: 1 * (1 + 0.15 * zoomSpeed) = 1.15, anchored at the cursor.
    expect(after.zoomLevel).toBeCloseTo(1.15, 6)
    const expected = anchoredOffset(cursor, 1, { x: 0, y: 0 }, 1.15)
    expect(after.viewportOffset.x).toBeCloseTo(expected.x, 6)
    expect(after.viewportOffset.y).toBeCloseTo(expected.y, 6)
  })

  it('physical mouse wheel PANS under the hand tool (no zoom)', () => {
    useUIStore.setState({ activeTool: 'hand' })
    const { store, el } = setupScene()

    wheel(el, { deltaY: 100, wheelDeltaY: -120 })
    pumpFrame()

    expect(store.getState().zoomLevel).toBe(1)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: -100 })
  })

  it('swallows wheel input while a marquee selection is in progress', () => {
    const { store, el } = setupScene()
    useUIStore.setState({ marquee: { startX: 0, startY: 0, currentX: 10, currentY: 10 } })

    const e = wheel(el, { deltaY: -100, metaKey: true, clientX: 100, clientY: 100 })

    expect(e.defaultPrevented).toBe(true)
    expect(pendingRafCount()).toBe(0)
    expect(store.getState().zoomLevel).toBe(1)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })
  })

  it('swallows wheel input while a dock-drag is active', () => {
    const { store, el } = setupScene()
    act(() => {
      useDragStore.setState({ isDragging: true })
    })

    const zoomWheel = wheel(el, { deltaY: -100, metaKey: true, clientX: 100, clientY: 100 })
    const panWheel = wheel(el, { deltaX: 20, deltaY: 30 })

    expect(zoomWheel.defaultPrevented).toBe(true)
    expect(panWheel.defaultPrevented).toBe(true)
    expect(pendingRafCount()).toBe(0)
    expect(store.getState().zoomLevel).toBe(1)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })
  })
})

// =============================================================================
// Pointer zoom shortcut
// =============================================================================

describe('pointer zoom shortcut', () => {
  it('moves the pointer with the same detail through rapid taps, manual movement, and blur', async () => {
    const { store, el } = setupScene({ zoom: 1 })
    store.getState().setContainerSize({ width: 800, height: 600 })
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 800, 600))
    let pointer = { x: 250, y: 175 }
    const move = vi.fn(async (previous: Point, next: Point) => {
      if (previous.x !== pointer.x || previous.y !== pointer.y) return null
      pointer = next
      return pointer
    })
    vi.stubGlobal('electronAPI', { windowCursorPosition: async () => pointer, windowMoveZoomPointer: move })
    const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => el })
    const detail = { x: 150, y: 125 }
    const expectTracking = () => {
      const view = store.getState().canvasToView(detail)
      expect(pointer.x).toBeCloseTo(100 + view.x)
      expect(pointer.y).toBeCloseTo(50 + view.y)
    }
    try {
      await zoomToPointer()
      pumpFrame()
      await Promise.resolve()
      expectTracking()
      expect(pointer.x).toBeGreaterThan(250)
      await zoomToPointer()
      pumpUntilIdle()
      await Promise.resolve()
      await Promise.resolve()
      expectTracking()
      expect(pointer).toStrictEqual({ x: 500, y: 350 })
      expect(store.getState().zoomLevel).toBeCloseTo(1.33 ** 2)

      pointer = { x: 300, y: 200 }
      await zoomToPointer()
      pumpFrame()
      await Promise.resolve()
      pointer = { x: 270, y: 180 }
      pumpFrame()
      await Promise.resolve()
      const manualStop = move.mock.calls.length
      pumpUntilIdle()
      expect(move).toHaveBeenCalledTimes(manualStop)
      expect(pointer).toStrictEqual({ x: 270, y: 180 })
      expect(store.getState().zoomLevel).toBeCloseTo(1.33 ** 3)

      await zoomToPointer()
      window.dispatchEvent(new Event('blur'))
      pumpUntilIdle()
      expect(move).toHaveBeenCalledTimes(manualStop)
      expect(store.getState().zoomLevel).toBe(ZOOM_MAX)
    } finally {
      if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest)
      else Reflect.deleteProperty(document, 'elementFromPoint')
    }
  })

  it('compounds 33% steps and centers the live pointer target on a scaled canvas', async () => {
    const offset = { x: 60, y: -40 }
    const { store, el } = setupScene({ zoom: 0.5, offset })
    store.getState().setContainerSize({ width: 800, height: 600 })
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 400, 300))
    const point = { x: 250, y: 175 }
    vi.stubGlobal('electronAPI', { windowCursorPosition: async () => point })
    const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => el })
    useSettingsStore.setState({ zoomSpeed: 2 })
    try {
      const pointer = { x: 300, y: 250 }
      const center = { x: 400, y: 300 }
      const expectCentered = (target: Point) => {
        const view = store.getState().canvasToView(target)
        expect(view.x).toBeCloseTo(center.x)
        expect(view.y).toBeCloseTo(center.y)
      }
      const firstPoint = store.getState().viewToCanvas(pointer)
      await zoomToPointer()
      pumpFrame()
      const secondPoint = store.getState().viewToCanvas(pointer)
      expect(secondPoint).not.toStrictEqual(firstPoint)
      await zoomToPointer()
      pumpUntilIdle()
      expect(store.getState().zoomLevel).toBeCloseTo(0.5 * 1.33 ** 2)
      expectCentered(secondPoint)

      const thirdPoint = store.getState().viewToCanvas(pointer)
      await zoomToPointer()
      pumpUntilIdle()
      expect(store.getState().zoomLevel).toBeCloseTo(0.5 * 1.33 ** 3)
      expectCentered(thirdPoint)

      await zoomToPointer()
      pumpFrame()
      store.getState().animateZoomTo(1.5)
      const interruptedZoom = store.getState().zoomLevel
      await zoomToPointer()
      pumpUntilIdle()
      expect(store.getState().zoomLevel).toBeCloseTo(interruptedZoom * 1.33)

      store.getState().setZoom(2.9)
      const cappedPoint = store.getState().viewToCanvas(pointer)
      await zoomToPointer()
      pumpUntilIdle()
      expect(store.getState().zoomLevel).toBe(ZOOM_MAX)
      expectCentered(cappedPoint)
      const pointAtMax = store.getState().viewToCanvas(pointer)
      await zoomToPointer()
      pumpUntilIdle()
      expect(store.getState().zoomLevel).toBe(ZOOM_MAX)
      expectCentered(pointAtMax)
    } finally {
      if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest)
      else Reflect.deleteProperty(document, 'elementFromPoint')
      useSettingsStore.setState({ zoomSpeed: 1 })
    }
  })
})

// =============================================================================
// 2. Right-click drag panning
// =============================================================================

describe('right-drag panning', () => {
  it('pans the viewport by the cursor delta past the threshold; release ends the pan', () => {
    const { store, el } = setupScene()

    rightDown(el, 100, 100)
    moveTo(el, 150, 130) // 58px — far past the 4px threshold
    expect(store.getState().viewportOffset).toStrictEqual({ x: 50, y: 30 })

    moveTo(el, 160, 120) // incremental: +10, -10
    expect(store.getState().viewportOffset).toStrictEqual({ x: 60, y: 20 })

    rightUp(el, 160, 120)
    // Dragged → no context menu, no coast (only 2 slow samples is fine, but
    // assert the pan state itself is torn down):
    const after = { ...store.getState().viewportOffset }
    moveTo(el, 400, 400) // mousemove after release must NOT pan
    expect(store.getState().viewportOffset).toStrictEqual(after)
  })

  it('sub-threshold movement still opens the context menu on release (viewport tracks the tiny delta 1:1)', () => {
    const { store, el, expose } = setupScene()

    rightDown(el, 100, 100)
    moveTo(el, 102, 101) // √5 ≈ 2.24px — below the 4px drag threshold
    // BUG?: the threshold only gates the context menu, not the pan itself —
    // the viewport already moved by the sub-threshold delta. Expected: a
    // movement that's too small to count as a "drag" arguably shouldn't pan at
    // all; actual: setViewportOffset runs on every mousemove while panning.
    // Documented as current behavior (the menu math below compensates exactly).
    expect(store.getState().viewportOffset).toStrictEqual({ x: 2, y: 1 })

    rightUp(el, 102, 101)

    // Not a drag → the canvas context menu opens at the release point...
    const menu = expose.current!.canvasContextMenu
    expect(menu).not.toBeNull()
    expect(menu!.x).toBe(102)
    expect(menu!.y).toBe(101)
    // ...and the canvasPoint accounts for the (slightly moved) offset:
    // ((102-2)/1, (101-1)/1) = the original press point.
    expect(menu!.canvasPoint).toStrictEqual({ x: 100, y: 100 })
    // The pan itself is torn down.
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  })

  it('does not open the context menu after a real drag', () => {
    const { el, expose } = setupScene()

    rightDown(el, 100, 100)
    moveTo(el, 200, 100)
    rightUp(el, 200, 100)

    expect(expose.current!.canvasContextMenu).toBeNull()
  })
})

// =============================================================================
// 2b. Marquee selection
// =============================================================================

const leftDown = (el: HTMLElement, x: number, y: number) => mouse(el, 'mousedown', 0, x, y)
const winMove = (x: number, y: number, buttons = 1) =>
  act(() => window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, buttons, bubbles: true })))
const winUp = (x: number, y: number) =>
  act(() =>
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: x, clientY: y, bubbles: true })),
  )

describe('marquee selection', () => {
  it('prevents native text selection only for presses on the canvas background', () => {
    const { el } = setupScene()
    const node = el.querySelector<HTMLElement>('[data-node-id]')!

    expect(leftDown(node, 100, 100).defaultPrevented).toBe(false)
    expect(leftDown(el, 100, 100).defaultPrevented).toBe(true)
    winUp(100, 100)
  })

  // Regression: the marquee must suppress iframe/webview/monaco/xterm hit-testing
  // (via the shared `canvas-interacting` body class) like every other canvas
  // gesture. Without it, the cursor crossing onto the FOCUSED panel — whose dim
  // overlay is pointer-events:none — lets that panel's content swallow the
  // window-level mousemove/mouseup, freezing and mis-selecting the marquee.
  it('holds canvas-interacting for the duration of a marquee drag', () => {
    const { el } = setupScene()

    leftDown(el, 100, 100)
    // A bare press (no drag yet) must not suppress panel hit-testing.
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)

    winMove(120, 120) // > 4px → the drag (and marquee) begins
    expect(document.body.classList.contains('canvas-interacting')).toBe(true)

    winMove(180, 160)
    expect(document.body.classList.contains('canvas-interacting')).toBe(true)

    winUp(180, 160)
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  })

  it('does not leave canvas-interacting set after a click without a drag', () => {
    const { el } = setupScene()

    leftDown(el, 100, 100)
    winUp(101, 101) // < 4px → not a drag
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  })

  it('allows pinch after creating a section when the selection target stops mouseup propagation', () => {
    const { el, store } = setupScene()
    seedNode(store, 'A', { x: 50, y: 50 }, { width: 60, height: 60 })
    seedNode(store, 'B', { x: 130, y: 130 }, { width: 60, height: 60 })
    leftDown(el, 10, 10)
    winMove(200, 200)
    el.addEventListener('mouseup', e => e.stopPropagation(), { once: true })
    mouse(el, 'mouseup', 0, 200, 200)
    expect(store.getState().selection).toStrictEqual(['A', 'B'])
    act(() => {
      store.setState({ sectionPrompt: { ids: store.getState().selection } })
      expect(saveName(store, 'Launch')).toBe(true)
      store.setState({ sectionPrompt: null })
    })
    wheel(el, { ctrlKey: true, deltaY: -25, clientX: 120, clientY: 120 })
    pumpUntilIdle()
    expect(store.getState().zoomLevel).toBeCloseTo(1.25)
    expect(store.getState().sections[0].memberNodeIds).toStrictEqual(['A', 'B'])
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  })

  it.each(['lost release', 'pointer cancellation'])('restores pinch over a section after %s', interruption => {
    const { el, store } = setupScene()
    const section = document.createElement('div')
    section.dataset.sectionId = 's'
    el.appendChild(section)
    leftDown(section, 10, 10)
    winMove(120, 120)
    const pinch = (deltaY: number) => {
      wheel(section, { ctrlKey: true, deltaY, clientX: 120, clientY: 120 })
      pumpUntilIdle()
      return store.getState().zoomLevel
    }
    expect(pinch(-25)).toBe(1)
    if (interruption === 'lost release') winMove(125, 125, 0)
    else act(() => { window.dispatchEvent(new Event('pointercancel')) })
    expect(pinch(-25)).toBeCloseTo(1.25)
    expect(pinch(25)).toBeCloseTo(1)
    expect(store.getState().selection).toStrictEqual([])
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  })

  it('releases canvas-interacting if the window blurs mid-marquee', () => {
    const { el } = setupScene()

    leftDown(el, 100, 100)
    winMove(140, 140)
    expect(document.body.classList.contains('canvas-interacting')).toBe(true)

    act(() => window.dispatchEvent(new Event('blur')))
    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  })

  it('releases canvas-interacting if the canvas unmounts mid-marquee', () => {
    const { el } = setupScene()

    leftDown(el, 100, 100)
    winMove(140, 140)
    expect(document.body.classList.contains('canvas-interacting')).toBe(true)

    act(() => root.render(<></>))

    expect(document.body.classList.contains('canvas-interacting')).toBe(false)
    expect(useUIStore.getState().marquee).toBeNull()
  })
})

// =============================================================================
// 2c. Marquee selection — the SELECTION RESULT (which nodes get selected).
//
// The canvas div's getBoundingClientRect is (0,0) under jsdom and the scene runs
// at zoom 1 / offset 0, so client coords map 1:1 to canvas coords. Node geometry
// is read straight from the store (canvasStoreApi.getState().nodes), so we seed
// nodes there and drag a box over them. rectsOverlap is half-open: a box whose
// edge merely touches a node's edge does NOT count as a hit.
// =============================================================================

function seedNode(
  store: StoreApi<CanvasStore>,
  id: string,
  origin: Point,
  size: { width: number; height: number },
) {
  act(() => {
    const created = store.getState().addNode(`panel-${id}`, 'editor', origin, size)
    store.setState((s) => {
      const node = s.nodes[created]
      if (!node) return s
      const next = { ...s.nodes }
      delete next[created]
      next[id] = { ...node, id, origin: { ...origin }, size: { ...size } }
      return { ...s, nodes: next }
    })
  })
  // addNode/seed leave a stale selection from the dedupe path; reset to a clean
  // empty, deactivated selection so each test starts from a known state.
  act(() => store.getState().clearSelection())
}

describe('marquee selection — result', () => {
  it('selects exactly the nodes the box overlaps, and leaves the rest alone', () => {
    const { store, el } = setupScene()
    seedNode(store, 'A', { x: 50, y: 50 }, { width: 60, height: 60 })   // inside the box
    seedNode(store, 'B', { x: 130, y: 130 }, { width: 60, height: 60 }) // partially inside
    seedNode(store, 'C', { x: 400, y: 400 }, { width: 60, height: 60 }) // far outside

    // Drag a box from (40,40) to (200,200): overlaps A fully and B partially.
    leftDown(el, 40, 40)
    winMove(60, 60) // > 4px → drag begins
    winMove(200, 200)
    winUp(200, 200)

    const sel = new Set(store.getState().selection)
    expect(sel.has('A')).toBe(true)
    expect(sel.has('B')).toBe(true)
    expect(sel.has('C')).toBe(false)
    // Pure selection → no active lead.
    expect(store.getState().selectionActive).toBe(false)
    expect(focusedNodeId(store.getState())).toBeNull()
  })

  it('a node the box does not reach is NOT selected (edge-touch is not an overlap)', () => {
    const { store, el } = setupScene()
    // Node B's left edge is at x=200; a box ending exactly at x=200 only touches it.
    seedNode(store, 'A', { x: 50, y: 50 }, { width: 60, height: 60 })
    seedNode(store, 'B', { x: 200, y: 50 }, { width: 60, height: 60 })

    leftDown(el, 40, 40)
    winMove(60, 60)
    winMove(200, 120) // right edge exactly at B's left edge
    winUp(200, 120)

    const sel = new Set(store.getState().selection)
    expect(sel.has('A')).toBe(true)
    expect(sel.has('B')).toBe(false)
  })

  it('a plain marquee REPLACES the prior selection', () => {
    const { store, el } = setupScene()
    seedNode(store, 'A', { x: 50, y: 50 }, { width: 60, height: 60 })
    seedNode(store, 'B', { x: 400, y: 400 }, { width: 60, height: 60 })
    act(() => store.getState().selectNodes(['B'], false)) // pre-existing selection

    // Box over A only (no shift) → selection becomes just {A}.
    leftDown(el, 40, 40)
    winMove(60, 60)
    winMove(150, 150)
    winUp(150, 150)

    expect(store.getState().selection).toStrictEqual(['A'])
  })

  it('shift-marquee is ADDITIVE — it unions with the existing selection', () => {
    const { store, el } = setupScene()
    seedNode(store, 'A', { x: 50, y: 50 }, { width: 60, height: 60 })
    seedNode(store, 'B', { x: 400, y: 400 }, { width: 60, height: 60 })
    act(() => store.getState().selectNodes(['B'], false)) // keep B selected

    // Shift held: box over A unions with {B}.
    act(() => el.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 40, clientY: 40, shiftKey: true, bubbles: true })))
    winMove(60, 60)
    winMove(150, 150)
    winUp(150, 150)

    expect(new Set(store.getState().selection)).toStrictEqual(new Set(['A', 'B']))
    expect(store.getState().selectionActive).toBe(false)
  })

  it('a bare click (no drag) on empty canvas clears the selection and unfocuses', () => {
    const { store, el } = setupScene()
    seedNode(store, 'A', { x: 50, y: 50 }, { width: 60, height: 60 })
    act(() => store.getState().focusNode('A')) // active selection
    expect(focusedNodeId(store.getState())).toBe('A')

    leftDown(el, 600, 600) // empty canvas, far from A
    winUp(601, 601) // < 4px → not a drag

    expect(store.getState().selection).toStrictEqual([])
    expect(store.getState().selectionActive).toBe(false)
    expect(focusedNodeId(store.getState())).toBeNull()
  })

  it('an empty-box marquee (no nodes overlapped) clears the selection', () => {
    const { store, el } = setupScene()
    seedNode(store, 'A', { x: 50, y: 50 }, { width: 60, height: 60 })
    act(() => store.getState().selectNodes(['A'], false))

    // Drag a box over empty space → nothing overlapped → selection cleared.
    leftDown(el, 500, 500)
    winMove(520, 520)
    winMove(600, 600)
    winUp(600, 600)

    expect(store.getState().selection).toStrictEqual([])
  })
})

// =============================================================================
// 3. Momentum / inertia
// =============================================================================

/** Fast right-drag along +x: three 30px samples 16ms apart. Leaves the store
 *  offset at (90, 0) and a coast rAF armed. */
function flickRight(el: HTMLElement) {
  rightDown(el, 100, 100)
  fakeNow += 16
  moveTo(el, 130, 100)
  fakeNow += 16
  moveTo(el, 160, 100)
  fakeNow += 16
  moveTo(el, 190, 100)
  fakeNow += 2
  rightUp(el, 190, 100)
}

describe('momentum / inertia', () => {
  it('coasts after a fast right-drag release and decays to a stop', () => {
    const { store, el } = setupScene()

    flickRight(el)
    // Release itself doesn't move the viewport; the coast loop is armed.
    expect(store.getState().viewportOffset.x).toBe(90)
    expect(pendingRafCount()).toBe(1)

    pumpFrame()
    const afterOneFrame = store.getState().viewportOffset.x
    expect(afterOneFrame).toBeGreaterThan(90) // still moving in the fling direction
    expect(store.getState().viewportOffset.y).toBe(0)

    const frames = pumpUntilIdle()
    const settled = store.getState().viewportOffset.x
    expect(settled).toBeGreaterThan(afterOneFrame) // kept coasting...
    expect(frames).toBeGreaterThan(2) // ...over multiple frames
    expect(pendingRafCount()).toBe(0) // ...and stopped on its own

    // Dead after settling: more frames change nothing.
    pumpFrame()
    pumpFrame()
    expect(store.getState().viewportOffset.x).toBe(settled)
  })

  it('a release after a pause (stale velocity samples) does NOT coast', () => {
    const { store, el } = setupScene()

    rightDown(el, 100, 100)
    fakeNow += 16
    moveTo(el, 130, 100)
    fakeNow += 16
    moveTo(el, 160, 100)
    fakeNow += 200 // hold still — samples are now older than the 100ms window
    rightUp(el, 160, 100)

    expect(pendingRafCount()).toBe(0)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 60, y: 0 })
  })

  it('a slow / single-sample drag does NOT coast', () => {
    const { el } = setupScene()

    rightDown(el, 100, 100)
    fakeNow += 16
    moveTo(el, 150, 100) // one sample only
    rightUp(el, 150, 100)

    expect(pendingRafCount()).toBe(0)
  })

  it('starting a NEW right-drag mid-coast kills the momentum immediately', () => {
    const { store, el } = setupScene()

    flickRight(el)
    pumpFrame()
    pumpFrame()
    expect(pendingRafCount()).toBe(1) // coast still alive

    rightDown(el, 500, 500) // new pan begins
    expect(pendingRafCount()).toBe(0) // inertia rAF cancelled on the spot

    const frozen = { ...store.getState().viewportOffset }
    pumpFrame()
    pumpFrame()
    expect(store.getState().viewportOffset).toStrictEqual(frozen) // no fighting

    // The new drag still pans normally.
    moveTo(el, 510, 505)
    expect(store.getState().viewportOffset).toStrictEqual({ x: frozen.x + 10, y: frozen.y + 5 })
    rightUp(el, 510, 505)
  })

  it('a zoom wheel mid-coast kills the momentum: the final state is purely zoom-anchored', () => {
    const { store, el } = setupScene()

    flickRight(el)
    pumpFrame()
    pumpFrame()
    expect(pendingRafCount()).toBe(1)

    // Capture the state at the moment the zoom starts; if inertia kept
    // running, the final offset would deviate from the pure zoom anchor.
    const atWheel = store.getState()
    const cursor = { x: 400, y: 300 }
    wheel(el, { deltaY: -100, metaKey: true, clientX: cursor.x, clientY: cursor.y })
    pumpUntilIdle()

    const after = store.getState()
    expect(after.zoomLevel).toBeCloseTo(2.0, 6)
    const expected = anchoredOffset(cursor, atWheel.zoomLevel, atWheel.viewportOffset, 2.0)
    expect(after.viewportOffset.x).toBeCloseTo(expected.x, 6)
    expect(after.viewportOffset.y).toBeCloseTo(expected.y, 6)
  })
})

// =============================================================================
// 4. Lifecycle — unmount mid-animation
// =============================================================================

describe('lifecycle', () => {
  it('unmounting mid-coast cancels the rAF: no further viewport updates, no errors', () => {
    const errorSpy = vi.spyOn(console, 'error')
    const { store, el } = setupScene()

    flickRight(el)
    pumpFrame()
    expect(pendingRafCount()).toBe(1)

    act(() => root.unmount())
    rootUnmounted = true

    expect(pendingRafCount()).toBe(0) // coast handle cancelled by the unmount cleanup
    const frozen = { ...store.getState().viewportOffset }
    pumpFrame()
    pumpFrame()
    expect(store.getState().viewportOffset).toStrictEqual(frozen)
    // No act()/unmounted-update warnings (ignore unrelated one-time deprecation
    // notices, which would otherwise make this order-dependent).
    const offending = errorSpy.mock.calls.filter(
      (args) => String(args[0]).includes('act(') || String(args[0]).includes('unmounted'),
    )
    expect(offending).toStrictEqual([])
  })

  it('unmounting mid smooth-zoom cancels the rAF and freezes the zoom', () => {
    const { store, el } = setupScene()

    wheel(el, { deltaY: -100, metaKey: true, clientX: 400, clientY: 300 })
    pumpFrame()
    pumpFrame()
    const midZoom = store.getState().zoomLevel
    expect(midZoom).toBeGreaterThan(1)
    expect(midZoom).toBeLessThan(2)
    expect(pendingRafCount()).toBe(1)

    act(() => root.unmount())
    rootUnmounted = true

    expect(pendingRafCount()).toBe(0)
    pumpFrame()
    expect(store.getState().zoomLevel).toBe(midZoom)
  })
})

// =============================================================================
// 5. Context menu
// =============================================================================

describe('context menu', () => {
  it('right-click without drag converts the click point to canvas space under non-default zoom/offset', () => {
    const { el, expose } = setupScene({ zoom: 2, offset: { x: 50, y: -20 } })

    rightDown(el, 300, 200)
    rightUp(el, 300, 200) // no movement

    const menu = expose.current!.canvasContextMenu
    expect(menu).not.toBeNull()
    // Screen coords pass through untouched.
    expect(menu!.x).toBe(300)
    expect(menu!.y).toBe(200)
    // canvasPoint = (view - offset) / zoom = ((300-50)/2, (200+20)/2).
    expect(menu!.canvasPoint).toStrictEqual({ x: 125, y: 110 })

    act(() => expose.current!.closeCanvasContextMenu())
    expect(expose.current!.canvasContextMenu).toBeNull()
  })

  it.each(['body', 'tab', 'grab strip', 'terminal', 'Control-click'])(
    'opens only the selection menu on a selected %s, even when the release target changes',
    surface => {
      const { store, el, expose } = setupScene()
      const node = el.querySelector<HTMLElement>('[data-node-id]')!
      const target = surface === 'terminal' ? node.querySelector<HTMLElement>('[data-filedrop-id]')! : document.createElement('div')
      if (surface !== 'terminal') node.append(target)
      if (surface === 'tab') target.setAttribute('role', 'tab')
      if (surface === 'grab strip') target.dataset.nodeGrabStrip = ''
      const selection = ['node-B', 'node-A']
      store.setState({ selection, selectionActive: false })
      const individual = vi.fn()
      target.addEventListener('mousedown', individual)
      target.addEventListener('contextmenu', individual)
      const ctrlKey = surface === 'Control-click'
      const button = ctrlKey ? 0 : 2
      act(() => {
        for (const type of ['mousedown', 'contextmenu']) {
          target.dispatchEvent(new MouseEvent(type, { button, ctrlKey, clientX: 40, clientY: 50, bubbles: true, cancelable: true }))
        }
      })
      expect(individual).not.toHaveBeenCalled()
      expect(expose.current!.canvasContextMenu).toBeNull()
      mouse(el, 'mouseup', button, 40, 50)
      expect(expose.current!.canvasContextMenu).toMatchObject({ selectionOnly: true, selection })
      expect(expose.current!.terminalContextMenu).toBeNull()
      expect(store.getState().selection).toStrictEqual(selection)
      expect(document.body.classList.contains('canvas-interacting')).toBe(false)
    },
  )

  it('keeps group right-drag as pan and preserves other windows’ own menus', () => {
    const { store, el, expose } = setupScene()
    const node = el.querySelector<HTMLElement>('[data-node-id]')!
    store.setState({ selection: ['node-A', 'node-B'] })
    rightDown(node, 50, 50)
    moveTo(node, 90, 60)
    rightUp(node, 90, 60)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 40, y: 10 })
    expect(expose.current!.canvasContextMenu).toBeNull()
    store.setState({ selection: ['node-B', 'node-C'] })
    const individual = vi.fn()
    node.addEventListener('contextmenu', individual)
    rightDown(node, 50, 50)
    mouse(node, 'contextmenu', 2, 50, 50)
    rightUp(node, 50, 50)
    expect(individual).toHaveBeenCalledOnce()
    expect(expose.current!.canvasContextMenu).toBeNull()
  })

  it('right-click on a node does NOT open the canvas background menu', () => {
    const { expose } = setupScene()
    const node = container.querySelector<HTMLElement>('[data-testid="node"]')!

    rightDown(node, 50, 50)
    rightUp(node, 50, 50)

    expect(expose.current!.canvasContextMenu).toBeNull()
  })

  it('routes a terminal click to the pane under the press, even when pan styling changes the release target', () => {
    const { expose } = setupScene({ zoom: 1.5 })
    const node = container.querySelector<HTMLElement>('[data-testid="node"]')!
    const right = node.querySelector<HTMLElement>('[data-filedrop-id="right"]')!

    rightDown(right, 200, 70)
    rightUp(node, 200, 70)

    expect(expose.current!.terminalContextMenu).toStrictEqual({ panelId: 'right', body: right, x: 200, y: 70 })
    expect(expose.current!.canvasContextMenu).toBeNull()
  })

  it('pans when right-dragging over a terminal without opening a menu', () => {
    const { store, el, expose } = setupScene()
    const left = el.querySelector<HTMLElement>('[data-filedrop-id="left"]')!

    rightDown(left, 80, 70)
    moveTo(el, 115, 90)
    rightUp(el, 115, 90)

    expect(store.getState().viewportOffset).toStrictEqual({ x: 35, y: 20 })
    expect(expose.current!.terminalContextMenu).toBeNull()
    expect(expose.current!.canvasContextMenu).toBeNull()
  })

  it('handles macOS Control-click before xterm can clear the selection', () => {
    const { el, expose } = setupScene()
    const left = el.querySelector<HTMLElement>('[data-filedrop-id="left"]')!
    const terminalMouseDown = vi.fn()
    left.addEventListener('mousedown', terminalMouseDown)

    act(() => {
      left.dispatchEvent(new MouseEvent('mousedown', { button: 0, ctrlKey: true, clientX: 80, clientY: 70, bubbles: true }))
    })
    mouse(left, 'mouseup', 0, 80, 70)

    expect(terminalMouseDown).not.toHaveBeenCalled()
    expect(expose.current!.terminalContextMenu?.panelId).toBe('left')
  })

  it('suppresses the native contextmenu event', () => {
    const { el } = setupScene()
    let prevented = false
    act(() => {
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      el.dispatchEvent(e)
      prevented = e.defaultPrevented
    })
    expect(prevented).toBe(true)
  })
})

// -----------------------------------------------------------------------------
// Sanity for the harness itself: the menu state must be a fresh snapshot, so a
// stale `expose.current` would invalidate the assertions above.
// -----------------------------------------------------------------------------

test('expose ref tracks re-renders (harness sanity)', () => {
  const { expose } = setupScene()
  expect(expose.current).not.toBeNull()
  expect(typeof expose.current!.handleWheel).toBe('function')
  expect(expose.current!.canvasContextMenu).toBeNull()
})

// =============================================================================
// Always-On Server Fixes REQ-013 AC1–AC4 — Test Plan T-I-23.3.16. On a watching
// screen (the workspace root carries `data-watching`, no panel is focused), the
// wheel over a panel that can scroll goes to that panel; over one that can't, or
// at its edge, it pans the canvas; pinch and ⌘ / Ctrl + wheel zoom. Nothing
// flashes the strip. A browser picture's wheel is left to the picture (its own
// refusal is T-I-23.3.22).
// =============================================================================

describe('T-I-23.3.16 the wheel while watching (REQ-013)', () => {
  function watchingScene() {
    const scene = setupScene()
    container.setAttribute('data-watching', '')
    const node = scene.el.querySelector<HTMLElement>('[data-node-id="node-A"]')!
    const content = document.createElement('div')
    content.dataset.panelContent = ''
    content.style.overflowY = 'auto'
    node.appendChild(content)
    return { ...scene, content }
  }
  const scrollsTo = (content: HTMLElement, scrollHeight: number) =>
    Object.defineProperties(content, { scrollHeight: { value: scrollHeight, configurable: true }, clientHeight: { value: 100, configurable: true } })
  afterEach(() => { container.removeAttribute('data-watching') })

  it('over an unfocused panel that can scroll, the panel scrolls: the canvas is left alone (AC1)', async () => {
    vi.useFakeTimers()
    const { store, content } = watchingScene()
    const { useControlStore } = await import('../lib/workspace/workspaceControl')
    expect(focusedNodeId(store.getState())).toBeNull()
    scrollsTo(content, 300)
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(false)
    pumpFrame()
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('at the panel\'s edge, or over one whose content fits, the canvas pans (AC2)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { store, content } = watchingScene()
    useUIStore.setState({ activeTool: 'hand' })
    scrollsTo(content, 300)
    content.scrollTop = 0
    expect(wheel(content, { deltaY: -20 }).defaultPrevented).toBe(true)
    pumpFrame()
    expect(store.getState().viewportOffset.y).not.toBe(0)
    act(() => vi.advanceTimersByTime(151))
    scrollsTo(content, 100)
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(true)
  })

  it('⌘ + wheel and a pinch over a panel zoom the canvas (AC3)', () => {
    const { store, content } = watchingScene()
    scrollsTo(content, 300)
    expect(wheel(content, { deltaY: -100, metaKey: true, clientX: 400, clientY: 300 }).defaultPrevented).toBe(true)
    pumpUntilIdle()
    const afterCommand = store.getState().zoomLevel
    expect(afterCommand).toBeGreaterThan(1)
    expect(wheel(content, { deltaY: -10, ctrlKey: true, clientX: 400, clientY: 300 }).defaultPrevented).toBe(true)
    pumpUntilIdle()
    expect(store.getState().zoomLevel).toBeGreaterThan(afterCommand)
  })

  it('over a browser picture, the wheel is the picture\'s, never the canvas\'s (AC4)', () => {
    vi.useFakeTimers()
    const { store, content } = watchingScene()
    const picture = document.createElement('div')
    picture.setAttribute('data-browser-picture-box', '')
    content.appendChild(picture)
    expect(wheel(picture, { deltaY: 20 }).defaultPrevented).toBe(false)
    pumpFrame()
    expect(store.getState().viewportOffset).toStrictEqual({ x: 0, y: 0 })
  })

  it('not watching, the same unfocused panel doesn\'t take the wheel: the canvas moves', () => {
    vi.useFakeTimers()
    const { content } = watchingScene()
    container.removeAttribute('data-watching')
    scrollsTo(content, 300)
    expect(wheel(content, { deltaY: 20 }).defaultPrevented).toBe(true)
  })
})

describe('clicking the canvas background', () => {
  it('T-U-001 a plain click makes the section under it active, and a click on open canvas clears the active section', () => {
    const { store, el } = setupScene()
    act(() => store.setState({
      sections: [{ id: 's', name: 'Launch', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 400, h: 300 }, memberNodeIds: [] }],
      activeSectionId: 's',
    }))
    mouse(el, 'mousedown', 0, 600, 600)
    mouse(el, 'mouseup', 0, 600, 600)
    expect(store.getState().activeSectionId).toBeNull()
    mouse(el, 'mousedown', 0, 100, 100)
    mouse(el, 'mouseup', 0, 100, 100)
    expect(store.getState().activeSectionId).toBe('s')
  })
})
