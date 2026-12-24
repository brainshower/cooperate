// =============================================================================
// useShortcuts — Phase 13 Release to Canvas (REQ-010), Enter-zoom (REQ-012)
// and the tab keys' missing typing guard (REQ-025, stage 13f).
//
// Real canvas store, real runAction: the release logic lives there.
// =============================================================================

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
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { getActivePanelId, setActivePanel } from '../lib/activePanel'
import { focusedNodeId } from '../stores/canvas/selectionModel'
import { focusFraming } from '../stores/canvas/focusFraming'
import { detectShortcutPlatform, type ShortcutAction } from '../../shared/types'
import { resetSwitcherForTest, useSwitcherStore } from '../canvas/switcher/switcherStore'
import type { GuestForwardedAction } from '../../shared/shortcutPlatform'
import * as tabCycling from '../lib/canvas/tabCycling'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CANVAS = 'canvas-1'
const TERMINAL = 'term-1'
const EDITOR = 'editor-1'

let canvas: StoreApi<CanvasStore>
let container: HTMLDivElement
let root: Root
let left: string
let right: string
let guestAction: (action: GuestForwardedAction) => void
let menuAction: (action: ShortcutAction) => void
const claimKeyboard = vi.fn()

function Harness({ store }: { store: StoreApi<CanvasStore> }) {
  useShortcuts(store)
  return null
}

function dispatch(target: EventTarget, init: KeyboardEventInit & { key: string }): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

const cmd = () => (detectShortcutPlatform() === 'darwin' ? { metaKey: true } : { ctrlKey: true })

function focusSurface(kind: 'textarea' | 'terminal'): HTMLTextAreaElement {
  const el = document.createElement('textarea')
  if (kind === 'terminal') el.className = 'xterm-helper-textarea'
  container.appendChild(el)
  el.focus()
  expect(document.activeElement).toBe(el)
  return el
}

beforeEach(async () => {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onMenuTriggerAction: (cb: typeof menuAction) => { menuAction = cb; return () => {} },
    onMenuLoadLayout: () => () => {},
    uiBreakpoint: () => {},
    canvasClaimKeyboard: claimKeyboard,
    onContextAction: (cb: typeof guestAction) => { guestAction = cb; return () => {} },
    canvasSwitcherState: () => {},
  }
  claimKeyboard.mockClear()
  useSettingsStore.setState({ customShortcuts: {} })
  useAppStore.setState({
    workspaces: [{
      id: 'ws-1', name: 'Proj', color: '', rootPath: '/tmp/p',
      panels: {
        [CANVAS]: { id: CANVAS, type: 'canvas', title: 'Canvas' },
        [TERMINAL]: { id: TERMINAL, type: 'terminal', title: 'Terminal' },
        [EDITOR]: { id: EDITOR, type: 'editor', title: 'Editor' },
      },
    } as never],
    selectedWorkspaceId: 'ws-1',
  })
  canvas = getOrCreateCanvasStoreForPanel(CANVAS) as unknown as StoreApi<CanvasStore>
  canvas.setState({ containerSize: { width: 1200, height: 760 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } })
  left = canvas.getState().addNode(TERMINAL, 'terminal', { x: 0, y: 0 }, { width: 400, height: 300 })
  right = canvas.getState().addNode(EDITOR, 'editor', { x: 1000, y: 0 }, { width: 400, height: 300 })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness store={canvas} />) })
})

afterEach(() => {
  resetSwitcherForTest()
  act(() => { root.unmount() })
  container.remove()
  releaseCanvasStoreForPanel(CANVAS)
  setActivePanel(null)
  useUIStore.getState().setShowCommandPalette(false)
})

