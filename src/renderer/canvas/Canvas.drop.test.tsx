// @vitest-environment jsdom
// PPTX Presentations REQ-013: a deck dropped on the canvas opens in the default
// app (PowerPoint, Keynote) and makes no panel; other dropped files still open
// as panels at the drop point. The real Canvas is mounted and a real drop event
// is dispatched on its container; the layers drawn inside it are stubbed.
// Test Plan: pptx-presentations §4.3.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ openDeck: vi.fn(async () => {}), openAsPanel: vi.fn(() => 'file-panel') }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, ptyIdForPanel: () => null, has: () => false, getEntry: () => undefined, dispose: vi.fn(), release: vi.fn(), disposeWorkspace: vi.fn(), resetRendering: vi.fn() },
}))
vi.mock('./ToolCreation', () => ({ useToolCreation: () => ({}) }))
vi.mock('./CanvasGrid', () => ({ default: () => null }))
vi.mock('./CanvasBackgroundImage', () => ({ default: () => null }))
vi.mock('./SnapGuides', () => ({ default: () => null }))
vi.mock('./GhostPlacementLayer', () => ({ default: () => null }))
vi.mock('./placementViz/PlacementVizOverlay', () => ({ default: () => null }))
vi.mock('./worktree', () => ({ WorktreeTerritoryGate: () => null }))
vi.mock('./relations/RelationOverlay', () => ({ RelationOverlay: () => null }))
vi.mock('./relations/VoicePulseLayer', () => ({ VoicePulseLayer: () => null }))
vi.mock('../lib/fs/fileRouting', () => ({ openFileAsPanel: h.openAsPanel }))
vi.mock('../lib/fs/presentationFiles', async (original) => ({ ...await original<typeof import('../lib/fs/presentationFiles')>(), openPresentationFile: h.openDeck }))

import Canvas from './Canvas'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { useAppStore } from '../stores/appStore'

let host: HTMLDivElement, root: Root
const appInitial = useAppStore.getState()
const createTerminal = vi.fn()

beforeEach(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
  HTMLCanvasElement.prototype.getContext = (() => null) as never
  h.openDeck.mockClear(); h.openAsPanel.mockClear(); createTerminal.mockClear()
  window.electronAPI = { ...(window.electronAPI ?? {}), fsStat: vi.fn(async () => ({ isDirectory: false })) } as never
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/repo', panels: {} } as never], selectedWorkspaceId: 'ws', createTerminal } as never)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(
    <CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('canvas-1')}>
      <Canvas workspaceId="ws" panelId="canvas-1" />
    </CanvasStoreProvider>,
  ))
})
afterEach(() => { act(() => root.unmount()); host.remove(); releaseCanvasStoreForPanel('canvas-1'); useAppStore.setState(appInitial, true) })

async function drop(paths: string[]) {
  const data: Record<string, string> = { 'application/cate-files': JSON.stringify(paths) }
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.assign(event, { clientX: 100, clientY: 80 })
  Object.defineProperty(event, 'dataTransfer', { value: { getData: (type: string) => data[type] ?? '', types: Object.keys(data), files: [] } })
  const container = host.querySelector<HTMLElement>('[data-canvas-container]')!
  await act(async () => { container.dispatchEvent(event) })
  // The handler awaits fsStat once per file.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

describe('Canvas — dropping a deck (PPTX Presentations REQ-013)', () => {
  it('T-I-001 a dropped deck opens in the default app and creates no panel', async () => {
    await drop(['/repo/Deck.pptx'])
    expect(h.openDeck).toHaveBeenCalledExactlyOnceWith('/repo/Deck.pptx', 'ws')
    expect(h.openAsPanel).not.toHaveBeenCalled()
    expect(createTerminal).not.toHaveBeenCalled()
  })

  it('T-I-001 a mixed drop sends the deck to the default app and the other file to a panel on this canvas', async () => {
    await drop(['/repo/Brand.potx', '/repo/notes.md'])
    expect(h.openDeck).toHaveBeenCalledExactlyOnceWith('/repo/Brand.potx', 'ws')
    expect(h.openAsPanel).toHaveBeenCalledTimes(1)
    expect(h.openAsPanel.mock.calls[0]).toStrictEqual(['ws', '/repo/notes.md', expect.any(Object), { target: 'canvas', canvasPanelId: 'canvas-1' }, undefined, { thisComputer: true }])
  })
})
