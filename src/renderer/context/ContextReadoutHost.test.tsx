// jsdom: T-I-007 (REQ-025) — mounting and updating the floating readout leaves
// document.activeElement and a live Selection unchanged and registers no panel.
// Test Plan: context-service §4.1.25
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { getEntry: () => undefined } }))

import type { CaptureRecord } from '../../shared/contextCapture'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import { ContextReadoutHost } from './ContextReadoutHost'
import { useCaptureStore } from './captureStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const guestClose: { current: (() => void) | null } = { current: null }

function record(seq: number, label: string): CaptureRecord {
  return {
    envelope: {
      capturedAt: '2026-09-21T10:00:00.000Z',
      path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'file', id: '/abs/a.md', label: 'a.md' }, { kind: 'selection', id: null, label, range: null, rangeUnavailable: 'preview', detail: { truncated: false, text: label } }],
      rendering: { windowId: 1, panel: { id: 'p-1', type: 'editor', mode: 'preview' }, location: null },
    },
    seq, source: 'readout', assemblyMs: 1, windowId: 1, readoutFocused: false,
  }
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      onContextCaptureBroadcast: () => () => {}, onContextReadoutPinFromDock: () => () => {}, contextReadoutPinInMain: vi.fn(), settingsSet: () => Promise.resolve(),
      contextReadoutState: vi.fn(), onContextReadoutClose: vi.fn((callback: () => void) => { guestClose.current = callback; return () => { guestClose.current = null } }),
    },
  })
  useSettingsStore.setState({ customShortcuts: {} })
  useCaptureStore.setState({ floating: null, lastRecord: null, floatingPosition: null })
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe(ContextReadoutHost, () => {
  it('T-I-007 opening and updating the floating readout keeps focus and the live selection, and registers no panel', () => {
    const surface = document.createElement('p')
    surface.textContent = 'the words the user selected'
    const input = document.createElement('input')
    document.body.append(surface, input)
    input.focus()
    const range = document.createRange()
    range.selectNodeContents(surface)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const panelsBefore = JSON.stringify(useAppStore.getState().workspaces.map((ws) => Object.keys(ws.panels)))

    act(() => { root.render(<ContextReadoutHost workspaceId="ws" />) })
    expect(document.querySelector('[data-testid="context-readout"]')).toBeNull()

    act(() => { useCaptureStore.getState().openFloating(record(1, 'first')) })
    const readout = document.querySelector<HTMLElement>('[data-testid="context-readout"]')!
    expect(readout).not.toBeNull()
    expect(readout.closest('[data-panel-host]')).toBeNull()
    expect(document.activeElement).toBe(input)
    expect(window.getSelection()!.toString()).toBe('the words the user selected')
    expect(readout.querySelector('[tabindex]:not([tabindex="-1"])')).toBeNull()
    // The JSON scroller is not a Tab stop (Chromium makes scrollers
    // focusable by default), and a mousedown anywhere in the readout is
    // default-prevented so the surface beneath keeps focus and selection.
    const json = readout.querySelector<HTMLElement>('[data-testid="context-readout-json"]')!
    expect(json.tabIndex).toBe(-1)
    for (const target of [json, readout.querySelector<HTMLElement>('[data-band="summary"]')!, readout.querySelector<HTMLElement>('[data-testid="context-readout-header"]')!]) {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      target.dispatchEvent(down)
      expect(down.defaultPrevented).toBe(true)
    }
    expect(document.activeElement).toBe(input)
    expect(window.getSelection()!.toString()).toBe('the words the user selected')
    // Main is told the readout is open, so a guest's Escape can close it.
    const state = window.electronAPI.contextReadoutState as ReturnType<typeof vi.fn>
    expect(state).toHaveBeenLastCalledWith(true)

    act(() => { useCaptureStore.getState().openFloating(record(2, 'second')) })
    const updated = document.querySelector<HTMLElement>('[data-testid="context-readout"]')!
    expect(updated.dataset.seq).toBe('2')
    expect(updated.textContent).toContain('second')
    expect(document.activeElement).toBe(input)
    expect(window.getSelection()!.toString()).toBe('the words the user selected')
    expect(JSON.stringify(useAppStore.getState().workspaces.map((ws) => Object.keys(ws.panels)))).toBe(panelsBefore)

    // Escape closes it, consuming that one press.
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { window.dispatchEvent(escape) })
    expect(escape.defaultPrevented).toBe(true)
    expect(document.querySelector('[data-testid="context-readout"]')).toBeNull()
    expect(document.activeElement).toBe(input)
    expect(window.getSelection()!.toString()).toBe('the words the user selected')

    expect((window.electronAPI.contextReadoutState as ReturnType<typeof vi.fn>)).toHaveBeenLastCalledWith(false)

    // X closes it too.
    act(() => { useCaptureStore.getState().openFloating(record(3, 'third')) })
    act(() => { document.querySelector<HTMLButtonElement>('[data-testid="context-readout"] [aria-label="Close"]')!.click() })
    expect(document.querySelector('[data-testid="context-readout"]')).toBeNull()

    // A guest's Escape arrives from main and closes it too.
    act(() => { useCaptureStore.getState().openFloating(record(5, 'guest')) })
    expect(guestClose.current).not.toBeNull()
    act(() => { guestClose.current!() })
    expect(document.querySelector('[data-testid="context-readout"]')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('drags by the header and holds the dragged position, clamped to the viewport (Matt, 2026-09-22)', () => {
    // jsdom lays nothing out, so the shell reports a real box of its own.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 600, top: 54, width: 440, height: 400, right: 1040, bottom: 454, x: 600, y: 54, toJSON: () => ({}),
    } as DOMRect)
    act(() => { root.render(<ContextReadoutHost workspaceId="ws" />) })
    act(() => { useCaptureStore.getState().openFloating(record(1, 'draggable')) })
    const shell = document.querySelector<HTMLElement>('[data-testid="context-readout"]')!
    const header = shell.querySelector<HTMLElement>('[data-testid="context-readout-header"]')!
    // Anchored until dragged: the CSS `right: 16px` still places it.
    expect(shell.style.left).toBe('')

    // Grab 100px in from the shell's left, 16px down from its top, and drop the
    // pointer at (300, 300): the shell's top-left follows to (200, 284).
    act(() => { header.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 700, clientY: 70 })) })
    act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 300 })) })
    expect(shell.style.left).toBe('200px')
    expect(shell.style.top).toBe('284px')
    expect(shell.style.right).toBe('auto')

    // Dragging past the bottom-right corner keeps the whole shell on screen
    // (jsdom's viewport is 1024 x 768).
    act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 4000, clientY: 4000 })) })
    expect(shell.style.left).toBe('584px')
    expect(shell.style.top).toBe('368px')

    // Released: further pointer movement no longer moves it.
    act(() => { window.dispatchEvent(new MouseEvent('mouseup', {})) })
    act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 100 })) })
    expect(shell.style.left).toBe('584px')

    // A mousedown on a header button does not start a drag (Pin and Close keep
    // their clicks), and the position survives a close and reopen.
    act(() => { shell.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 900, clientY: 70 })) })
    act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 700 })) })
    expect(document.querySelector<HTMLElement>('[data-testid="context-readout"]')!.style.left).toBe('584px')
    act(() => { window.dispatchEvent(new MouseEvent('mouseup', {})) })
    act(() => { useCaptureStore.getState().closeFloating() })
    act(() => { useCaptureStore.getState().openFloating(record(2, 'reopened')) })
    expect(document.querySelector<HTMLElement>('[data-testid="context-readout"]')!.style.left).toBe('584px')
    rect.mockRestore()
  })

  it('routes a pin from a dock window to main with the current record', () => {
    act(() => { root.render(<ContextReadoutHost workspaceId="ws" routePinsToMain />) })
    act(() => { useCaptureStore.getState().openFloating(record(4, 'pinned')) })
    act(() => { document.querySelector<HTMLButtonElement>('[data-testid="context-readout"] [aria-label="Pin to canvas"]')!.click() })
    expect(window.electronAPI.contextReadoutPinInMain).toHaveBeenCalledWith({ record: expect.objectContaining({ seq: 4 }) })
    expect(document.querySelector('[data-testid="context-readout"]')).toBeNull()
  })
})
