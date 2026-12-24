import { describe, expect, it, test } from 'vitest'
import { createCanvasStore } from '../../stores/canvasStore'
import { createCanvasOps } from './canvasBridge'
import { panToShow } from '../../stores/canvas/focusFraming'

describe('createCanvasOps background placement', () => {
  it('adds a node without changing selection, focus epoch, or camera', () => {
    const store = createCanvasStore()
    store.getState().addNode('selected-panel', 'editor', { x: 10, y: 20 })
    store.setState({ viewportOffset: { x: 123, y: 456 }, zoomLevel: 0.75, focusEpoch: 9 })
    const before = store.getState()

    createCanvasOps(store).addNodeAndFocus('background-browser', 'browser', undefined, undefined, false)

    const after = store.getState()
    expect(after.nodeForPanel('background-browser')).toBeTruthy()
    expect(after.selection).toStrictEqual(before.selection)
    expect(after.selectionActive).toBe(before.selectionActive)
    expect(after.focusEpoch).toBe(before.focusEpoch)
    expect(after.viewportOffset).toStrictEqual(before.viewportOffset)
    expect(after.zoomLevel).toBe(before.zoomLevel)
  })
})

test('preserves a background view when exact placement must move offscreen', () => {
  const store = createCanvasStore()
  const size = { width: 800, height: 500 }
  const origin = { x: 0, y: 0 }
  store.getState().setContainerSize(size)
  store.getState().addNode('source', 'editor', origin, size, true)
  const before = store.getState()
  createCanvasOps(store).addNodeAndFocus('background', 'browser', origin, size, false, true)
  expect(store.getState().zoomLevel).toBe(before.zoomLevel)
  expect(store.getState().viewportOffset).toStrictEqual(before.viewportOffset)
})

test('T-U-007 forwards explicit sections and clears them on legacy load', () => {
  const store = createCanvasStore()
  const bridge = createCanvasOps(store)
  const section = {
    id: 'one', name: 'Design', appearance: 'outline' as const, colorKey: 'blue' as const,
    bounds: { x: 10, y: 20, w: 300, h: 300 }, memberNodeIds: [],
  }
  bridge.loadWorkspaceCanvas({}, { x: 0, y: 0 }, 1, [section])
  expect(store.getState().sections).toStrictEqual([section])
  bridge.loadWorkspaceCanvas({}, { x: 0, y: 0 }, 1)
  expect(store.getState().sections).toStrictEqual([])
})

test('T-E-002 a pin that must not take focus is still revealed when it has to land outside the view', () => {
  const store = createCanvasStore()
  const size = { width: 800, height: 500 }
  const origin = { x: 0, y: 0 }
  store.getState().setContainerSize(size)
  const source = store.getState().addNode('source', 'editor', origin, size, true)
  store.getState().selectNodes([source])
  const before = store.getState()
  createCanvasOps(store).addNodeAndFocus('pinned', 'contextReadout', origin, size, false, true, true)
  const after = store.getState()
  const pinned = after.nodeForPanel('pinned')!
  // The view widened to include the new window, which landed clear of the source.
  expect(after.zoomLevel).toBeLessThan(before.zoomLevel)
  const view = { x: -after.viewportOffset.x / after.zoomLevel, y: -after.viewportOffset.y / after.zoomLevel, w: size.width / after.zoomLevel, h: size.height / after.zoomLevel }
  const node = after.nodes[pinned]
  expect(node.origin.x >= view.x - 0.5 && node.origin.x + node.size.width <= view.x + view.w + 0.5).toBe(true)
  expect(node.origin.y >= view.y - 0.5 && node.origin.y + node.size.height <= view.y + view.h + 0.5).toBe(true)
  // Focus and selection stay with the window the user was on.
  expect(after.selection).toStrictEqual(before.selection)
  expect(after.focusEpoch).toBe(before.focusEpoch)
})

