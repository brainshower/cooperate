// =============================================================================
// An artifact viewer's size is remembered from the screen that changes it
// (REQ-007.4), never from one that is watching (Remote Works Like Local INV-06,
// REQ-003 AC7; Gaps GAP-010): a resize the screen in control makes reaches a
// watching screen's canvas too, and that screen sends nothing.
// Remote Works Like Local Gaps
// =============================================================================

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createStore, type StoreApi } from 'zustand/vanilla'

const control = vi.hoisted(() => ({ watching: false }))
const canvas = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('../lib/workspace/workspaceControl', () => ({ watchingWorkspace: () => control.watching }))
vi.mock('../lib/workspace/panelReveal', () => ({ resolvePanelLocation: () => ({ kind: 'canvas', canvasPanelId: 'canvas-1' }) }))
vi.mock('../stores/canvasStore', () => ({ peekCanvasStoreForPanel: () => canvas.store }))

import { REMEMBER_SIZE_DELAY_MS, useRememberSize } from './useRememberSize'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Nodes = Record<string, { dockLayout: unknown; size: { width: number; height: number } }>
const node = (width: number, height: number): Nodes => ({ n1: { dockLayout: { type: 'tabs', panelIds: ['viewer-1'] }, size: { width, height } } })

let host: HTMLDivElement
let root: Root
let store: StoreApi<{ nodes: Nodes }>
let setSize: ReturnType<typeof vi.fn>

function Viewer() {
  useRememberSize('ws', 'viewer-1', 'artifact-1')
  return null
}

beforeEach(async () => {
  vi.useFakeTimers()
  control.watching = false
  store = createStore<{ nodes: Nodes }>(() => ({ nodes: node(400, 300) }))
  canvas.store = store
  setSize = vi.fn().mockResolvedValue(undefined)
  window.electronAPI = { artifactSetSize: setSize } as never
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(<Viewer />) })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

test('a size this screen gives the viewer is remembered on the artifact', () => {
  act(() => store.setState({ nodes: node(640, 480) }))
  vi.advanceTimersByTime(REMEMBER_SIZE_DELAY_MS)
  expect(setSize).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'artifact-1', size: { width: 640, height: 480 } })
})

test('watching, a size the screen in control gave reaches this canvas and nothing is sent; in control again, a new size is', () => {
  control.watching = true
  act(() => store.setState({ nodes: node(640, 480) }))
  vi.advanceTimersByTime(REMEMBER_SIZE_DELAY_MS * 2)
  expect(setSize).not.toHaveBeenCalled()
  control.watching = false
  act(() => store.setState({ nodes: node(640, 480) }))
  vi.advanceTimersByTime(REMEMBER_SIZE_DELAY_MS)
  expect(setSize).not.toHaveBeenCalled()
  act(() => store.setState({ nodes: node(800, 600) }))
  vi.advanceTimersByTime(REMEMBER_SIZE_DELAY_MS)
  expect(setSize).toHaveBeenCalledTimes(1)
  expect(setSize).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'artifact-1', size: { width: 800, height: 600 } })
})
