// @vitest-environment jsdom
// REQ-021 (UF-5): useNodeIds is gone from the render path; the four empty-state
// conditions render exactly as before through a node-count selector.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { create } from 'zustand'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ keep: new Set<string>() as ReadonlySet<string> }))
vi.mock(import('../stores/canvasStore'), async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/canvasStore')>()
  return { ...actual, useNodeIds: () => { throw new Error('useNodeIds must not be called from the render path (REQ-021)') } }
})
vi.mock('../stores/appStore', () => {
  const useAppStore = create(() => ({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', rootPath: '', panels: {} as Record<string, unknown> }] }))
  return { useAppStore, useSelectedWorkspace: () => useAppStore((s) => s.workspaces[0]) }
})
vi.mock(import('../canvas/Canvas'), () => ({ default: ({ children }: { children?: React.ReactNode }) => <div data-canvas>{children}</div> }))
vi.mock(import('../canvas/ToolCreation'), () => ({ ToolCreationProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>, ToolCreationButtons: () => <div data-tool-buttons /> }))
vi.mock('../canvas/CanvasNode', () => ({ default: ({ nodeId }: { nodeId: string }) => <div data-node-id={nodeId} /> }))
vi.mock('../canvas/CanvasToolbar', () => ({ default: () => <div data-toolbar /> }))
vi.mock(import('./EmptyCanvasOverlay'), () => ({ EmptyCanvasOverlay: () => <div data-empty-overlay /> }))
vi.mock(import('./keepMountedPanels'), () => ({ useKeepMountedPanelIds: () => h.keep }))
vi.mock(import('../hooks/useShortcuts'), () => ({ ensureWorkspaceFolder: async () => 'ws' }))
// Partial: CanvasPanel now reaches canvasAccess (through the Phase 13 switcher
// overlay), which subscribes to useActivePanelStore at import time.
vi.mock(import('../lib/activePanel'), async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/activePanel')>()),
  setActivePanel: () => {},
}))
vi.mock(import('../../agent/renderer/seedWorktreeChat'), () => ({ seedAgentPanelWithWorktreeChat: async () => {} }))
vi.mock('../panels/registry', () => ({ getPanelDef: () => ({ create: () => {} }) }))
vi.mock(import('../lib/inheritWorktree'), () => ({ inheritedWorktreeFromSelection: () => ({}) }))
import CanvasPanel from './CanvasPanel'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'

let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); releaseCanvasStoreForPanel('cp') })
const has = (sel: string) => host.querySelector(sel) !== null
const render = () => act(() => root.render(<CanvasPanel panelId="cp" workspaceId="ws" nodeId="n" />))
const setRoot = (rootPath: string) => act(() => { (useAppStore as unknown as { setState: (s: unknown) => void }).setState({ workspaces: [{ id: 'ws', rootPath, panels: {} }] }) })

test('T-U-061 T-U-036 empty states render without useNodeIds: overlay / toolbar without tool buttons; no welcome page (Remote Works Like Local REQ-033 AC5)', () => {
  const store = getOrCreateCanvasStoreForPanel('cp')
  store.getState().setContainerSize({ width: 800, height: 600 })
  // no nodes, no root → toolbar without tool buttons, no overlay and no welcome page
  // (the toolbar shows here since Toolbar and Sidebar REQ-001 AC5, T-U-036)
  setRoot(''); render()
  expect([has('[data-welcome]'), has('[data-empty-overlay]'), has('[data-tool-buttons]'), has('[data-toolbar]')]).toEqual([false, false, false, true])
  // no nodes, root → EmptyCanvasOverlay + toolbar without tool buttons
  setRoot('/repo')
  expect([has('[data-welcome]'), has('[data-empty-overlay]'), has('[data-tool-buttons]'), has('[data-toolbar]')]).toEqual([false, true, false, true])
  // nodes, root → toolbar only
  act(() => { store.getState().addNode('p1', 'editor', { x: 10, y: 10 }, { width: 100, height: 100 }) })
  expect([has('[data-welcome]'), has('[data-empty-overlay]'), has('[data-tool-buttons]'), has('[data-toolbar]')]).toEqual([false, false, false, true])
  expect(has('[data-node-id]')).toBe(true)
  // nodes, no root → toolbar only
  setRoot('')
  expect([has('[data-welcome]'), has('[data-empty-overlay]'), has('[data-tool-buttons]'), has('[data-toolbar]')]).toEqual([false, false, false, true])
})


