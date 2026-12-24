// =============================================================================
// useShortcuts — active-canvas routing regression test.
//
// Pins the fix for the bug where keyboard canvas actions (navigate/pan/zoom)
// were dispatched to the App-level *singleton* canvas store captured from
// context on mount, instead of the canvas the user is actually looking at.
//
// CanvasPanel gives each canvas its own per-panel store and marks itself the
// active panel via setActivePanel; getActiveCanvasOps derives the active canvas
// from it. Only the first canvas aliases the legacy singleton; any later canvas
// gets a fresh store. useShortcuts must resolve the *active* store at dispatch
// time — otherwise Cmd/Shift+Arrow fire but nothing moves on screen (the
// symptom from the field report).
// =============================================================================
// Test Plan: map-panel §4.3.6

import { describe, it, expect, beforeEach, afterEach, vi, test } from 'vitest'

// Heavy renderer modules whose import-time side effects explode under jsdom,
// pulled in transitively via the canvas/app stores. Mirrors the other hook tests.
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), setPendingTransfer: vi.fn() },
}))
vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import type { StoreApi } from 'zustand'
import { useShortcuts } from './useShortcuts'
import {
  getOrCreateCanvasStoreForPanel,
  releaseCanvasStoreForPanel,
  type CanvasStore,
} from '../stores/canvasStore'
import { useUIStore } from '../stores/uiStore'
import { setActivePanel } from '../lib/activePanel'
import { useSettingsStore } from '../stores/settingsStore'
import { registerPointerZoom } from '../lib/canvas/zoomToPointer'
import { storedShortcut } from '../../shared/types'

// Tell React this is an act() environment (silences the act warning + flushes effects).
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PRIMARY = 'panel-primary'
const ACTIVE = 'panel-active'

let primary: StoreApi<CanvasStore>
let active: StoreApi<CanvasStore>
let container: HTMLDivElement
let root: Root

function Harness({ store }: { store: StoreApi<CanvasStore> }) {
  useShortcuts(store)
  return null
}

function dispatchKey(init: Partial<KeyboardEventInit> & { key: string }) {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
  })
}

beforeEach(() => {
  // electronAPI is consumed in useShortcuts' effect (menu subscriptions).
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
  }

  // First panel inherits the legacy singleton; the second gets a fresh store.
  primary = getOrCreateCanvasStoreForPanel(PRIMARY) as unknown as StoreApi<CanvasStore>
  active = getOrCreateCanvasStoreForPanel(ACTIVE) as unknown as StoreApi<CanvasStore>
  // The user is looking at the second canvas.
  setActivePanel(ACTIVE)

  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  // Provider store is the singleton/primary — exactly what App passes.
  act(() => { root.render(<Harness store={primary} />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  releaseCanvasStoreForPanel(PRIMARY)
  releaseCanvasStoreForPanel(ACTIVE)
})

describe('useShortcuts active-canvas routing', () => {
  it.each(['darwin', 'linux', 'win32'])('%s primary+3 targets the canvas under the pointer', async (platform) => {
    const previousUrl = window.location.href
    const previousOverrides = useSettingsStore.getState().customShortcuts
    const point = { x: 150, y: 200 }
    const pointerTarget = document.createElement('div')
    pointerTarget.dataset.canvasContainer = ''
    const node = document.createElement('div')
    pointerTarget.appendChild(node)
    container.appendChild(pointerTarget)
    const zoom = vi.fn()
    const dispose = registerPointerZoom(pointerTarget, zoom)
    const hitTest = vi.fn().mockReturnValue(node)
    const previousHitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest })
    Object.assign(window.electronAPI, { windowCursorPosition: async () => point })
    try {
      window.history.replaceState({}, '', `?platform=${platform}`)
      useSettingsStore.setState({ customShortcuts: {} })
      const key = { key: '3', code: 'Digit3', metaKey: platform === 'darwin', ctrlKey: platform !== 'darwin' }
      dispatchKey(key)

      await vi.waitFor(() => expect(zoom).toHaveBeenCalledExactlyOnceWith(point))
      expect(hitTest).toHaveBeenCalledWith(point.x, point.y)

      hitTest.mockReturnValue(document.body)
      dispatchKey(key)
      await vi.waitFor(() => expect(hitTest).toHaveBeenCalledTimes(2))
      expect(zoom).toHaveBeenCalledTimes(1)
    } finally {
      dispose()
      Reflect.deleteProperty(document, 'elementFromPoint')
      if (previousHitTest) Object.defineProperty(document, 'elementFromPoint', previousHitTest)
      window.history.replaceState({}, '', previousUrl)
      useSettingsStore.setState({ customShortcuts: previousOverrides })
    }
  })

  it.each(['darwin', 'linux', 'win32'])('%s a custom Arrange Grid shortcut still arranges only the active canvas', async (platform) => {
    const previousUrl = window.location.href
    const previousOverrides = useSettingsStore.getState().customShortcuts
    try {
      window.history.replaceState({}, '', `?platform=${platform}`)
      useSettingsStore.setState({ customShortcuts: { autoLayout: storedShortcut('3', { command: true }) } })
      const firstSize = { width: 600, height: 300 }
      const secondSize = { width: 900, height: 400 }
      const first = active.getState().addNode('first-panel', 'editor', { x: 1000, y: 1000 }, firstSize)
      const second = active.getState().addNode('second-panel', 'editor', { x: 3000, y: 1000 }, secondSize)
      primary.getState().addNode('primary-panel', 'editor', { x: 2000, y: 2000 })
      active.getState().setContainerSize({ width: 800, height: 600 })
      const primaryBefore = primary.getState().nodes

      dispatchKey({ key: '3', code: 'Digit3', metaKey: platform === 'darwin', ctrlKey: platform !== 'darwin' })

      // Sections and Arranging §7.2 anchors the grid at the target's top left.
      expect(active.getState().nodes[first].origin).toStrictEqual({ x: 1000, y: 1000 })
      expect(active.getState().nodes[second].origin).toStrictEqual({ x: 1000, y: 1330 })
      expect(active.getState().nodes[first].size).toStrictEqual(firstSize)
      expect(active.getState().nodes[second].size).toStrictEqual(secondSize)
      await act(async () => {
        await vi.waitFor(() => expect(active.getState().zoomLevel).toBeLessThan(1))
      })
      expect(primary.getState().nodes).toBe(primaryBefore)
    } finally {
      window.history.replaceState({}, '', previousUrl)
      useSettingsStore.setState({ customShortcuts: previousOverrides })
    }
  })

  it.each(['darwin', 'linux', 'win32'])('%s primary+Arrow navigation targets the active canvas, not the captured singleton', platform => {
    const previousUrl = window.location.href
    window.history.replaceState({}, '', `?platform=${platform}`)
    try {
      // Two nodes on the ACTIVE canvas, left and right.
      const left = active.getState().addNode('left-panel', 'editor', { x: 0, y: 0 })
      const right = active.getState().addNode('right-panel', 'editor', { x: 2000, y: 0 })
      expect(left && right).toBeTruthy()
      // Cursor starts on the left node.
      act(() => { active.getState().selectNodes([left]) })

      dispatchKey({ key: 'ArrowRight', metaKey: platform === 'darwin', ctrlKey: platform !== 'darwin' })

      // Selection moved to the right node on the ACTIVE store...
      expect([...active.getState().selection]).toStrictEqual([right])
      // ...and the captured singleton/primary was never touched.
      expect(primary.getState().selection).toHaveLength(0)
    } finally { window.history.replaceState({}, '', previousUrl) }
  })

  it('Shift+Arrow pan moves the active canvas viewport, not the singleton', () => {
    const before = active.getState().viewportOffset
    const primaryBefore = primary.getState().viewportOffset

    dispatchKey({ key: 'ArrowUp', shiftKey: true })

    // animateViewportTo sets offsetAnimTarget and drives RAF; under jsdom the
    // target is committed via the easing loop, but the store's pan intent is
    // observable immediately as suppressAutoFocus + a changed target. Assert the
    // active store reacted and the primary did not.
    expect(active.getState().suppressAutoFocus).toBe(true)
    expect(primary.getState().suppressAutoFocus).toBe(false)
    expect(primaryBefore).toBe(primary.getState().viewportOffset)
    void before
  })
})

