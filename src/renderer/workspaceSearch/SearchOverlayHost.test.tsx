import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { setActivePanel } from '../lib/activePanel'
import { useSettingsStore } from '../stores/settingsStore'
import type { WorkspaceState } from '../../shared/types'
import type { WorkspaceSearchPinMainRequest } from '../../shared/workspaceSearch'
import { open } from './entryPoint'
import { SearchOverlayHost } from './SearchOverlayHost'
import { searchPinPlacement } from './pinnedPlacement'
import { openWorkspaceSearchHit } from './openHit'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let pinFromDock: ((request: WorkspaceSearchPinMainRequest) => void) | undefined
let pinInMain: ReturnType<typeof vi.fn>
const initialAppState = useAppStore.getState()

beforeEach(() => {
  useUIStore.getState().closeWorkspaceSearch()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  pinFromDock = undefined
  pinInMain = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      workspaceSearch: vi.fn().mockResolvedValue({ hits: [], stats: { indexed: 0, total: 0, failed: 0, failures: [] } }),
      workspaceSearchStatus: vi.fn().mockResolvedValue({ indexed: 0, total: 0, failed: 0, failures: [] }),
      shellShowInFolder: vi.fn().mockResolvedValue(undefined),
      shellOpenPath: vi.fn().mockResolvedValue(undefined),
      workspaceSearchPinInMain: pinInMain,
      onWorkspaceSearchPinFromDock: (callback: (request: WorkspaceSearchPinMainRequest) => void) => {
        pinFromDock = callback
        return () => { pinFromDock = undefined }
      },
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
  useUIStore.getState().closeWorkspaceSearch()
  setActivePanel(null)
  releaseCanvasStoreForPanel('main-canvas')
  releaseWorkspaceDockStore('main-workspace')
  useAppStore.setState(initialAppState, true)
  useSettingsStore.setState({ placementPicker: true })
  container.remove()
})

type Box = { origin: { x: number; y: number }; size: { width: number; height: number } }
/** Windows may touch but never overlap (Sections and Arranging INV-01). */
const apart = (a: Box, b: Box) =>
  a.origin.x + a.size.width <= b.origin.x || b.origin.x + b.size.width <= a.origin.x ||
  a.origin.y + a.size.height <= b.origin.y || b.origin.y + b.size.height <= a.origin.y
/** Whether a window lies inside the canvas's current view. */
function inView(canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>, node: Box) {
  const { viewportOffset: o, zoomLevel: z, containerSize: c } = canvas.getState()
  const left = -o.x / z, top = -o.y / z
  return node.origin.x >= left - 0.5 && node.origin.y >= top - 0.5 &&
    node.origin.x + node.size.width <= left + c.width / z + 0.5 && node.origin.y + node.size.height <= top + c.height / z + 0.5
}

test('places a second pin clear of the first and in view, without entering the generic placement picker', () => {
  const canvasId = 'main-canvas'
  const workspaceId = 'main-workspace'
  const existingSearchId = 'existing-search'
  const canvas = getOrCreateCanvasStoreForPanel(canvasId)
  canvas.getState().setContainerSize({ width: 1600, height: 1000 })
  canvas.getState().addNode(existingSearchId, 'search', { x: 100, y: 100 }, { width: 700, height: 500 })
  const workspace = {
    id: workspaceId,
    name: 'Main workspace',
    color: '#4a9eff',
    rootPath: '/workspace',
    panels: {
      [canvasId]: { id: canvasId, type: 'canvas', title: 'Canvas', isDirty: false, owner: null, creatorActorId: 'human:process' },
      [existingSearchId]: {
        id: existingSearchId,
        type: 'search',
        title: 'Search: first',
        isDirty: false,
        owner: null,
        creatorActorId: 'human:process',
        search: { workspaceId, query: 'first' },
      },
    },
  } as WorkspaceState
  useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspaceId })
  getOrCreateWorkspaceDockStore(workspaceId).getState().dockPanel(canvasId, 'center')
  setActivePanel(canvasId)
  useSettingsStore.setState({ placementPicker: true })
  expect(searchPinPlacement(workspaceId)).toMatchObject({ target: 'canvas', canvasPanelId: canvasId, size: { width: 700, height: 500 } })
  act(() => root.render(<SearchOverlayHost workspaceId={workspaceId} />))
  act(() => open('second'))

  act(() => document.body.querySelector<HTMLButtonElement>('button[aria-label="Pin to canvas"]')!.click())

  const search = Object.values(useAppStore.getState().workspaces[0].panels)
    .find((panel) => panel.type === 'search' && panel.id !== existingSearchId)!
  const nodeId = canvas.getState().nodeForPanel(search.id)
  const node = nodeId ? canvas.getState().nodes[nodeId] : undefined
  expect(canvas.getState().pendingPlacement).toBeNull()
  const first = canvas.getState().nodes[canvas.getState().nodeForPanel(existingSearchId)!]
  expect(apart(node!, first)).toBe(true)
  expect(inView(canvas, node!)).toBe(true)
})

