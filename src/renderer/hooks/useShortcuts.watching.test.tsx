// =============================================================================
// useShortcuts — a screen not in control (Always-On Server REQ-020 AC2, GAP-035):
// Delete and the Arrange shortcut aimed outside the workspace area (the window's
// body after a click on empty chrome) delete and arrange nothing, and the strip nudges.
// Always-On Server Test Plan T-U-23.2.19.
// Always-On Server Fixes REQ-014 AC1, AC2 (Test Plan T-I-23.3.17): with keyboard
// focus in a panel while watching, the window's gate lets the keys of the actions
// that change nothing through to this handler, which runs them; the others are
// refused at the gate and the strip flashes. The palette's half is in
// CommandPalette.watching.test.tsx. Matt's ruling, 2026-12-11, on B0.2's unsorted
// actions is pinned in the last describe, for macOS and Linux.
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
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { useSettingsStore } from '../stores/settingsStore'
import { setActivePanel } from '../lib/activePanel'
import { installWorkspaceControl, keyPassesWhileWatching, resetWorkspaceControlForTests, useControlStore } from '../lib/workspace/workspaceControl'
import { getResolvedShortcuts, matchShortcutEvent } from '../stores/shortcutStore'
import { useShowRelatedStore } from '../stores/showRelatedStore'
import { runAction } from '../lib/runAction'
import type { ShortcutAction } from '../../shared/types'
import { useUIStore } from '../stores/uiStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CANVAS = 'canvas-1'
const ROOT = '/tmp/joined-project'
const primaryModifier = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
let canvas: StoreApi<CanvasStore>
let container: HTMLDivElement
let root: Root

function Harness({ store }: { store: StoreApi<CanvasStore> }) {
  useShortcuts(store)
  return null
}

function press(key: string, options?: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
  act(() => { document.body.dispatchEvent(event) })
  return event
}

function watching(): void {
  useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
}

beforeEach(() => {
  resetWorkspaceControlForTests()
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
    workspaces: [{ id: 'ws-1', name: 'Proj', color: '', rootPath: ROOT, panels: { [CANVAS]: { id: CANVAS, type: 'canvas', title: 'Canvas' } } } as never],
    selectedWorkspaceId: 'ws-1',
  })
  canvas = getOrCreateCanvasStoreForPanel(CANVAS) as unknown as StoreApi<CanvasStore>
  setActivePanel(CANVAS)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness store={canvas} />) })
})

afterEach(() => {
  setActivePanel(null)
  act(() => { root.unmount() })
  container.remove()
  releaseCanvasStoreForPanel(CANVAS)
  resetWorkspaceControlForTests()
})

describe('T-U-23.2.19 shortcuts aimed outside the workspace area while watching', () => {
  it('Delete with the body focused and a selection deletes nothing and nudges', () => {
    const a = canvas.getState().addNode('panel-a', 'editor', { x: 0, y: 0 })
    canvas.getState().selectAll()
    expect(canvas.getState().selection).toEqual([a])
    watching()

    const deleteSelection = vi.fn(async () => {})
    canvas.setState({ deleteSelection })

    const event = press('Delete')

    expect(event.defaultPrevented).toBe(true)
    expect(deleteSelection).not.toHaveBeenCalled()
    expect(canvas.getState().nodes[a]).toBeDefined()
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
  })

  it('Backspace the same way', () => {
    const a = canvas.getState().addNode('panel-a', 'editor', { x: 0, y: 0 })
    canvas.getState().selectAll()
    watching()
    const deleteSelection = vi.fn(async () => {})
    canvas.setState({ deleteSelection })
    press('Backspace')
    expect(deleteSelection).not.toHaveBeenCalled()
    expect(canvas.getState().nodes[a]).toBeDefined()
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
  })

  it('the Arrange shortcut arranges nothing and nudges', () => {
    const a = canvas.getState().addNode('panel-a', 'editor', { x: 0, y: 0 })
    const b = canvas.getState().addNode('panel-b', 'editor', { x: 5000, y: 3000 })
    canvas.getState().selectAll()
    const before = { a: { ...canvas.getState().nodes[a].origin }, b: { ...canvas.getState().nodes[b].origin } }
    watching()
    press('g', primaryModifier)
    expect(canvas.getState().nodes[a].origin).toEqual(before.a)
    expect(canvas.getState().nodes[b].origin).toEqual(before.b)
    expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
  })

  it('in control, Delete still deletes the selection and nothing nudges', () => {
    canvas.getState().addNode('panel-a', 'editor', { x: 0, y: 0 })
    canvas.getState().selectAll()
    useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false })
    const deleteSelection = vi.fn(async () => {})
    canvas.setState({ deleteSelection })
    press('Delete')
    expect(deleteSelection).toHaveBeenCalledExactlyOnceWith()
    expect(useControlStore.getState().nudge).toBeNull()
  })
})

