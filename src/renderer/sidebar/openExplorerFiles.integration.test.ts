// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from 'vitest'
import { openExplorerFiles } from './openExplorerFiles'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { getActivePanelId, setActivePanel } from '../lib/activePanel'
import { rectsOverlap } from '../canvas/layoutEngine'
import { findTabStack } from '../stores/dockTreeUtils'

const WS = 'explorer-open-ws'
const PRIMARY = 'explorer-primary'
const SECONDARY = 'explorer-secondary'
const SEED = 'explorer-seed'
const DOCKED = 'explorer-docked'
const files = ['/repo/a.ts', '/repo/b.pdf', '/repo/c.ts']

beforeEach(() => {
  ;(window as any).electronAPI = {}
  useAppStore.setState({
    selectedWorkspaceId: WS,
    workspaces: [{ id: WS, rootPath: '/repo', panels: {
      [PRIMARY]: { id: PRIMARY, type: 'canvas', title: 'Canvas' },
      [SECONDARY]: { id: SECONDARY, type: 'canvas', title: 'Canvas 2' },
      [SEED]: { id: SEED, type: 'editor', title: 'seed.ts' },
      [DOCKED]: { id: DOCKED, type: 'editor', title: 'Docked' },
    } }],
  } as any)
  const dock = getOrCreateWorkspaceDockStore(WS)
  dock.getState().dockPanel(PRIMARY, 'center')
  dock.getState().dockPanel(SECONDARY, 'center')
  dock.getState().dockPanel(DOCKED, 'center')
  for (const id of [PRIMARY, SECONDARY]) {
    getOrCreateCanvasStoreForPanel(id).getState().setContainerSize({ width: 1200, height: 800 })
  }
  useSettingsStore.setState({ placementPicker: true })
  setActivePanel(PRIMARY)
})

afterEach(() => {
  setActivePanel(null)
  releaseCanvasStoreForPanel(PRIMARY)
  releaseCanvasStoreForPanel(SECONDARY)
  releaseWorkspaceDockStore(WS)
  useAppStore.setState({ selectedWorkspaceId: '', workspaces: [] } as any)
  useSettingsStore.setState({ placementPicker: true })
  delete (window as any).electronAPI
})

function newPanels() {
  const ws = useAppStore.getState().workspaces.find((candidate) => candidate.id === WS)!
  return Object.values(ws.panels).filter((panel) => panel.filePath && files.includes(panel.filePath))
}

test('places the first file near the viewport center on an empty canvas', async () => {
  await openExplorerFiles(WS, [files[0]])
  const canvas = getOrCreateCanvasStoreForPanel(PRIMARY).getState()
  expect(canvas.pendingPlacement).toBeNull()
  const panel = newPanels()[0]
  const node = canvas.nodes[canvas.nodeForPanel(panel.id)!]
  expect(node.origin.x).toBeGreaterThan(0)
  expect(node.origin.y).toBeGreaterThan(0)
  expect(getOrCreateWorkspaceDockStore(WS).getState().getPanelLocation(panel.id)).toBeUndefined()
})

test('waits for one choice, places the whole group without overlap, and cancels cleanly', async () => {
  const canvas = getOrCreateCanvasStoreForPanel(PRIMARY)
  canvas.getState().addNode(SEED, 'editor', { x: 0, y: 0 })
  await openExplorerFiles(WS, files)
  expect(newPanels()).toHaveLength(1)
  expect(canvas.getState().pendingPlacement).not.toBeNull()
  canvas.getState().cancelPlacement()
  expect(newPanels()).toHaveLength(0)

  await openExplorerFiles(WS, files)
  expect(newPanels()).toHaveLength(1)
  canvas.getState().commitPlacement(0)
  expect(newPanels()).toHaveLength(3)
  const nodes = [canvas.getState().nodes[canvas.getState().nodeForPanel(SEED)!], ...newPanels().map((panel) => canvas.getState().nodes[canvas.getState().nodeForPanel(panel.id)!])]
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      expect(rectsOverlap({ origin: nodes[i].origin, size: nodes[i].size }, { origin: nodes[j].origin, size: nodes[j].size })).toBe(false)
    }
  }
})

test('places automatically when the picker setting is disabled', async () => {
  const canvas = getOrCreateCanvasStoreForPanel(PRIMARY)
  canvas.getState().addNode(SEED, 'editor', { x: 0, y: 0 })
  useSettingsStore.setState({ placementPicker: false })
  await openExplorerFiles(WS, files)
  expect(canvas.getState().pendingPlacement).toBeNull()
  expect(newPanels()).toHaveLength(3)
})

test('a click with a dock tab in front opens a tab beside it', async () => {
  setActivePanel(SECONDARY)
  setActivePanel(DOCKED)
  await openExplorerFiles(WS, [files[0]])
  const panel = newPanels()[0]
  const dock = getOrCreateWorkspaceDockStore(WS).getState()
  const at = dock.getPanelLocation(panel.id)
  const docked = dock.getPanelLocation(DOCKED)
  expect(at?.type).toBe('dock')
  expect(at?.type === 'dock' && docked?.type === 'dock' && at.stackId === docked.stackId).toBe(true)
  expect(getOrCreateCanvasStoreForPanel(SECONDARY).getState().nodeForPanel(panel.id)).toBeNull()
})

test('Open on canvas with a dock tab in front returns to the last active canvas', async () => {
  setActivePanel(SECONDARY)
  setActivePanel(DOCKED)
  await openExplorerFiles(WS, [files[0]], 'canvas')
  const panel = newPanels()[0]
  expect(getOrCreateCanvasStoreForPanel(SECONDARY).getState().nodeForPanel(panel.id)).not.toBeNull()
  expect(getOrCreateCanvasStoreForPanel(PRIMARY).getState().nodeForPanel(panel.id)).toBeNull()
  const dock = getOrCreateWorkspaceDockStore(WS).getState()
  const location = dock.getPanelLocation(SECONDARY)!
  expect(location.type).toBe('dock')
  if (location.type !== 'dock') throw new Error('Canvas tab was not docked')
  const stack = findTabStack(dock.zones.center.layout!, location.stackId)!
  expect(stack.panelIds[stack.activeIndex]).toBe(SECONDARY)
  expect(getActivePanelId()).toBe(SECONDARY)
})