test('keeps pins visible and clear of other windows on a crowded viewport', async () => {
  const canvasId = 'main-canvas'
  const workspaceId = 'main-workspace'
  const terminalId = 'focused-terminal'
  const canvas = getOrCreateCanvasStoreForPanel(canvasId)
  canvas.getState().setContainerSize({ width: 1600, height: 1000 })
  canvas.getState().addNode(terminalId, 'terminal', { x: 500, y: 300 }, { width: 640, height: 400 })
  canvas.getState().focusNode(terminalId)
  const workspace = {
    id: workspaceId,
    name: 'Main workspace',
    color: '#4a9eff',
    rootPath: '/workspace',
    panels: {
      [canvasId]: { id: canvasId, type: 'canvas', title: 'Canvas', isDirty: false, owner: null, creatorActorId: 'human:process' },
      [terminalId]: { id: terminalId, type: 'terminal', title: 'Terminal', isDirty: false, owner: null, creatorActorId: 'human:process' },
    },
  } as WorkspaceState
  useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspaceId })
  getOrCreateWorkspaceDockStore(workspaceId).getState().dockPanel(canvasId, 'center')
  setActivePanel(canvasId)
  useSettingsStore.setState({ placementPicker: true })
  act(() => root.render(<SearchOverlayHost workspaceId={workspaceId} />))

  act(() => open('first'))
  act(() => document.body.querySelector<HTMLButtonElement>('button[aria-label="Pin to canvas"]')!.click())
  const firstPanel = Object.values(useAppStore.getState().workspaces[0].panels)
    .find((panel) => panel.type === 'search' && panel.search?.query === 'first')!
  const firstNodeId = canvas.getState().nodeForPanel(firstPanel.id)!
  const firstNode = canvas.getState().nodes[firstNodeId]
  const terminal = canvas.getState().nodes[canvas.getState().nodeForPanel(terminalId)!]
  expect(firstNode.size).toStrictEqual({ width: 700, height: 500 })
  expect(apart(firstNode, terminal)).toBe(true)
  await vi.waitFor(() => expect(inView(canvas, firstNode)).toBe(true))
  expect(canvas.getState().pendingPlacement).toBeNull()

  act(() => open('second'))
  act(() => document.body.querySelector<HTMLButtonElement>('button[aria-label="Pin to canvas"]')!.click())
  const secondPanel = Object.values(useAppStore.getState().workspaces[0].panels)
    .find((panel) => panel.type === 'search' && panel.search?.query === 'second')!
  const secondNode = canvas.getState().nodes[canvas.getState().nodeForPanel(secondPanel.id)!]
  expect(secondNode.size).toStrictEqual({ width: 700, height: 500 })
  expect(apart(secondNode, firstNode)).toBe(true)
  expect(apart(secondNode, terminal)).toBe(true)
  await vi.waitFor(() => expect(inView(canvas, secondNode)).toBe(true))
  expect(canvas.getState().pendingPlacement).toBeNull()
})

test('renders the process-local invocation for a shortcut-owning shell', () => {
  act(() => root.render(<SearchOverlayHost workspaceId="detached-workspace" />))
  expect(document.body.querySelector('[data-testid="workspace-search-overlay"]')).toBeNull()

  act(() => open('detached query'))

  expect(document.body.querySelector<HTMLInputElement>('input[aria-label="Search query"]')?.value).toBe('detached query')
})

test('consumes the sole entry point pinned dispatch into the active shell workspace', () => {
  const createSearch = vi.spyOn(useAppStore.getState(), 'createSearch').mockReturnValue('search-panel')
  act(() => root.render(<SearchOverlayHost workspaceId="detached-workspace" />))
  act(() => open('pinned query'))

  act(() => {
    document.body.querySelector<HTMLButtonElement>('button[aria-label="Pin to canvas"]')?.click()
  })

  // The pin carries the submitted session (mode and filters) with the query.
  expect(createSearch).toHaveBeenCalledWith('detached-workspace', {
    workspaceId: 'detached-workspace',
    query: 'pinned query',
    mode: 'ranked', includes: [], excludes: [], isRegex: false, matchCase: false, wholeWord: false, respectIgnore: true,
  })
  expect(useUIStore.getState().workspaceSearchInvocation).toBeNull()
})

