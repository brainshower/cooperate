// Test Plan: sections-and-arranging-execution §4.15
import { expect, vi, test } from 'vitest'
import { createCanvasStore } from '../canvasStore'
import { ZOOM_MIN, type CanvasSection } from '../../../shared/types'

vi.mock('../../canvas/smartArrange', () => ({ relatedEdges: () => [] }))
vi.mock('../../canvas/windowTitles', () => ({ windowTitle: () => undefined }))
vi.mock('../../lib/workspace/workspaceControl', () => ({ watchingWorkspace: () => false, thisWindowWorkspaceId: () => undefined }))
vi.mock('../../stores/shortcutStore', () => ({ getResolvedShortcuts: () => ({}) }))
test('T-U-017 fit all keeps a multi-selection and history intact on section canvases', () => {
  const store = createCanvasStore()
  const state = store.getState()
  state.setContainerSize({ width: 1000, height: 700 })
  const a = state.addNode('a', 'editor', { x: 40, y: 90 }, { width: 300, height: 200 })
  const b = state.addNode('b', 'editor', { x: 760, y: 90 }, { width: 300, height: 200 })
  store.setState({
    sections: [
      {
        id: 's',
        name: 'A',
        memberNodeIds: [a, b],
        bounds: { x: 0, y: 0, w: 1800, h: 900 },
        colorKey: 'pink',
        appearance: 'outline',
      },
    ],
  })
  state.selectNodes([a, b])
  const history = store.getState().history
  state.zoomToFit()
  expect(store.getState().selection).toStrictEqual([a, b])
  expect(store.getState().history).toBe(history)
  expect(state.canvasToView({ x: 1800, y: 900 }).x).toBeLessThan(1000)
})

test('window content fit caps growth at a section edge and reserves it for loose nodes', () => {
  const store = createCanvasStore()
  const s = store.getState()
  const member = s.addNode('member', 'editor', { x: 600, y: 100 }, { width: 300, height: 200 })
  const loose = s.addNode('loose', 'editor', { x: 20, y: 100 }, { width: 300, height: 200 })
  store.setState({ sections: [{
    id: 's', name: 'A', memberNodeIds: [member], bounds: { x: 560, y: 0, w: 400, h: 400 },
    colorKey: 'pink', appearance: 'outline',
  }] })
  s.resizeNode(member, { width: 500, height: 200 })
  expect(store.getState().nodes[member].size.width).toBe(336)
  s.resizeNode(loose, { width: 800, height: 200 })
  expect(store.getState().nodes[loose].size.width).toBe(540)
  s.fitNodeContents(member, { width: 700, height: 700 })
  s.fitNodeContents(loose, { width: 700, height: 200 })
  expect(store.getState().nodes[member].size).toStrictEqual({ width: 336, height: 276 })
  expect(store.getState().nodes[loose].size.width).toBe(540)
})