describe('Release to Canvas (REQ-010)', () => {
  it('T-U-028 with an active window and focus in a text surface, Cmd+Escape blurs, makes the canvas the active panel, leaves the window selected-not-active and does not move the viewport', async () => {
    act(() => { canvas.getState().focusNode(left) })
    setActivePanel(TERMINAL)
    const surface = focusSurface('textarea')
    canvas.setState({ zoomLevel: 0.8, viewportOffset: { x: 40, y: 50 } })

    const event = dispatch(surface, { key: 'Escape', ...cmd() })
    await act(async () => { await Promise.resolve() })

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).not.toBe(surface)
    expect(getActivePanelId()).toBe(CANVAS)
    expect(canvas.getState().selection).toEqual([left])
    expect(canvas.getState().selectionActive).toBe(false)
    expect(focusedNodeId(canvas.getState())).toBeNull()
    expect(canvas.getState().zoomLevel).toBe(0.8)
    expect(canvas.getState().viewportOffset).toEqual({ x: 40, y: 50 })

    // The next Cmd+Arrow navigates from that window.
    dispatch(document, { key: 'ArrowRight', ...cmd() })
    expect(canvas.getState().selection).toEqual([right])
    expect(canvas.getState().selectionActive).toBe(false)
  })

  it('T-U-029 with no active window, Cmd+Escape changes nothing', async () => {
    act(() => { canvas.getState().selectNodes([left, right], false) })
    setActivePanel(TERMINAL)
    const surface = focusSurface('textarea')
    dispatch(surface, { key: 'Escape', ...cmd() })
    await act(async () => { await Promise.resolve() })
    expect(canvas.getState().selection).toEqual([left, right])
    expect(canvas.getState().selectionActive).toBe(false)
    expect(getActivePanelId()).toBe(TERMINAL)
    expect(document.activeElement).toBe(surface)
  })

  it('T-U-030 Cmd+Escape is prevented and stopped before the Escape branch (no clearSelection), and is still handled with a terminal focused', async () => {
    act(() => { canvas.getState().focusNode(left) })
    const clearSelection = vi.spyOn(canvas.getState(), 'clearSelection')
    setActivePanel(TERMINAL)
    const terminal = focusSurface('terminal')
    let reachedTarget = false
    terminal.addEventListener('keydown', () => { reachedTarget = true })

    const event = dispatch(terminal, { key: 'Escape', ...cmd() })
    await act(async () => { await Promise.resolve() })

    expect(event.defaultPrevented).toBe(true)
    expect(reachedTarget).toBe(false)
    expect(clearSelection).not.toHaveBeenCalled()
    expect(canvas.getState().selection).toEqual([left])
    expect(canvas.getState().selectionActive).toBe(false)
    expect(getActivePanelId()).toBe(CANVAS)
    clearSelection.mockRestore()
  })

  it('T-U-031 plain Escape keeps today\'s paths: a focused terminal returns early, and on the canvas it clears the selection (INV-01)', () => {
    act(() => { canvas.getState().focusNode(left) })
    setActivePanel(TERMINAL)
    const terminal = focusSurface('terminal')
    let reachedTarget = false
    terminal.addEventListener('keydown', () => { reachedTarget = true })
    const event = dispatch(terminal, { key: 'Escape' })
    expect(event.defaultPrevented).toBe(false)
    expect(reachedTarget).toBe(true)
    expect(canvas.getState().selection).toEqual([left])
    expect(canvas.getState().selectionActive).toBe(true)

    // On the canvas (nothing typing): Escape clears the selection, as today.
    terminal.remove()
    setActivePanel(CANVAS)
    act(() => { canvas.getState().selectNodes([left], false) })
    const plain = dispatch(document, { key: 'Escape' })
    expect(plain.defaultPrevented).toBe(false)
    expect(canvas.getState().selection).toEqual([])
  })
})

describe('Enter activates and zooms (REQ-012)', () => {
  it('T-U-037 Enter with one selected, inactive window calls focusNode and starts the camera toward focusFraming of that window', () => {
    setActivePanel(CANVAS)
    act(() => { canvas.getState().selectNodes([right], false) })
    const focusNode = vi.spyOn(canvas.getState(), 'focusNode')
    const event = dispatch(document, { key: 'Enter' })
    expect(event.defaultPrevented).toBe(true)
    expect(focusNode).toHaveBeenCalledWith(right)
    expect(focusedNodeId(canvas.getState())).toBe(right)
    // jsdom has rAF; the camera is in flight toward the framing target.
    const target = focusFraming({ origin: { x: 1000, y: 0 }, size: { width: 400, height: 300 } }, { width: 1200, height: 760 })
    return new Promise<void>((resolve) => {
      const poll = () => {
        const s = canvas.getState()
        if (Math.abs(s.zoomLevel - target.zoom) < 0.0005 && Math.abs(s.viewportOffset.x - target.offset.x) < 0.5) {
          expect(s.zoomLevel).toBeCloseTo(target.zoom, 3)
          expect(s.viewportOffset.y).toBeCloseTo(target.offset.y, 0)
          focusNode.mockRestore()
          resolve()
        } else setTimeout(poll, 10)
      }
      poll()
    })
  })

  it('T-U-038 Enter guards are unchanged: no effect with a terminal or text surface focused, with keynav focused, or with the palette open', () => {
    act(() => { canvas.getState().selectNodes([right], false) })
    const focusNode = vi.spyOn(canvas.getState(), 'focusNode')

    setActivePanel(TERMINAL)
    const terminal = focusSurface('terminal')
    dispatch(terminal, { key: 'Enter' })
    terminal.remove()

    setActivePanel(CANVAS)
    const text = focusSurface('textarea')
    dispatch(text, { key: 'Enter' })
    text.remove()

    const keynav = document.createElement('div')
    keynav.setAttribute('data-keynav', '')
    keynav.tabIndex = 0
    container.appendChild(keynav)
    keynav.focus()
    dispatch(keynav, { key: 'Enter' })
    keynav.remove()

    act(() => useUIStore.getState().setShowCommandPalette(true))
    dispatch(document, { key: 'Enter' })
    act(() => useUIStore.getState().setShowCommandPalette(false))

    expect(focusNode).not.toHaveBeenCalled()
    expect(canvas.getState().selectionActive).toBe(false)
    expect(canvas.getState().zoomLevel).toBe(1)
    focusNode.mockRestore()
  })
})

