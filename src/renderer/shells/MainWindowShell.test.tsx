// Toolbar and Sidebar REQ-004.4, REQ-008.5 — Test Plan §4.1.4 (T-U-010). The
// floating Show sidebar toggle brings back a hidden rail, and only a workspace
// with no canvas has one. With a canvas the right side is the Voice panel alone.
// Test Plans: hotkey-review §4.2.4, toolbar-and-sidebar §4.1.4
import { storedShortcut } from "../../shared/types"
import { screen, fireEvent } from "@testing-library/react"
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock(import('../docking/DockZone'), () => ({ default: () => <div data-dock-zone="center"><div className="dock-tab-bar" /></div> }))
vi.mock('../docking/DockResizeHandle', () => ({ default: () => null }))
vi.mock(import('../lib/useWindowFullscreen'), () => ({ useWindowFullscreen: () => false }))
import MainWindowShell from './MainWindowShell'
import { DockStoreProvider } from '../stores/DockStoreContext'
import { createDockStore } from '../stores/dockStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { openVoiceView } from '../../agent/renderer/voice/voiceConversations'

let host: HTMLDivElement, root: Root
const panels = (canvas: boolean) => (canvas ? { cv: { id: 'cv', type: 'canvas', title: 'Canvas' } } : { t1: { id: 't1', type: 'terminal', title: 'Terminal' } })
function mount(canvas: boolean, dock = createDockStore()) {
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/p', panels: panels(canvas) } as never], selectedWorkspaceId: 'ws' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(
    <DockStoreProvider store={dock}>
      <MainWindowShell renderPanel={() => null} getPanelTitle={() => ''} />
    </DockStoreProvider>,
  ))
}
const showToggle = () => host.querySelector('button[aria-label="Show right sidebar"], button[aria-label="Show sidebar"]')
const rightPadding = () => [...host.querySelectorAll('style')].some(style => /padding-right/.test(style.textContent ?? ''))

beforeEach(() => { useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: null, leftSidebarHidden: false }) })
afterEach(() => { act(() => root.unmount()); host.remove(); useSettingsStore.setState({ toolbarPosition: 'bottom' }) })