describe('T-I-23.3.17 with focus in a panel while watching, the shortcuts that change nothing run (REQ-014)', () => {
  let stopGate: () => void = () => {}
  let field: HTMLTextAreaElement
  let area: HTMLDivElement

  function pressInPanel(key: string, options?: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    act(() => { field.dispatchEvent(event) })
    return event
  }

  beforeEach(() => {
    area = document.createElement('div')
    area.className = 'main-window-shell-root'
    area.innerHTML = '<div data-panel-host="editor-1"><textarea></textarea></div>'
    document.body.appendChild(area)
    field = area.querySelector('textarea')!
    stopGate = installWorkspaceControl(() => 'ws-1')
    watching()
    useUIStore.setState({ showCommandPalette: false })
  })
  afterEach(() => { stopGate(); area.remove(); useUIStore.setState({ showCommandPalette: false }) })

  it('the Toggle Sidebar shortcut reaches the handler and toggles the sidebar; no flash (AC1)', () => {
    const before = useUIStore.getState().leftSidebarHidden
    pressInPanel('b', primaryModifier)
    expect(useUIStore.getState().leftSidebarHidden).toBe(!before)
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('the Command Palette shortcut opens the palette; no flash (AC3)', () => {
    pressInPanel('k', primaryModifier)
    expect(useUIStore.getState().showCommandPalette).toBe(true)
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('the Settings shortcut passes the gate so the menu can take it; no flash (AC1)', () => {
    const event = pressInPanel(',', primaryModifier)
    expect(event.defaultPrevented).toBe(false)
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('a rebound Toggle Sidebar passes on its new chord (AC4)', () => {
    useSettingsStore.setState({ customShortcuts: { toggleSidebar: { key: 'j', command: true, shift: false, option: true, control: false } } as never })
    const before = useUIStore.getState().leftSidebarHidden
    pressInPanel('j', { ...primaryModifier, altKey: true, code: 'KeyJ' })
    expect(useUIStore.getState().leftSidebarHidden).toBe(!before)
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('the New Terminal shortcut and plain typing are refused: prevented, nothing opened, the strip flashes (AC2)', () => {
    const panelsBefore = Object.keys(useAppStore.getState().workspaces[0].panels)
    const newTerminal = pressInPanel('t', primaryModifier)
    expect(newTerminal.defaultPrevented).toBe(true)
    expect(Object.keys(useAppStore.getState().workspaces[0].panels)).toEqual(panelsBefore)
    expect(useControlStore.getState().nudge?.count).toBe(1)
    const typed = pressInPanel('x')
    expect(typed.defaultPrevented).toBe(true)
    expect(useControlStore.getState().nudge?.count).toBe(2)
  })
})

// Matt's ruling, 2026-12-11 (B0.2's unsorted actions): the keys that only move this
// screen's own view or copy pass while watching; the voice actions stay refused, on
// each platform's own binding (⌘ on macOS, Ctrl on Linux). The menu-only actions are
// checked through runAction, where the menu and the palette send them.
describe('T-I-23.3.17 Matt\'s ruling: focus, navigate, related and context keys pass; voice keys and the server\'s menu actions are refused', () => {
  const originalCapture = useSettingsStore.getState().optimizationCapture
  const ALLOWED = ['focusNext', 'focusPrevious', 'navigateUp', 'navigateDown', 'navigateLeft', 'navigateRight', 'showRelated', 'contextReadout', 'contextCopy', 'contextFlag'] as const
  const VOICE = ['voiceNew', 'voiceContinue', 'dictate'] as const
  const realPlatform = process.platform
  let stopGate: () => void = () => {}
  let area: HTMLDivElement
  let field: HTMLTextAreaElement

  /** The chord a person presses for `action` on `platform`, as the screen resolves it. */
  function chordFor(action: ShortcutAction, platform: 'darwin' | 'linux'): KeyboardEventInit & { key: string } {
    const binding = getResolvedShortcuts()[action]
    const mac = platform === 'darwin'
    return {
      key: binding.key === '\t' ? 'Tab' : binding.key === '↑' ? 'ArrowUp' : binding.key === '↓' ? 'ArrowDown' : binding.key === '←' ? 'ArrowLeft' : binding.key === '→' ? 'ArrowRight' : binding.key,
      metaKey: mac ? binding.command : false,
      ctrlKey: mac ? binding.control : binding.command || binding.control,
      altKey: binding.option,
      shiftKey: binding.shift,
    }
  }

  beforeEach(() => {
    area = document.createElement('div')
    area.className = 'main-window-shell-root'
    area.innerHTML = '<div data-panel-host="editor-1"><textarea></textarea></div>'
    document.body.appendChild(area)
    field = area.querySelector('textarea')!
    useSettingsStore.setState({ optimizationCapture: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '/synthetic/journal' } })
    // The voice actions have no default key: bound here, as a person would bind them.
    useSettingsStore.setState({ customShortcuts: {
      voiceNew: { key: 'v', command: true, shift: true, option: true, control: false },
      voiceContinue: { key: 'b', command: true, shift: true, option: true, control: false },
      dictate: { key: 'd', command: true, shift: true, option: true, control: false },
    } as never })
    stopGate = installWorkspaceControl(() => 'ws-1')
    watching()
  })
  afterEach(() => {
    stopGate()
    useSettingsStore.setState({ optimizationCapture: originalCapture })
    area.remove()
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  })

  for (const platform of ['darwin', 'linux'] as const) {
    it.each(ALLOWED)(`${platform}: %s's key passes the gate, with no flash`, action => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...chordFor(action, platform) })
      expect(matchShortcutEvent(event), 'the chord is this action\'s here').toBe(action)
      expect(keyPassesWhileWatching(event)).toBe(true)
      act(() => { field.dispatchEvent(event) })
      expect(useControlStore.getState().nudge).toBeNull()
    })

    it.each(VOICE)(`${platform}: %s's key is refused at the gate and the strip flashes`, action => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...chordFor(action, platform) })
      expect(matchShortcutEvent(event)).toBe(action)
      expect(keyPassesWhileWatching(event)).toBe(false)
      act(() => { field.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(true)
      expect(useControlStore.getState().nudge?.count).toBe(1)
    })
  }

  it.each(['manageLayouts', 'reloadWorkspace', 'voiceNew'])('%s from the menu or palette runs nothing and flashes', async action => {
    await act(async () => { await runAction(action as never, canvas) })
    expect(useControlStore.getState().nudge?.count).toBe(1)
  })

  it('showRelated from the menu or palette runs here, with no flash', async () => {
    const toggle = vi.spyOn(useShowRelatedStore.getState(), 'toggle').mockImplementation(() => {})
    await act(async () => { await runAction('showRelated', canvas) })
    expect(toggle).toHaveBeenCalledWith(CANVAS)
    expect(useControlStore.getState().nudge).toBeNull()
    toggle.mockRestore()
  })
})
