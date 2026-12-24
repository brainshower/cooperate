// =============================================================================
// Tests for WindowSwitcher — the cooperate window switcher's renderer shell
// (Cooperate Window Switcher Test Plan §4.2, E2E-269).
//
// The component subscribes to WINDOW_SWITCHER_VIEW over electronAPI and portals
// the picker into document.body. These tests drive the view callback directly
// and cover the renderer behaviors Plan.md's verification list names: footer
// visibility, the stable picker top edge when the footer appears, the
// highlighted row kept in view on resize, the portal placement Interface-Size
// (window-wide webFrame) scaling rides on, and the row/scrim choice IPC.
// =============================================================================

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

import { WindowSwitcher } from './WindowSwitcher'
import type { WindowSwitcherView } from '../../shared/windowSwitcher'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let originalAPI: Window['electronAPI']
let emitView: ((view: WindowSwitcherView | null) => void) | undefined
let choice: ReturnType<typeof vi.fn>
let resizeCallbacks: ResizeObserverCallback[]

function rect(top: number, bottom: number): DOMRect {
  return { x: 0, y: top, left: 0, right: 320, width: 320, top, bottom, height: bottom - top, toJSON: () => ({}) } as DOMRect
}

function view(over: Partial<WindowSwitcherView> = {}): WindowSwitcherView {
  return {
    sessionId: 1,
    rows: [
      { id: 11, name: 'Alpha' },
      { id: 22, name: 'Beta', folder: '/tmp/beta', number: 2 },
    ],
    currentId: 11,
    highlightedId: 22,
    showHints: false,
    ...over,
  }
}

beforeEach(() => {
  originalAPI = window.electronAPI
  choice = vi.fn()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onWindowSwitcherView: (cb: (view: WindowSwitcherView | null) => void) => { emitView = cb; return () => {} },
    windowSwitcherChoice: choice,
  }
  // The shell's keep-highlight-in-view effect constructs one on every mount.
  resizeCallbacks = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resizeCallbacks.push(callback) }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = originalAPI
  vi.unstubAllGlobals()
  emitView = undefined
})

function render(): void {
  act(() => { root.render(<WindowSwitcher />) })
}

function show(next: WindowSwitcherView | null): void {
  act(() => { emitView?.(next) })
}

const picker = () => document.body.querySelector<HTMLElement>('[data-testid="workspace-window-switcher"]')
const card = () => picker()!.querySelector<HTMLElement>('.workspace-window-switcher-card')!
const footer = () => card().querySelector('footer')!
const list = () => card().querySelector<HTMLElement>('.workspace-window-switcher-list')!
const options = () => [...picker()!.querySelectorAll<HTMLButtonElement>('[role="option"]')]

describe(WindowSwitcher, () => {
  it('renders nothing until main sends a view, and unmounts on a null view', () => {
    render()
    expect(picker()).toBeNull()
    show(view())
    expect(picker()).not.toBeNull()
    show(null)
    expect(picker()).toBeNull()
  })

  it('groups workspaces within the picker and sends the specific row choice', () => {
    render()
    show(view({ rows: [
      { id: 1, name: 'Product', windowId: 6 },
      { id: 2, name: 'Website', windowId: 6 },
      { id: 3, name: 'Research', windowId: 9 },
    ] }))
    expect(options().map(row => row.querySelector('.sr-only')?.textContent)).toStrictEqual(['This window', 'This window', 'Window 2'])
    act(() => options()[1].click())
    expect(choice).toHaveBeenCalledWith(view().sessionId, 2)
  })

  it('marks the current workspace and highlights the selected one', () => {
    render()
    show(view())
    const rows = options()
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Alpha')
    expect(rows[0].textContent).toContain('Current')
    expect(rows[0].getAttribute('aria-selected')).toBe('false')
    expect(rows[1].textContent).toContain('Beta')
    expect(rows[1].textContent).toContain('/tmp/beta')
    expect(rows[1].textContent).toContain('Window 2')
    expect(rows[1].getAttribute('aria-selected')).toBe('true')
    expect(list().getAttribute('aria-activedescendant')).toBe(rows[1].id)
  })

  it('shows no footer until the first arrow, then the Enter and Esc hints', () => {
    render()
    show(view({ showHints: false }))
    expect(card().textContent).toContain('Switch workspace')
    expect(footer().hidden).toBe(true)
    show(view({ showHints: true }))
    expect(footer().hidden).toBe(false)
    expect(footer().textContent).toContain('Enter')
    expect(footer().textContent).toContain('Select')
    expect(footer().textContent).toContain('Esc')
    expect(footer().textContent).toContain('Cancel')
  })

  it('keeps the picker top edge fixed when the footer appears', () => {
    render()
    show(view({ showHints: false }))
    const panel = card()
    // Simulated centering: without the footer the card's top is 120; with it the
    // taller card centers at 100. The shell must pin the original edge.
    panel.getBoundingClientRect = () => rect(footer().hidden ? 120 : 100, (footer().hidden ? 120 : 100) + 380)
    show(view({ showHints: true }))
    expect(panel.style.top).toBe('20px')
    // Layout top (100) + the inline offset keeps the visual top at the original 120.
    expect(100 + parseFloat(panel.style.top)).toBe(120)
  })

  it('keeps the highlighted row in view as the list resizes', () => {
    render()
    show(view({ highlightedId: 22 }))
    const region = list()
    region.getBoundingClientRect = () => rect(0, 100)
    const row = options()[1]
    let top = 10
    let bottom = 40
    row.getBoundingClientRect = () => rect(top, bottom)
    // The row sits inside the 0–100 viewport: no scroll adjustment.
    act(() => { for (const callback of resizeCallbacks) callback([], {} as ResizeObserver) })
    expect(region.scrollTop).toBe(0)
    // The window shrinks: the highlighted row falls below the bottom edge.
    top = 150
    bottom = 180
    act(() => { for (const callback of resizeCallbacks) callback([], {} as ResizeObserver) })
    expect(region.scrollTop).toBe(80)
  })

  it('portals the picker into document.body with no inline font size, so Interface-Size zoom scales it with the window', () => {
    render()
    show(view())
    const el = picker()!
    expect(el.parentElement).toBe(document.body)
    expect(host.contains(el)).toBe(false)
    // Scaling comes from the stylesheet's clamp on the card and the window-wide
    // webFrame zoom; the component must not pin its own pixel sizes.
    expect(el.style.fontSize).toBe('')
    expect(card().style.fontSize).toBe('')
  })

  it('clicking a row chooses that window and clicking the scrim chooses none', () => {
    render()
    show(view())
    act(() => { options()[1].dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(choice).toHaveBeenCalledTimes(1)
    expect(choice).toHaveBeenCalledWith(1, 22)
    act(() => { picker()!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(choice).toHaveBeenCalledTimes(2)
    expect(choice).toHaveBeenLastCalledWith(1, null)
  })
})