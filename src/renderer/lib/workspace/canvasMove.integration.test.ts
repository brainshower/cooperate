// @vitest-environment jsdom
// Canvas move — transfer and its persisted/shared layout.
// Test Plan: canvas-and-tabs §2
// NO-TRACE: Covers the approved contributor feature plan for Move to Canvas.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CanvasNodeState, PanelState } from '../../../shared/types'
import { acceptsGeometry, applyLayoutIntents, diffLayouts } from '../../../shared/layoutIntents'
import { rectsOverlap } from '../../../shared/canvasGeometry'
import { sectionRect } from '../../../shared/canvasSections'
import { useTransientNoticeStore } from '../../ui/transientNoticeStore'
import { getOrCreateCanvasStoreForPanel } from '../../stores/canvasStore'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateWorkspaceDockStore } from './dockRegistry'
import { moveCanvasItem, runCanvasMoveChoice } from './canvasMove'
import { flushLiveLayouts, layoutNow, resetLiveLayoutForTests } from './liveLayout'
import { useControlStore } from './workspaceControl'

const panel = (id: string, type: PanelState['type']): PanelState => ({
  id, title: id, type, isDirty: false, owner: null, creatorActorId: 'human:process',
})
const node = (id: string, panelIds: string[]): CanvasNodeState => ({
  id, origin: { x: 100, y: 100 }, size: { width: 400, height: 300 }, zOrder: 0, creationIndex: 0,
  dockLayout: { type: 'tabs', id: `stack-${id}`, panelIds, activeIndex: 0 },
})
let workspaceId: string
let sourceId: string
let targetId: string
let source: ReturnType<typeof getOrCreateCanvasStoreForPanel>
let target: ReturnType<typeof getOrCreateCanvasStoreForPanel>

beforeEach(() => {
  resetLiveLayoutForTests()
  useTransientNoticeStore.setState({ notice: null })
  useControlStore.setState({ views: {} })
  workspaceId = crypto.randomUUID()
  sourceId = crypto.randomUUID()
  targetId = crypto.randomUUID()
  useAppStore.setState({
    workspaces: [{
      id: workspaceId, name: 'Move fixture', color: '', rootPath: '/canvas-move-fixture',
      panels: {
        [sourceId]: panel(sourceId, 'canvas'), [targetId]: panel(targetId, 'canvas'),
        editor: panel('editor', 'editor'), sibling: panel('sibling', 'editor'), existing: panel('existing', 'editor'),
        main: panel('main', 'editor'),
      },
    }],
    selectedWorkspaceId: workspaceId,
  } as never)
  const dock = getOrCreateWorkspaceDockStore(workspaceId).getState()
  dock.dockPanel(sourceId, 'center')
  dock.dockPanel(targetId, 'center')
  source = getOrCreateCanvasStoreForPanel(sourceId)
  target = getOrCreateCanvasStoreForPanel(targetId)
  source.getState().loadWorkspaceCanvas({ window: node('window', ['editor', 'sibling']) }, { x: 0, y: 0 }, 1, [{
    id: 'section', name: 'Drafts', colorKey: 'yellow', appearance: 'outline',
    bounds: { x: 0, y: 0, w: 600, h: 500 }, memberNodeIds: ['window'],
  }])
  source.getState().setContainerSize({ width: 600, height: 500 })
  target.getState().loadWorkspaceCanvas({ existing: node('existing', ['existing']) }, { x: 0, y: 0 }, 1)
})

afterEach(() => {
  resetLiveLayoutForTests()
  vi.unstubAllGlobals()
})

test('keeps sibling tabs and section membership when sending one panel to another canvas', () => {
  const before = layoutNow(workspaceId)!
  const moved = moveCanvasItem({ workspaceId, canvasId: sourceId, nodeId: 'window', panelId: 'editor' }, targetId)
  const after = layoutNow(workspaceId)!
  const intents = diffLayouts(before, after)
  const accepted = applyLayoutIntents(before, intents)
  const destination = Object.values(accepted.canvases![targetId].canvasNodes).find(node => node.id !== 'existing')!

  expect(moved).toBe(true)
  expect(accepted.canvases![sourceId].canvasNodes.window.dockLayout).toMatchObject({ panelIds: ['sibling'] })
  expect(accepted.canvases![sourceId].sections?.[0].memberNodeIds).toStrictEqual(['window'])
  expect(destination.dockLayout).toMatchObject({ panelIds: ['editor'] })
  expect(rectsOverlap(destination, target.getState().nodes.existing)).toBe(false)
  expect(intents.map(intent => intent.op)).toStrictEqual(['node.put', 'node.put'])
  expect(acceptsGeometry(before, accepted, intents, true)).toBe(true)
})