test('T-U-017 arranging keeps a visible result, frames a clipped one with its heading, centres oversized extents and leaves other views alone', async () => {
  const { arrange, frame } = await import('../../canvas/sectionCommands')
  const view = { width: 1000, height: 700 }
  const make = () => {
    const store = createCanvasStore()
    store.getState().setContainerSize(view)
    return store
  }
  const camera = (store: ReturnType<typeof make>) => ({ zoom: store.getState().zoomLevel, offset: { ...store.getState().viewportOffset } })
  const visible = (store: ReturnType<typeof make>, r: { x: number; y: number; w: number; h: number }) => {
    const tl = store.getState().canvasToView({ x: r.x, y: r.y })
    const br = store.getState().canvasToView({ x: r.x + r.w, y: r.y + r.h })
    return tl.x >= -0.5 && tl.y >= -0.5 && br.x <= view.width + 0.5 && br.y <= view.height + 0.5
  }

  // Visible result: Tidy inside the view keeps the camera exactly.
  const local = make(), peer = make()
  const a = local.getState().addNode('a', 'editor', { x: 40, y: 40 }, { width: 200, height: 150 }, true)
  local.getState().addNode('b', 'editor', { x: 500, y: 300 }, { width: 200, height: 150 }, true)
  local.getState().selectNodes(Object.keys(local.getState().nodes))
  const peerCamera = camera(peer)
  const start = camera(local)
  arrange(local, 'tidy')
  expect(local.getState().nodes[a].origin).toStrictEqual({ x: 40, y: 40 })
  expect(camera(local)).toStrictEqual(start)

  // Clipped result: the camera reframes so the whole arrangement is visible.
  local.getState().setZoomAndOffset(1, { x: -5000, y: -5000 })
  local.getState().addNode('c', 'editor', { x: 1200, y: 40 }, { width: 200, height: 150 }, true)
  local.getState().selectNodes(Object.keys(local.getState().nodes))
  arrange(local, 'compact')
  const placed = Object.values(local.getState().nodes)
  for (const n of placed) expect(visible(local, { x: n.origin.x, y: n.origin.y, w: n.size.width, h: n.size.height })).toBe(true)

  // Zoom to Section below 30% reserves the outside heading (29 px + 9 px gap) above the boundary.
  const tall: CanvasSection = { id: 's', name: 'S', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 4800, h: 3600 }, memberNodeIds: [] }
  frame(local, { origin: { x: 0, y: 0 }, size: { width: 4800, height: 3600 } }, true)
  const z = local.getState().zoomLevel
  expect(z).toBeLessThan(0.3)
  expect(local.getState().canvasToView({ x: 0, y: 0 }).y).toBeGreaterThanOrEqual(38 - 0.5)
  expect(visible(local, tall.bounds)).toBe(true)

  // Oversized extent: clamp to the minimum zoom and centre it; navigation stays local.
  frame(local, { origin: { x: 0, y: 0 }, size: { width: 40000, height: 30000 } })
  expect(local.getState().zoomLevel).toBe(ZOOM_MIN)
  const centre = local.getState().canvasToView({ x: 20000, y: 15000 })
  expect(centre.x).toBeCloseTo(view.width / 2, 0)
  expect(centre.y).toBeCloseTo(view.height / 2, 0)

  // Empty target: Zoom to Selection falls back to Zoom to Fit All Panels, with or
  // without sections, and changes no geometry (REQ-015 AC2).
  const emptyZoom = (sections: ReturnType<typeof local.getState>['sections']) => {
    local.setState({ sections, selection: [], selectionActive: false })
    local.getState().unfocus()
    const geometry = { nodes: local.getState().nodes, sections: local.getState().sections }
    const fit = vi.spyOn(local.getState(), 'zoomToFit')
    local.getState().zoomToSelection()
    const calls = fit.mock.calls.length
    fit.mockRestore()
    return { calls, unchanged: { nodes: local.getState().nodes, sections: local.getState().sections }, geometry }
  }
  const withSection = emptyZoom([tall])
  expect(withSection.calls).toBe(1)
  expect(withSection.unchanged).toStrictEqual(withSection.geometry)
  // A section canvas keeps the (empty) selection.
  expect(local.getState().selection).toStrictEqual([])
  const sectionless = emptyZoom([])
  expect(sectionless.calls).toBe(1)
  expect(sectionless.unchanged).toStrictEqual(sectionless.geometry)
  // It is an explicit camera command: no lead window is selected on a canvas without sections either.
  expect(local.getState().selection).toStrictEqual([])

  // The other view never moved.
  expect(camera(peer)).toStrictEqual(peerCamera)
})

test('T-U-023 a removed section cannot reclaim zoom when restored over a multi-selection', () => {
  const store = createCanvasStore()
  const canvas = store.getState()
  canvas.setContainerSize({ width: 1000, height: 700 })
  const a = canvas.addNode('a', 'editor', { x: 100, y: 100 }, { width: 300, height: 200 }, true)
  const b = canvas.addNode('b', 'editor', { x: 700, y: 100 }, { width: 300, height: 200 }, true)
  canvas.selectNodes([a, b])
  const section: CanvasSection = {
    id: 's', name: 'Project', colorKey: 'teal', appearance: 'outline',
    bounds: { x: 0, y: 0, w: 1500, h: 800 }, memberNodeIds: [a, b],
  }
  store.setState({ sections: [section], activeSectionId: 's', zoomSectionId: 's' })
  const { nodes, history, selection } = store.getState()
  canvas.zoomToSelection()
  expect(store.getState()).toMatchObject({ zoomLevel: 0.6, viewportOffset: { x: 50, y: 110 } })
  store.setState({ sections: [] })
  store.setState({ sections: [section] })
  canvas.zoomToSelection()
  expect(store.getState()).toMatchObject({ zoomLevel: 1, viewportOffset: { x: -50, y: 150 } })
  expect(store.getState().nodes).toBe(nodes)
  expect(store.getState().history).toBe(history)
  expect(store.getState().selection).toBe(selection)
})
