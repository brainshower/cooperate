// =============================================================================
// useShortcuts — a server browser's picture (a joined workspace's browser panel)
// sends every key to the page on the server, so the canvas leaves those keys
// alone: Space doesn't switch the tool, Backspace and Delete don't delete the
// selected panel, Cmd+A doesn't select every node (Always-On Server Fixes
// GAP-053, T-U-23.3.40). The same keys with focus on a plain element still act
// on the canvas.
// =============================================================================
// Test Plan: always-on-server-fixes §4.6.2
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null },
}))
vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { StoreApi } from 'zustand'
import { useShortcuts } from './useShortcuts'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel, type CanvasStore } from '../stores/canvasStore'
import { useAppStore } from '../stores/appStore'
import { isHandToolActive, useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { setActivePanel } from '../lib/activePanel'
import { isTextSurfaceFocused } from '../shared/PanelKeys'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CANVAS = 'canvas-1'
let canvas: StoreApi<CanvasStore>
let container: HTMLDivElement
let root: Root

function Harness({ store }: { store: StoreApi<CanvasStore> }) {
  useShortcuts(store)
  return null
}

function press(target: EventTarget, key: string, options?: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...options })
  act(() => { target.dispatchEvent(event) })
  return event
}

/** The browser panel's picture box as BrowserPicture renders it: focusable, marked. */
function pictureBox(): HTMLElement {
  const box = document.createElement('div')
  box.setAttribute('data-browser-picture-box', '')
  box.tabIndex = 0
  const picture = document.createElement('canvas')
  box.append(picture)
  container.append(box)
  box.focus()
  return box
}

function plainFocus(): HTMLElement {
  const plain = document.createElement('div')
  plain.tabIndex = 0
  container.append(plain)
  plain.focus()
  return plain
}

function selectedNode(): { id: string; deleteSelection: ReturnType<typeof vi.fn> } {
  const id = canvas.getState().addNode('browser-1', 'browser', { x: 0, y: 0 })
  canvas.getState().selectAll()
  const deleteSelection = vi.fn(async () => {})
  canvas.setState({ deleteSelection })
  return { id, deleteSelection }
}

beforeEach(() => {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
    uiBreakpoint: () => {},
    canvasClaimKeyboard: vi.fn(),
    onContextAction: () => () => {},
    canvasSwitcherState: () => {},
  }
  useSettingsStore.setState({ customShortcuts: {} })
  useAppStore.setState({
    workspaces: [{ id: 'ws-1', name: 'Proj', color: '', rootPath: '/tmp/p', panels: { [CANVAS]: { id: CANVAS, type: 'canvas', title: 'Canvas' } } } as never],
    selectedWorkspaceId: 'ws-1',
  })
  canvas = getOrCreateCanvasStoreForPanel(CANVAS) as unknown as StoreApi<CanvasStore>
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness store={canvas} />) })
  useUIStore.getState().setActiveTool('select')
})

afterEach(() => {
  setActivePanel(null)
  act(() => { root.unmount() })
  container.remove()
  releaseCanvasStoreForPanel(CANVAS)
})

describe('T-U-23.3.40 typing in a server browser\'s picture leaves the canvas alone (GAP-053)', () => {
  it('Space types into the page and never switches the canvas tool', () => {
    const box = pictureBox()
    for (let n = 0; n < 3; n++) expect(press(box, ' ').defaultPrevented).toBe(false)
    expect(isHandToolActive(useUIStore.getState())).toBe(false)
  })

  it('Backspace and Delete with the browser panel selected delete nothing', () => {
    const { id, deleteSelection } = selectedNode()
    const box = pictureBox()
    expect(press(box, 'Backspace').defaultPrevented).toBe(false)
    expect(press(box, 'Delete').defaultPrevented).toBe(false)
    expect(deleteSelection).not.toHaveBeenCalled()
    expect(canvas.getState().nodes[id]).toBeDefined()
  })

  it('Cmd+A selects in the page, not every node on the canvas', () => {
    canvas.getState().addNode('browser-1', 'browser', { x: 0, y: 0 })
    canvas.getState().addNode('editor-1', 'editor', { x: 900, y: 0 })
    const box = pictureBox()
    press(box, 'a', { metaKey: true })
    expect(canvas.getState().selection).toEqual([])
  })

  it('the panel key handler counts the picture as a surface that owns its keys', () => {
    const box = pictureBox()
    expect(isTextSurfaceFocused(box)).toBe(true)
    expect(isTextSurfaceFocused(plainFocus())).toBe(false)
  })

  it('with focus outside the picture, Space and Backspace still act on the canvas', () => {
    const { deleteSelection } = selectedNode()
    const plain = plainFocus()
    expect(press(plain, ' ').defaultPrevented).toBe(true)
    expect(isHandToolActive(useUIStore.getState())).toBe(true)
    press(plain, 'Backspace')
    expect(deleteSelection).toHaveBeenCalledExactlyOnceWith()
  })
})