describe('Next Tab / Previous Tab keys (REQ-025)', () => {
  it('T-U-080 nextTab runs with a terminal or text surface focused (no typing guard), and the chord is prevented', async () => {
    const cycle = vi.spyOn(tabCycling, 'cycleActiveTab').mockReturnValue('none')
    const mac = detectShortcutPlatform() === 'darwin'
    const next = mac ? { key: ']', metaKey: true, shiftKey: true } : { key: 'PageDown', ctrlKey: true }
    const previous = mac ? { key: '[', metaKey: true, shiftKey: true } : { key: 'PageUp', ctrlKey: true }

    setActivePanel(TERMINAL)
    const terminal = focusSurface('terminal')
    const fromTerminal = dispatch(terminal, next)
    await act(async () => { await Promise.resolve() })
    expect(fromTerminal.defaultPrevented).toBe(true)
    expect(cycle).toHaveBeenLastCalledWith('next')
    terminal.remove()

    setActivePanel(EDITOR)
    const text = focusSurface('textarea')
    const fromText = dispatch(text, previous)
    await act(async () => { await Promise.resolve() })
    expect(fromText.defaultPrevented).toBe(true)
    expect(cycle).toHaveBeenLastCalledWith('previous')
    expect(cycle).toHaveBeenCalledTimes(2)
    cycle.mockRestore()
  })
})

describe('T-U-019 conditional guest keyboard claim', () => {
  it.each(['guest releaseToCanvas', 'menu zoomToFit'] as const)('T-U-028 %s claims keyboard exactly once', async (origin) => {
    act(() => { canvas.getState().focusNode(left) })
    setActivePanel(TERMINAL)
    const guest = document.createElement('webview')
    guest.tabIndex = 0; container.append(guest); guest.focus()
    expect(document.activeElement).toBe(guest)

    await act(async () => {
      if (origin === 'guest releaseToCanvas') guestAction('releaseToCanvas')
      else menuAction('zoomToFit')
    })

    expect(claimKeyboard).toHaveBeenCalledExactlyOnceWith()
    expect(document.activeElement).not.toBe(guest)
    expect(getActivePanelId()).toBe(CANVAS)
    expect(canvas.getState().selection).toEqual([left])
    expect(canvas.getState().selectionActive).toBe(false)
  })

  it.each(['focusNext', 'releaseToCanvas'] as const)('%s no-op leaves a docked webview focused', async (action) => {
    canvas.setState({ nodes: {}, selection: [], selectionActive: false })
    setActivePanel(CANVAS)
    const guest = document.createElement('webview')
    guest.tabIndex = 0; container.append(guest); guest.focus()
    expect(document.activeElement).toBe(guest)
    await act(async () => guestAction(action))
    expect(document.activeElement).toBe(guest)
    expect(claimKeyboard).not.toHaveBeenCalled()
  })
  it('an opened switcher claims focus once and blurs the webview', async () => {
    canvas.getState().focusNode(left); setActivePanel(TERMINAL)
    const guest = document.createElement('webview')
    guest.tabIndex = 0; container.append(guest); guest.focus()
    await act(async () => guestAction('focusNext'))
    expect(useSwitcherStore.getState().open).toBe(true)
    expect(document.activeElement).not.toBe(guest)
    expect(claimKeyboard).toHaveBeenCalledExactlyOnceWith()
  })
})

describe('hover-targeted zoom shortcut', () => {
  it.each([false, true])('T-U-088 activates the hovered window using the resolved shortcut (custom=%s)', async (custom) => {
    const { installHoverZoomTarget } = await import('../lib/canvas/hoverZoomTarget')
    setActivePanel(CANVAS)
    canvas.setState({ selection: [left], selectionActive: false })
    container.dataset.canvasContainer = ''
    container.dataset.canvasPanelId = CANVAS
    const hovered = document.createElement('div')
    hovered.dataset.nodeId = right
    container.append(hovered)
    const original = document.elementFromPoint
    document.elementFromPoint = () => hovered
    const cleanup = installHoverZoomTarget(container, canvas, CANVAS)
    const zoom = vi.spyOn(canvas.getState(), 'zoomToSelection')
    if (custom) useSettingsStore.setState({ customShortcuts: { zoomToSelection: { key: 'j', command: true, control: false, option: false, shift: false } } })
    try {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 25, clientY: 30, bubbles: true }))
      expect(hovered.hasAttribute('data-zoom-hover-target')).toBe(true)
      dispatch(document, { key: detectShortcutPlatform() === 'darwin' ? 'Meta' : 'Control', ...cmd() })
      expect(hovered.hasAttribute('data-zoom-hover-target')).toBe(true)
      dispatch(document, { key: custom ? 'j' : '2', ...cmd() })
      expect(canvas.getState().selection).toEqual([right])
      expect(canvas.getState().selectionActive).toBe(true)
      expect(zoom).toHaveBeenCalledExactlyOnceWith()
      expect(hovered.hasAttribute('data-zoom-hover-target')).toBe(false)
    } finally {
      cleanup()
      hovered.remove()
      document.elementFromPoint = original
      canvas.getState().cancelZoomAnimation()
    }
  })
})