test('T-I-002 mounting a canvas holds and releases the workspace overview subscription', async () => {
  const release = vi.fn()
  const get = vi.fn().mockResolvedValue([])
  const previous = window.electronAPI
  window.electronAPI = { ...previous, onAgentOverviewChanged: vi.fn(() => release), agentOverviewGet: get } as never
  try {
    await act(async () => { root.render(<CanvasPanel panelId="cp" workspaceId="ws" nodeId="n" />) })
    expect(get).toHaveBeenCalledExactlyOnceWith('ws')
    await act(async () => root.render(null))
    expect(release).toHaveBeenCalledExactlyOnceWith()
  } finally { window.electronAPI = previous }
})

test('T-U-018 canvas unmount discards the view; T-U-019 releases view and canvas subscriptions', async () => {
  const { useShowRelatedStore } = await import('../stores/showRelatedStore')
  const off = vi.fn()
  const previous = window.electronAPI
  window.electronAPI = { ...previous, onAgentOverviewChanged: vi.fn(() => off), agentOverviewGet: vi.fn().mockResolvedValue([]),
    onBoardState: vi.fn(() => off), boardState: () => new Promise(() => {}), onMapState: vi.fn(() => off), mapState: () => new Promise(() => {}) } as never
  const panels = { cp: { id: 'cp', type: 'canvas' }, p: { id: 'p', type: 'editor', title: 'Home' } }
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels }] } as never)
  const canvas = getOrCreateCanvasStoreForPanel('cp')
  const id = canvas.getState().addNode('p', 'editor', { x: 10, y: 10 }, { width: 100, height: 100 })
  canvas.setState({ selection: [id] })
  try {
    await act(async () => { render() })
    act(() => useShowRelatedStore.getState().open('cp'))
    expect(useShowRelatedStore.getState().view?.canvasPanelId).toBe('cp')
    act(() => root.render(null))
    expect(useShowRelatedStore.getState().view).toBeNull()
    expect(off).toHaveBeenCalledExactlyOnceWith()
  } finally { window.electronAPI = previous }
})

// Toolbar and Sidebar REQ-011.1 and REQ-014: where the floating bar renders.
const renderIn = (windowType: 'main' | 'dock', ...panelIds: string[]) => act(() => root.render(
  <WindowTypeContext.Provider value={windowType}>
    {panelIds.map((id) => <CanvasPanel key={id} panelId={id} workspaceId="ws" nodeId="n" />)}
  </WindowTypeContext.Provider>,
))
const count = (sel: string) => host.querySelectorAll(sel).length

test('T-U-026 in Right position no canvas in the main window renders a bar, nested ones included, and every canvas keeps its minimap button', () => {
  setRoot('/repo')
  act(() => useSettingsStore.setState({ toolbarPosition: 'right' }))
  try {
    // A canvas and a nested canvas: the second sits inside the first's canvas
    // store, as a canvas window on a canvas does.
    act(() => root.render(
      <WindowTypeContext.Provider value="main">
        <CanvasPanel panelId="cp" workspaceId="ws" nodeId="n" />
        <CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('cp')}>
          <CanvasPanel panelId="nested" workspaceId="ws" nodeId="n2" />
        </CanvasStoreProvider>
      </WindowTypeContext.Provider>,
    ))
    expect(count('[data-toolbar]')).toBe(0)
    expect(count('[data-testid="minimap-toggle"]')).toBe(2)
    // Bottom brings the bars back on both, live.
    act(() => useSettingsStore.setState({ toolbarPosition: 'bottom' }))
    expect(count('[data-toolbar]')).toBe(2)
    expect(count('[data-testid="minimap-toggle"]')).toBe(2)
  } finally {
    act(() => useSettingsStore.setState({ toolbarPosition: 'bottom' }))
    releaseCanvasStoreForPanel('nested')
  }
})

test('T-U-031 a canvas in a detached window keeps its bar in Right position, unchanged by switching (no Voice there: T-U-002)', () => {
  setRoot('/repo')
  act(() => useSettingsStore.setState({ toolbarPosition: 'right' }))
  try {
    renderIn('dock', 'cp')
    expect(count('[data-toolbar]')).toBe(1)
    // The bar here is the full bar less Voice: that it has no Voice button is
    // T-U-002 (CanvasToolbar in a dock window); the main window's Voice moves
    // with the setting (T-U-032).
    act(() => useSettingsStore.setState({ toolbarPosition: 'bottom' }))
    expect(count('[data-toolbar]')).toBe(1)
    act(() => useSettingsStore.setState({ toolbarPosition: 'right' }))
    expect(count('[data-toolbar]')).toBe(1)
  } finally {
    act(() => useSettingsStore.setState({ toolbarPosition: 'bottom' }))
  }
})