test('routes a detached-window pin to main instead of placing it in the dock process', () => {
  const createSearch = vi.spyOn(useAppStore.getState(), 'createSearch').mockReturnValue('wrong-local-panel')
  act(() => root.render(<SearchOverlayHost workspaceId="detached-workspace" routePinsToMain />))
  act(() => open('from detached'))

  act(() => {
    document.body.querySelector<HTMLButtonElement>('button[aria-label="Pin to canvas"]')?.click()
  })

  expect(pinInMain).toHaveBeenCalledWith({
    query: 'from detached',
    mode: 'ranked', includes: [], excludes: [], isRegex: false, matchCase: false, wholeWord: false, respectIgnore: true,
  })
  expect(createSearch).not.toHaveBeenCalled()
})

test('places a pin forwarded from a detached window onto the main workspace canvas', () => {
  const canvasId = 'main-canvas'
  const workspaceId = 'main-workspace'
  const canvas = getOrCreateCanvasStoreForPanel(canvasId)
  const workspace = {
    id: workspaceId,
    name: 'Main workspace',
    color: '#4a9eff',
    rootPath: '/workspace',
    panels: {
      [canvasId]: {
        id: canvasId,
        type: 'canvas',
        title: 'Canvas',
        isDirty: false,
        owner: null,
        creatorActorId: 'human:process',
      },
    },
  } as WorkspaceState
  useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspaceId })
  getOrCreateWorkspaceDockStore(workspaceId).getState().dockPanel(canvasId, 'center')
  setActivePanel(canvasId)
  act(() => root.render(<SearchOverlayHost workspaceId={workspaceId} />))

  act(() => pinFromDock?.({ workspaceId, query: 'canvas result' }))

  const search = Object.values(useAppStore.getState().workspaces[0].panels)
    .find((panel) => panel.type === 'search')
  expect(search).toBeDefined()
  expect(canvas.getState().nodeForPanel(search!.id)).not.toBeNull()
  expect(getOrCreateWorkspaceDockStore(workspaceId).getState().getPanelLocation(search!.id)).toBeUndefined()
})

test('hits opened from a pin land on the current canvas clear of the pin and each other, and each is brought into view', async () => {
  const canvasId = 'main-canvas'
  const workspaceId = 'main-workspace'
  const canvas = getOrCreateCanvasStoreForPanel(canvasId)
  canvas.getState().setContainerSize({ width: 1600, height: 1000 })
  const workspace = {
    id: workspaceId, name: 'Main workspace', color: '#4a9eff', rootPath: '/workspace',
    panels: { [canvasId]: { id: canvasId, type: 'canvas', title: 'Canvas', isDirty: false, owner: null, creatorActorId: 'human:process' } },
  } as WorkspaceState
  useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspaceId })
  getOrCreateWorkspaceDockStore(workspaceId).getState().dockPanel(canvasId, 'center')
  setActivePanel(canvasId)
  act(() => root.render(<SearchOverlayHost workspaceId={workspaceId} />))
  act(() => open('pinned', undefined, true))
  const nodeOf = (type: string, file?: string) => {
    const panel = Object.values(useAppStore.getState().workspaces[0].panels).find(candidate => candidate.type === type && (!file || candidate.filePath === file))!
    return canvas.getState().nodes[canvas.getState().nodeForPanel(panel.id)!]
  }
  const pin = nodeOf('search')
  const hit = (path: string, section: string) => ({ path, section, sectionLabel: section, snippet: 'match' })

  await act(() => openWorkspaceSearchHit(hit('/workspace/report.pdf', 'p2'), { workspaceId, host: 'panel' }))
  // The camera follows each new panel, so "in view" is judged against the view it was placed in.
  const pdf = nodeOf('document')
  await vi.waitFor(() => expect(inView(canvas, pdf)).toBe(true))
  await act(() => openWorkspaceSearchHit(hit('/workspace/notes.md', 'document'), { workspaceId, host: 'panel' }))
  const notes = nodeOf('editor', '/workspace/notes.md')
  await vi.waitFor(() => expect(inView(canvas, notes)).toBe(true))
  expect(apart(pdf, pin)).toBe(true)
  expect(apart(notes, pin)).toBe(true)
  expect(apart(notes, pdf)).toBe(true)
  expect(canvas.getState().pendingPlacement).toBeNull()
  expect(getOrCreateWorkspaceDockStore(workspaceId).getState().zones.center.layout).toMatchObject({ panelIds: [canvasId] })
})