test('moves the full window in one layout batch and prevents per-canvas undo from duplicating it', () => {
  const before = layoutNow(workspaceId)!
  source.getState().pushHistory()
  target.getState().pushHistory()

  const moved = moveCanvasItem({ workspaceId, canvasId: sourceId, nodeId: 'window' }, targetId)
  source.getState().undo()
  target.getState().undo()
  const after = layoutNow(workspaceId)!
  const intents = diffLayouts(before, after)
  const accepted = applyLayoutIntents(before, intents)

  expect(moved).toBe(true)
  expect(accepted.canvases![sourceId].canvasNodes).toStrictEqual({})
  expect(accepted.canvases![sourceId].sections?.[0].memberNodeIds).toStrictEqual([])
  expect(accepted.canvases![targetId].canvasNodes.window.dockLayout).toStrictEqual(before.canvases![sourceId].canvasNodes.window.dockLayout)
  expect(intents.map(intent => intent.op)).toStrictEqual(['node.remove', 'sections.set', 'node.put'])
  expect(acceptsGeometry(before, accepted, intents, true)).toBe(true)
})

test('keeps both layouts when the destination tab closed while the menu was open', () => {
  getOrCreateWorkspaceDockStore(workspaceId).getState().undockPanel(targetId)
  const before = layoutNow(workspaceId)

  const moved = moveCanvasItem({ workspaceId, canvasId: sourceId, nodeId: 'window' }, targetId)

  expect(moved).toBe(false)
  expect(layoutNow(workspaceId)).toStrictEqual(before)
})

test('keeps both layouts when the source window is locked', () => {
  source.setState(state => ({ nodes: { window: { ...state.nodes.window, isPinned: true } } }))
  const before = layoutNow(workspaceId)

  const moved = moveCanvasItem({ workspaceId, canvasId: sourceId, nodeId: 'window' }, targetId)

  expect(moved).toBe(false)
  expect(layoutNow(workspaceId)).toStrictEqual(before)
})

test('keeps both layouts when a different screen controls the workspace', () => {
  useControlStore.getState().set('/canvas-move-fixture', { inControl: false, holderName: 'Peer', lost: false })
  const before = layoutNow(workspaceId)
  const moved = moveCanvasItem({ workspaceId, canvasId: sourceId, nodeId: 'window' }, targetId)
  expect(moved).toBe(false)
  expect(layoutNow(workspaceId)).toStrictEqual(before)
})


test('restores the source and removes the destination copy when the live model refuses the move', async () => {
  const before = layoutNow(workspaceId)!
  const sent: ReturnType<typeof diffLayouts>[] = []
  const layoutSnapshot = vi.fn(async () => ({ live: true, layout: before, seq: 7 }))
  vi.stubGlobal('electronAPI', {
    layoutSnapshot,
    layoutApply: async (_root: string, intents: ReturnType<typeof diffLayouts>) => {
      sent.push(intents)
      return null
    },
  })
  flushLiveLayouts()
  await vi.waitFor(() => expect(layoutSnapshot).toHaveBeenCalledWith('/canvas-move-fixture'))

  const moved = moveCanvasItem({ workspaceId, canvasId: sourceId, nodeId: 'window' }, targetId)
  flushLiveLayouts()
  await vi.waitFor(() => expect(diffLayouts(before, layoutNow(workspaceId)!)).toStrictEqual([]))

  expect(moved).toBe(true)
  expect(sent).toHaveLength(1)
  expect(sent[0].map(intent => intent.op)).toStrictEqual(['node.remove', 'sections.set', 'node.put'])
})

const sectionMove = () => ({ workspaceId, canvasId: sourceId, sectionId: 'section' })

function addSecondMember() {
  const second = { ...node('second', ['second']), origin: { x: 560, y: 100 } }
  useAppStore.getState().addPanel(workspaceId, panel('second', 'editor'))
  const state = source.getState()
  source.getState().loadWorkspaceCanvas({ ...state.nodes, second }, state.viewportOffset, state.zoomLevel, [{
    ...state.sections[0], bounds: { x: 0, y: 0, w: 1020, h: 500 }, memberNodeIds: ['window', 'second'],
  }])
}

test('moves a section around destination obstacles while preserving its members and their layout', () => {
  addSecondMember()
  const before = layoutNow(workspaceId)!
  source.getState().pushHistory()
  target.getState().pushHistory()

  const moved = moveCanvasItem(sectionMove(), targetId)
  source.getState().undo()
  target.getState().undo()
  const intents = diffLayouts(before, layoutNow(workspaceId)!)
  const accepted = applyLayoutIntents(before, intents)

  expect(moved).toBe(true)
  expect(accepted.canvases![sourceId].sections ?? []).toStrictEqual([])
  expect(accepted.canvases![sourceId].canvasNodes).toStrictEqual({})
  const scene = accepted.canvases![targetId]
  const section = scene.sections![0]
  expect(section).toMatchObject({ id: 'section', name: 'Drafts', appearance: 'outline', colorKey: 'yellow', memberNodeIds: ['window', 'second'], bounds: { w: 1020, h: 500 } })
  expect(scene.canvasNodes.window.dockLayout).toMatchObject({ panelIds: ['editor', 'sibling'] })
  expect(scene.canvasNodes.second.origin.x - scene.canvasNodes.window.origin.x).toBe(460)
  expect(rectsOverlap(sectionRect(section), scene.canvasNodes.existing)).toBe(false)
  expect(acceptsGeometry(before, accepted, intents, true)).toBe(true)
})