describe("T-E-002 a user's own pin is revealed by moving the view just enough, at the current zoom", () => {
  const container = { width: 1400, height: 900 }
  const readout = { width: 520, height: 560 }
  function pinBeside(size = readout, at = { x: 0, y: 0 }) {
    const store = createCanvasStore()
    store.getState().setContainerSize(container)
    // Four windows fill the view, so the pin has to land outside it.
    const ids = [[0, 0], [700, 0], [0, 440], [700, 440]].map(([x, y], i) => store.getState().addNode('w' + i, 'editor', { x, y }, { width: 680, height: 420 }, true))
    store.getState().selectNodes([ids[0]])
    const before = store.getState()
    createCanvasOps(store).addNodeAndFocus('pinned', 'contextReadout', at, size, false, true, 'pan')
    const after = store.getState()
    const node = after.nodes[after.nodeForPanel('pinned')!]
    const screen = {
      left: node.origin.x * after.zoomLevel + after.viewportOffset.x,
      top: node.origin.y * after.zoomLevel + after.viewportOffset.y,
      right: (node.origin.x + node.size.width) * after.zoomLevel + after.viewportOffset.x,
      bottom: (node.origin.y + node.size.height) * after.zoomLevel + after.viewportOffset.y,
    }
    return { before, after, screen }
  }

  it('keeps the zoom and shows the whole pin 14 px clear of the edges and clear of the toolbar', () => {
    const { before, after, screen } = pinBeside()
    expect(after.zoomLevel).toBe(before.zoomLevel)
    expect(after.viewportOffset).not.toStrictEqual(before.viewportOffset)
    expect(screen.left).toBeGreaterThanOrEqual(14 - 1e-6)
    expect(screen.top).toBeGreaterThanOrEqual(14 - 1e-6)
    expect(screen.right).toBeLessThanOrEqual(container.width - 14 + 1e-6)
    expect(screen.bottom).toBeLessThanOrEqual(container.height - 14 - 70 + 1e-6)
    // Just enough: one edge of the pin sits on the clearance line.
    expect([screen.left - 14, screen.top - 14, container.width - 14 - screen.right, container.height - 84 - screen.bottom].some((gap) => Math.abs(gap) < 1e-6)).toBe(true)
    expect(after.selection).toStrictEqual(before.selection)
    expect(after.focusEpoch).toBe(before.focusEpoch)
  })

  it('leaves the camera alone when the pin lands in view', () => {
    const store = createCanvasStore()
    store.getState().setContainerSize(container)
    const before = store.getState()
    createCanvasOps(store).addNodeAndFocus('pinned', 'contextReadout', { x: 100, y: 100 }, readout, false, true, 'pan')
    expect(store.getState().zoomLevel).toBe(before.zoomLevel)
    expect(store.getState().viewportOffset).toStrictEqual(before.viewportOffset)
  })

  it('widens the view only when the pin cannot fit at the current zoom', () => {
    const { before, after } = pinBeside({ width: 520, height: 1000 })
    expect(after.zoomLevel).toBeLessThan(before.zoomLevel)
  })

  it('a pin below the view stops 14 px above the toolbar band; one to the left stops 14 px from the edge', () => {
    const view = { width: 1400, height: 900 }
    const below = panToShow({ origin: { x: 100, y: 1200 }, size: readout }, 0.8, { x: 0, y: 0 }, view)!
    expect(below.zoom).toBe(0.8)
    expect(below.offset.x).toBe(0)
    expect((1200 + readout.height) * 0.8 + below.offset.y).toBeCloseTo(900 - 70 - 14, 6)
    const left = panToShow({ origin: { x: -900, y: 100 }, size: readout }, 0.8, { x: 0, y: 0 }, view)!
    expect(-900 * 0.8 + left.offset.x).toBeCloseTo(14, 6)
    expect(left.offset.y).toBe(0)
    expect(panToShow({ origin: { x: 0, y: 0 }, size: { width: 520, height: 1100 } }, 0.8, { x: 0, y: 0 }, view)).toBeNull()
  })
})
