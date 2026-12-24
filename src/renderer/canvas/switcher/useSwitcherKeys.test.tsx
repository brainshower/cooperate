// Phase 13 REQ-009.1–2 — the capture keydown / keyup pair while the switcher is open.
// Test Plan: canvas-keyboard-navigation §4.2.2
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { SwitcherItem } from '../../lib/canvas/switcherItems'
import { useSettingsStore } from '../../stores/settingsStore'
import { useSwitcherKeys } from './useSwitcherKeys'
import { resetSwitcherForTest, useSwitcherStore, setSwitcherEnvForTest } from './switcherStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Harness(): null { useSwitcherKeys(); return null }

let container: HTMLDivElement
let root: Root
let committed: SwitcherItem[]
let restore: () => void
let guestListener: ((event: unknown) => void) | null

const items: SwitcherItem[] = ['a', 'b', 'c'].map((id, i) => ({ key: `p:${id}`, kind: 'panel', panelId: id, nodeId: `n${i}`, stackId: 's', indexInStack: 0 }))

function openWith(hold = { command: false, control: true, option: false }): void {
  useSwitcherStore.setState({ open: true, canvasPanelId: 'canvas-1', items, highlight: 1, holdModifiers: hold, overlayShown: true, scale: 1, canvasSize: { width: 1200, height: 760 }, pointerArmed: false })
}

function key(type: 'keydown' | 'keyup', init: KeyboardEventInit & { key: string }, target: EventTarget = document): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

beforeEach(() => {
  guestListener = null
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
    canvasSwitcherState: vi.fn(),
    onCanvasSwitcherKey: (cb: (event: unknown) => void) => { guestListener = cb; return () => { guestListener = null } },
  }
  useSettingsStore.setState({ customShortcuts: {} })
  committed = []
  restore = setSwitcherEnvForTest({
    commitEnv: () => ({
      canvas: { setNodeDockLayout: () => {}, focusNode: () => {}, touchItem: () => {}, zoomToSelection: () => {} },
      dockStoreFor: () => undefined,
      browserController: () => null,
      writeActiveTab: () => {},
      setActivePanel: (id) => { committed.push(items.find((item) => item.panelId === id)!) },
    }),
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  resetSwitcherForTest()
  restore()
})

describe(useSwitcherKeys, () => {
  it('T-U-027 the capture keyup commits only when no hold modifier remains; Tab, arrows and Escape are prevented and stopped while open; the listener is removed when closed', () => {
    const surface = document.createElement('textarea')
    surface.className = 'xterm-helper-textarea'
    container.appendChild(surface)
    let reached = 0
    surface.addEventListener('keydown', () => { reached += 1 })

    act(() => openWith())
    // Shift release mid-gesture (Control still held): no commit.
    key('keyup', { key: 'Shift', ctrlKey: true }, surface)
    expect(useSwitcherStore.getState().open).toBe(true)
    expect(committed).toEqual([])

    // Plain Tab (Control released? no — any Tab keydown while open steps) and arrows move; Escape cancels. None reach the surface.
    const tab = key('keydown', { key: 'Tab' }, surface)
    expect(tab.defaultPrevented).toBe(true)
    expect(useSwitcherStore.getState().highlight).toBe(2)
    const shiftTab = key('keydown', { key: 'Tab', shiftKey: true }, surface)
    expect(shiftTab.defaultPrevented).toBe(true)
    expect(useSwitcherStore.getState().highlight).toBe(1)
    const down = key('keydown', { key: 'ArrowDown', ctrlKey: true }, surface)
    expect(down.defaultPrevented).toBe(true)
    expect(useSwitcherStore.getState().highlight).toBe(2)
    const up = key('keydown', { key: 'ArrowUp' }, surface)
    expect(up.defaultPrevented).toBe(true)
    expect(useSwitcherStore.getState().highlight).toBe(1)
    expect(reached).toBe(0)
    // A letter is not the switcher's; it reaches the surface.
    key('keydown', { key: 'x' }, surface)
    expect(reached).toBe(1)

    // The hold modifier release commits to the highlight.
    const release = key('keyup', { key: 'Control', ctrlKey: false }, surface)
    expect(release.defaultPrevented).toBe(true)
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(committed.map((item) => item.key)).toEqual(['p:b'])

    // Closed: the listeners are gone — Tab reaches the surface and nothing commits.
    const after = key('keydown', { key: 'Tab' }, surface)
    expect(after.defaultPrevented).toBe(false)
    expect(reached).toBe(2)
    key('keyup', { key: 'Control' }, surface)
    expect(committed).toHaveLength(1)

    // Escape cancels with nothing committed.
    act(() => openWith())
    const esc = key('keydown', { key: 'Escape' }, surface)
    expect(esc.defaultPrevented).toBe(true)
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(committed).toHaveLength(1)

    // A window blur cancels too ([ASSUMPTION-03]).
    act(() => openWith())
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(useSwitcherStore.getState().open).toBe(false)
  })

  it('guest switcher keys drive the same handlers; Option-hold ignores a Control release', () => {
    act(() => openWith({ command: false, control: false, option: true }))
    expect(guestListener).toBeTypeOf('function')
    act(() => guestListener!({ type: 'keyDown', key: 'Tab', meta: false, control: false, alt: true, shift: false }))
    expect(useSwitcherStore.getState().highlight).toBe(2)
    act(() => guestListener!({ type: 'keyDown', key: 'ArrowUp', meta: false, control: false, alt: true, shift: false }))
    expect(useSwitcherStore.getState().highlight).toBe(1)
    act(() => guestListener!({ type: 'keyUp', key: 'Control', meta: false, control: false, alt: true, shift: false }))
    expect(useSwitcherStore.getState().open).toBe(true)
    act(() => guestListener!({ type: 'keyUp', key: 'Alt', meta: false, control: false, alt: false, shift: false }))
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(committed.map((item) => item.key)).toEqual(['p:b'])
    expect(guestListener).toBeNull()
  })
})