test('moves an empty section with its name, appearance and size', () => {
  source.getState().finalizeRemoveNode('window')

  const moved = moveCanvasItem(sectionMove(), targetId)

  expect(moved).toBe(true)
  expect(source.getState().sections).toStrictEqual([])
  expect(target.getState().sections).toStrictEqual([expect.objectContaining({
    name: 'Drafts', appearance: 'outline', memberNodeIds: [], bounds: expect.objectContaining({ w: 600, h: 500 }),
  })])
  expect(Object.keys(target.getState().nodes)).toStrictEqual(['existing'])
})

test('names all locked members and leaves the entire section on the source', () => {
  addSecondMember()
  source.getState().togglePin('window')
  source.getState().togglePin('second')
  const before = layoutNow(workspaceId)

  const moved = moveCanvasItem(sectionMove(), targetId)

  expect(moved).toBe(false)
  expect(useTransientNoticeStore.getState().notice?.text).toBe('Before moving the section, unlock editor and second.')
  expect(layoutNow(workspaceId)).toStrictEqual(before)
})

test('leaves the section intact when the destination tab closed', () => {
  getOrCreateWorkspaceDockStore(workspaceId).getState().undockPanel(targetId)
  const before = layoutNow(workspaceId)

  expect(moveCanvasItem(sectionMove(), targetId)).toBe(false)
  expect(layoutNow(workspaceId)).toStrictEqual(before)
})

test('returns the section and all its members together when the live model refuses the move', async () => {
  addSecondMember()
  const before = layoutNow(workspaceId)!
  const sent: ReturnType<typeof diffLayouts>[] = []
  const layoutSnapshot = vi.fn(async () => ({ live: true, layout: before, seq: 7 }))
  vi.stubGlobal('electronAPI', {
    layoutSnapshot,
    layoutApply: async (_root: string, intents: ReturnType<typeof diffLayouts>) => {
      sent.push(intents)
      return null
    },
  })
  flushLiveLayouts()
  await vi.waitFor(() => expect(layoutSnapshot).toHaveBeenCalledWith('/canvas-move-fixture'))

  const moved = moveCanvasItem(sectionMove(), targetId)
  flushLiveLayouts()
  await vi.waitFor(() => expect(diffLayouts(before, layoutNow(workspaceId)!)).toStrictEqual([]))

  expect(moved).toBe(true)
  expect(sent).toHaveLength(1)
  expect(sent[0].map(intent => intent.op)).toStrictEqual(['node.remove', 'node.remove', 'sections.set', 'sections.set', 'node.put', 'node.put'])
})

// Requirement: REQ-002: When one leaf moves to the main dock, the canvas shall retain its sibling and section membership.
test('T-I-791 promotes just the chosen canvas tab and keeps its sibling and section', () => {
  const dock = getOrCreateWorkspaceDockStore(workspaceId)
  const handled = runCanvasMoveChoice({ workspaceId, canvasId: sourceId, nodeId: 'window', panelId: 'editor' }, 'move-to-tab')

  expect(handled).toBe(true)
  expect(dock.getState().getPanelLocation('editor')).toMatchObject({ type: 'dock', zone: 'center' })
  expect(source.getState().nodes.window.dockLayout).toMatchObject({ panelIds: ['sibling'] })
  expect(source.getState().sections[0].memberNodeIds).toStrictEqual(['window'])
})

// Requirement: REQ-002: If the target canvas closes while the menu is open, the workspace shall keep the source tab docked.
test('T-I-792 consumes a stale canvas destination without moving the main tab', () => {
  const dock = getOrCreateWorkspaceDockStore(workspaceId)
  dock.getState().dockPanel('main', 'center')
  dock.getState().undockPanel(targetId)
  const mainTab = { workspaceId, panelId: 'main', kind: 'main-tab' as const }
  const handled = runCanvasMoveChoice(mainTab, 'main-tab-move-to-canvas:' + targetId)

  expect(handled).toBe(true)
  expect(dock.getState().getPanelLocation('main')).toMatchObject({ type: 'dock', zone: 'center' })
  expect(target.getState().nodeForPanel('main')).toBeNull()
})