test('REQ051 Escape in a panel release row preserves canvas selection for the panel handler', () => {
  const id = active.getState().addNode('map-panel', 'map', { x: 0, y: 0 })
  act(() => active.getState().selectNodes([id]))
  const section = document.createElement('section'); section.dataset.panelKeyScope = ''
  const input = document.createElement('input'); section.append(input); container.append(section)
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(active.getState().selection).toStrictEqual([id])
})

test('T-U-5B.3.50 Escape from a panel body returns Hand to Select', () => {
  const section = document.createElement('section'); section.dataset.panelKeyScope = ''
  const body = document.createElement('div'); section.append(body); container.append(section)
  act(() => useUIStore.getState().setActiveTool('hand'))
  expect(useUIStore.getState().activeTool).toBe('hand')
  act(() => body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(useUIStore.getState().activeTool).toBe('select')
})

test('Escape inside an open menu keeps the canvas selection so the host panel stays focused', () => {
  const id = active.getState().addNode('search-panel', 'search', { x: 0, y: 0 })
  act(() => active.getState().selectNodes([id]))
  // The result menu is portalled to document.body, outside the panel's key scope.
  const menu = document.createElement('div'); menu.setAttribute('role', 'menu')
  const item = document.createElement('button'); item.setAttribute('role', 'menuitem')
  menu.append(item); document.body.append(menu)
  act(() => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(active.getState().selection).toStrictEqual([id])
  menu.remove()
})

test('Escape inside an open dialog keeps the canvas selection; once it closes, Escape clears it again', () => {
  const id = active.getState().addNode('search-panel', 'search', { x: 0, y: 0 })
  act(() => active.getState().selectNodes([id]))
  // The section and arrange dialogs are portalled to document.body.
  const dialog = document.createElement('dialog'); dialog.setAttribute('open', '')
  const cancel = document.createElement('button'); dialog.append(cancel); document.body.append(dialog)
  act(() => cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(active.getState().selection).toStrictEqual([id])
  // A click on the dialog's text can leave focus on the page itself: Escape still belongs to the dialog.
  act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(active.getState().selection).toStrictEqual([id])
  dialog.removeAttribute('open')
  act(() => cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(active.getState().selection).toStrictEqual([])
  dialog.remove()
})