describe('MainWindowShell — right reopen toggle', () => {
  it('T-U-010 with a canvas and the hidden flag set: no Show sidebar toggle and no tab-bar padding; opening Voice clears the flag', () => {
    useUIStore.setState({ rightSidebarHidden: true })
    mount(true)
    expect(showToggle()).toBeNull()
    expect(rightPadding()).toBe(false)
    act(() => { openVoiceView() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
    expect(showToggle()).toBeNull()
  })

  it('T-U-010 with no canvas a hidden rail gets the toggle and the padding; the toggle brings the rail back', () => {
    useUIStore.setState({ rightSidebarHidden: true })
    mount(false)
    const toggle = showToggle() as HTMLButtonElement | null
    expect(toggle).not.toBeNull()
    expect(rightPadding()).toBe(true)
    act(() => { toggle!.click() })
    expect(useUIStore.getState().rightSidebarHidden).toBe(false)
    expect(showToggle()).toBeNull()
  })
})

// Toolbar and Sidebar REQ-013 and REQ-015.3 — Test Plan §4.2.7 (T-U-032).
describe('MainWindowShell — toolbar position', () => {
  it('T-U-032 switching while hidden: Right shows the toggle and Bottom does not; the hidden state survives the round trip', () => {
    useSettingsStore.setState({ toolbarPosition: 'right' })
    useUIStore.setState({ rightSidebarHidden: true, activeRightSidebarView: 'cateAgent' })
    mount(true)
    expect(showToggle()).not.toBeNull()
    expect(rightPadding()).toBe(true)
    act(() => { useSettingsStore.setState({ toolbarPosition: 'bottom' }) })
    expect(showToggle()).toBeNull()
    expect(rightPadding()).toBe(false)
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: true, activeRightSidebarView: 'cateAgent' })
    act(() => { useSettingsStore.setState({ toolbarPosition: 'right' }) })
    const toggle = showToggle() as HTMLButtonElement | null
    expect(toggle).not.toBeNull()
    act(() => { toggle!.click() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
    expect(showToggle()).toBeNull()
  })

  // T-U-030's widths are in Sidebar.voice.test.tsx; this is its toggle half.
  it('T-U-030 Right with a canvas: a hidden sidebar shows the Show sidebar toggle, and the toggle brings the sidebar back with Voice', () => {
    useSettingsStore.setState({ toolbarPosition: 'right' })
    useUIStore.setState({ rightSidebarHidden: true, activeRightSidebarView: 'cateAgent' })
    mount(true)
    const toggle = showToggle() as HTMLButtonElement | null
    expect(toggle?.getAttribute('aria-label')).toBe('Show sidebar')
    expect(rightPadding()).toBe(true)
    act(() => { toggle!.click() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
    expect(showToggle()).toBeNull()
  })
})

// Always-On Server Fixes REQ-015 AC1, AC4 — Test Plan T-I-23.3.18 (the root's mark;
// the rest of the case is in workspaceControl.test.tsx). The style sheet keys the
// default pointer and the wheel-through rule off `data-watching`.
describe('MainWindowShell — a watching screen', () => {
  it('T-I-23.3.18 the workspace root carries data-watching while watching and Lost (the strip sits inside it, outside the gate and the cursor rule, C-21), and drops the mark on taking control', async () => {
    const { useControlStore, resetWorkspaceControlForTests } = await import('../lib/workspace/workspaceControl')
    resetWorkspaceControlForTests()
    mount(true)
    const shell = () => host.querySelector('.main-window-shell-root')!
    expect(shell().hasAttribute('data-watching')).toBe(false)
    act(() => { useControlStore.getState().set('/p', { inControl: false, holderName: 'Server Copy', lost: false }) })
    expect(shell().hasAttribute('data-watching')).toBe(true)
    expect(shell().querySelector('[data-control-strip]')).not.toBeNull()
    act(() => { useControlStore.getState().set('/p', { inControl: false, holderName: 'Server Copy', lost: true }) })
    expect(shell().hasAttribute('data-watching')).toBe(true)
    act(() => { useControlStore.getState().set('/p', { inControl: true, holderName: null, lost: false }) })
    expect(shell().hasAttribute('data-watching')).toBe(false)
    resetWorkspaceControlForTests()
  })
})

// Always-On Server Fixes REQ-012 AC6 — Test Plan T-I-23.3.14 (GAP-019): the two floating
// Show sidebar toggles are window chrome, so on a watching screen a click reaches them
// through the gate (installWorkspaceControl) and the sidebar comes back, with no flash.
describe('MainWindowShell — the Show sidebar toggles on a watching screen', () => {
  it('T-I-23.3.14 watching, a click on the left and the right Show sidebar toggle shows that sidebar and the strip does not flash', async () => {
    const { installWorkspaceControl, useControlStore, resetWorkspaceControlForTests } = await import('../lib/workspace/workspaceControl')
    resetWorkspaceControlForTests()
    useSettingsStore.setState({ toolbarPosition: 'right' })
    useUIStore.setState({ rightSidebarHidden: true, activeRightSidebarView: 'cateAgent', leftSidebarHidden: true })
    mount(true)
    const stop = installWorkspaceControl(() => 'ws')
    act(() => { useControlStore.getState().set('/p', { inControl: false, holderName: 'Server Copy', lost: false }) })
    const toggles = [...host.querySelectorAll<HTMLButtonElement>('[data-window-chrome] button[aria-label="Show sidebar"]')]
    expect(toggles).toHaveLength(2)
    for (const toggle of toggles) expect(toggle.closest('.main-window-shell-root[data-watching]')).not.toBeNull()
    act(() => { for (const toggle of toggles) toggle.click() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, leftSidebarHidden: false })
    expect(useControlStore.getState().nudge).toBeNull()
    stop()
    resetWorkspaceControlForTests()
  })
})

// Requirement: REQ-014 AC5. Reopening the hidden sidebar shall show the current sidebar key.
test('T-U-27B.4.11 the sidebar reopen button follows rebinding', () => {
  const previous = useSettingsStore.getState().customShortcuts
  vi.useFakeTimers()
  try {
    useSettingsStore.setState({ customShortcuts: { toggleSidebar: storedShortcut('i', { control: true }) } })
    useUIStore.setState({ leftSidebarHidden: true })
    mount(true)
    fireEvent.mouseOver(screen.getByRole('button', { name: 'Show sidebar' }))
    act(() => vi.advanceTimersByTime(250))
    expect(screen.getByRole('tooltip')).toHaveTextContent(/Show or Hide Sidebar(⌃|Ctrl\+)I/)
  } finally {
    vi.useRealTimers()
    useSettingsStore.setState({ customShortcuts: previous })
  }
})

// Requirement: REQ-024 AC3. Help shall use a pane when the canvas is in a background tab.
test('T-I-27D.3.03 follows the tab displayed in this window', () => {
  const dock = createDockStore()
  dock.getState().dockPanel('cv','center')
  dock.getState().dockPanel('t1','center')
  useUIStore.getState().setShowShortcutHelp(true)
  try {
    mount(true, dock)
    expect(screen.getByTestId('quick-view')).toHaveAttribute('data-mode','pane')
    act(() => dock.getState().undockPanel('t1'))
    expect(screen.getByTestId('quick-view')).toHaveAttribute('data-mode','floating')
    act(() => dock.getState().undockPanel('cv'))
    expect(screen.getByTestId('quick-view')).toHaveAttribute('data-mode','pane')
  } finally {
    act(() => useUIStore.getState().setShowShortcutHelp(false))
  }
})
