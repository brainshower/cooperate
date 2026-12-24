// New window placement — camera changes across the picker, direct placement, Files and navigation
// Test Plan: hotkey-review §4.4.1
// @vitest-environment jsdom
import { assert, afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import { getActivePanelId, setActivePanel } from '../../lib/activePanel'
import { browserCreationPlacement } from '../../lib/browser/browserCreationPlacement'
import { createCanvasOps } from '../../lib/canvas/canvasBridge'
import { releaseWorkspaceDockStore } from '../../lib/workspace/dockRegistry'
import { createBrowserTabBeside, panelStack } from '../../lib/workspace/panelStack'
import { unregisterNodeDockStore } from '../../panels/nodeDockRegistry'
import { openExplorerFiles } from '../../sidebar/openExplorerFiles'
import { useAppStore } from '../appStore'
import { createDefaultWorkspace } from '../appStore/helpers'
import { createCanvasStore, getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../canvasStore'
import { focusedNodeId } from './selectionModel'

const view = { width: 1200, height: 800 }
const offset = { x: 120, y: -40 }
const size = { width: 640, height: 400 }

function canvas(zoom: number) {
  const store = createCanvasStore()
  store.getState().setContainerSize(view)
  store.getState().setZoomAndOffset(zoom, offset)
  return store
}

function seeded(zoom: number) {
  const store = canvas(zoom)
  const seed = store.getState().addNode('seed', 'terminal', { x: 0, y: 0 }, size)
  store.getState().focusNode(seed)
  return store
}

function centre(store: ReturnType<typeof createCanvasStore>, panelId: string) {
  const state = store.getState()
  const frame = state.viewFrame(state.nodeForPanel(panelId)!)!
  return { x: frame.origin.x + frame.size.width / 2, y: frame.origin.y + frame.size.height / 2 }
}

beforeEach(() => {
  // The store applies the end of a camera move immediately without a frame clock.
  vi.stubGlobal('requestAnimationFrame', undefined)
})

// Requirement: REQ-021: When the user places a window, the view shall centre it using the zoom before placement.
describe('T-I-27C.7.01 new windows centre at actual size or the higher pre-picker zoom', () => {
  it('opens the first terminal at actual size', () => {
    const store = canvas(0.4)
    store.getState().beginPlacement('first', 'terminal')
    expect(store.getState().zoomLevel).toBe(1)
    expect(centre(store, 'first')).toStrictEqual({ x: 600, y: 400 })
  })

  it.each([
    { path: 'numbered', commit: (store: ReturnType<typeof seeded>) => store.getState().commitPlacement(0) },
    { path: 'free', commit: (store: ReturnType<typeof seeded>) => store.getState().commitFreePlacement({ x: 1800, y: 600 }) },
  ])('opens a $path placement at actual size', ({ commit }) => {
    const store = seeded(0.4)
    store.getState().beginPlacement('next', 'terminal')
    const id = commit(store)
    expect(store.getState().zoomLevel).toBe(1)
    expect(centre(store, 'next')).toStrictEqual({ x: 600, y: 400 })
    expect(focusedNodeId(store.getState())).toBe(id)
  })

  it('keeps the zoom from before the picker when the user replaces a pending placement', () => {
    const store = seeded(1.5)
    store.getState().beginPlacement('first', 'editor')
    expect(store.getState().zoomLevel).toBeLessThan(1.5)
    store.getState().beginPlacement('second', 'terminal')
    store.getState().commitPlacement(0)
    expect(store.getState().zoomLevel).toBe(1.5)
    expect(centre(store, 'second')).toStrictEqual({ x: 600, y: 400 })
  })

  it.each(['kanban', 'map'] as const)('centres a %s created from the canvas menu at padded fit', type => {
    const store = seeded(0.4)
    const point = { x: 2000, y: 500, fromCanvasMenu: true }
    createCanvasOps(store).addNodeAndFocus('menu', type, point, { width: 1800, height: 800 })
    expect(store.getState().zoomLevel).toBeCloseTo(0.6)
    expect(centre(store, 'menu')).toStrictEqual({ x: 600, y: 400 })
  })
})

// Requirement: REQ-021: When the user cancels placement, the view shall return to its position and zoom before the picker.
test('T-I-27C.7.02 cancelling a replacement picker restores the original camera', () => {
  const store = seeded(1.5)
  store.getState().beginPlacement('first', 'editor')
  store.getState().beginPlacement('second', 'terminal')
  expect(store.getState().zoomLevel).toBeLessThan(1.5)

  store.getState().cancelPlacement()
  expect(store.getState().zoomLevel).toBe(1.5)
  expect(store.getState().viewportOffset).toStrictEqual(offset)
})

// Requirement: REQ-021: When an agent or extension opens a window in the background, the view shall keep its position and zoom.
test.each(['browser', 'extension'] as const)('T-I-27C.7.03 opening a background %s leaves the view unchanged', type => {
  const store = seeded(0.4)
  createCanvasOps(store).addNodeAndFocus('background', type, { x: 4500, y: 3000 }, size, false)
  expect(store.getState().nodeForPanel('background')).not.toBeNull()
  expect(store.getState().zoomLevel).toBe(0.4)
  expect(store.getState().viewportOffset).toStrictEqual(offset)
})

describe('workspace windows', () => {
  const initial = useAppStore.getState()
  const active = getActivePanelId()
  const wsId = 'placement'
  let canvasId: string

  beforeEach(() => {
    const workspace = createDefaultWorkspace('Placement', '', wsId)
    useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: wsId })
    canvasId = useAppStore.getState().createCanvas(wsId)
    const store = getOrCreateCanvasStoreForPanel(canvasId)
    store.getState().setContainerSize(view)
    store.getState().setZoomAndOffset(0.4, offset)
    setActivePanel(canvasId)
  })

  afterEach(() => {
    for (const id of Object.keys(getOrCreateCanvasStoreForPanel(canvasId).getState().nodes)) unregisterNodeDockStore(canvasId, id)
    setActivePanel(active)
    releaseCanvasStoreForPanel(canvasId)
    releaseWorkspaceDockStore(wsId)
    useAppStore.setState(initial, true)
  })

  // Requirement: REQ-021 AC6. A background browser outside the viewport shall preserve the camera.
  it('T-I-27C.7.07 opening a large background browser does not frame its offscreen destination', () => {
    const store = getOrCreateCanvasStoreForPanel(canvasId)
    store.getState().setZoomAndOffset(1.5, offset)
    const creation = browserCreationPlacement(wsId, { target: 'canvas', canvasPanelId: canvasId, focus: false }, { width: 1280, height: 800 })
    assert('placement' in creation)
    const id = useAppStore.getState().createBrowser(wsId, 'about:blank', { x: 6500, y: 5000 }, creation.placement)
    expect(store.getState().nodeForPanel(id)).not.toBeNull()
    expect(store.getState().viewportOffset).toStrictEqual(offset)
    expect(store.getState().zoomLevel).toBe(1.5)
  })

  // Requirement: REQ-021: When the user goes to an existing window or adds a tab with its plus button, the view shall keep its zoom.
  it('T-I-27C.7.04 navigation and adding a browser tab preserve the zoom', () => {
    const store = getOrCreateCanvasStoreForPanel(canvasId)
    const browser = useAppStore.getState().createBrowser(wsId)
    const id = store.getState().nodeForPanel(browser)!
    store.getState().setZoomAndOffset(0.4, { x: 700, y: 800 })
    store.getState().unfocus()

    store.getState().focusAndCenter(id)
    expect(focusedNodeId(store.getState())).toBe(id)
    expect(store.getState().zoomLevel).toBe(0.4)

    const tab = createBrowserTabBeside(wsId, browser)
    expect(panelStack(wsId, browser)?.stack.panelIds).toStrictEqual([browser, tab])
    expect(store.getState().zoomLevel).toBe(0.4)
  })

  // Requirement: REQ-021: When Files opens a new window, the view shall apply actual size only on creation and preserve the zoom on later reveals.
  it('T-I-27C.7.05 opens a file at actual size and reveals it later at the current zoom', async () => {
    const store = getOrCreateCanvasStoreForPanel(canvasId)
    await openExplorerFiles(wsId, ['notes.ts'])
    const [node] = Object.values(store.getState().nodes)
    expect(store.getState().zoomLevel).toBe(1)
    store.getState().setZoomAndOffset(0.4, { x: 700, y: 800 })
    store.getState().unfocus()

    await openExplorerFiles(wsId, ['notes.ts'])
    expect(Object.keys(store.getState().nodes)).toStrictEqual([node.id])
    expect(focusedNodeId(store.getState())).toBe(node.id)
    expect(store.getState().zoomLevel).toBe(0.4)
  })
})

// Requirement: REQ-021: After opening at actual size, Zoom to Selection shall fill the view with the window and Zoom to Fit shall show both windows again.
test('T-I-27C.7.06 zoom to selection fills the view after placement and zoom to fit steps back out', () => {
  const store = seeded(0.4)
  store.getState().beginPlacement('next', 'terminal')
  store.getState().commitFreePlacement({ x: 2320, y: 200 })
  expect(store.getState().zoomLevel).toBe(1)

  store.getState().zoomToSelection()
  expect(store.getState().zoomLevel).toBeCloseTo(1.6875)
  expect(centre(store, 'next')).toStrictEqual({ x: 600, y: 400 })

  store.getState().zoomToFit(true)
  expect(store.getState().zoomLevel).toBeLessThan(1)
  expect(centre(store, 'seed').x).toBeGreaterThan(0)
  expect(centre(store, 'next').x).toBeLessThan(1200)
})
