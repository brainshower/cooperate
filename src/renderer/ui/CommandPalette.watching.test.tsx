// =============================================================================
// The command palette on a watching screen (Always-On Server Fixes REQ-014 AC3;
// Test Plan T-I-23.3.17, the palette's half). It opens; a command follows its
// shortcut's rule: a changing one closes the palette, runs nothing and flashes
// the strip once; one that changes nothing runs.
// =============================================================================
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false },
}))
const runAction = vi.fn(async (..._args: unknown[]) => {})
vi.mock('../lib/runAction', () => ({ runAction: (...args: unknown[]) => runAction(...args) }))
const revealPanel = vi.fn(async (..._args: unknown[]) => true)
const NOTES = { id: 'panel-notes', type: 'editor', title: 'notes.md', filePath: '/tmp/watched-project/notes.md' }
vi.mock('../lib/workspace/useWorkspacePanelTree', () => ({
  useWorkspacePanelTree: () => ({ panels: { [NOTES.id]: NOTES }, orderedPanels: [NOTES] }),
}))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: (...args: unknown[]) => revealPanel(...args) }))

import { CommandPalette } from './CommandPalette'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { resetWorkspaceControlForTests, useControlStore } from '../lib/workspace/workspaceControl'

const ROOT = '/tmp/watched-project'
let host: HTMLDivElement
let root: Root
const appInitial = useAppStore.getState()
const command = (id: string) => host.querySelector<HTMLElement>(`[data-palette-command="${id}"]`)
const input = () => host.querySelector('input')!

function draw() {
  act(() => root.render(<WindowTypeContext.Provider value="main"><CommandPalette /></WindowTypeContext.Provider>))
}
function query(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  resetWorkspaceControlForTests()
  runAction.mockClear(); revealPanel.mockClear()
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: ROOT, panels: { [NOTES.id]: NOTES, canvas: { id: 'canvas', type: 'canvas', title: 'Canvas' } } } as never], selectedWorkspaceId: 'ws' })
  useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false })
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  useUIStore.getState().setShowCommandPalette(true)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  useUIStore.getState().setShowCommandPalette(false)
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  useAppStore.setState(appInitial, true)
  resetWorkspaceControlForTests()
})

describe('T-I-23.3.17 the palette while watching (REQ-014 AC3)', () => {
  it('a changing command (New Terminal) closes the palette, runs nothing and flashes the strip once', () => {
    draw(); query('terminal')
    act(() => command('newTerminal')!.click())
    expect(useUIStore.getState().showCommandPalette).toBe(false)
    expect(runAction).not.toHaveBeenCalled()
    expect(useControlStore.getState().nudge?.count).toBe(1)
  })

  it('Settings runs; no flash', () => {
    draw(); query('settings')
    act(() => command('settings')!.click())
    expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'global' })
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('Show or Hide Sidebar runs; no flash', () => {
    draw(); query('sidebar')
    act(() => command('toggleSidebar')!.click())
    expect(runAction.mock.calls.map(call => call[0])).toStrictEqual(['toggleSidebar'])
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('in control, a changing command runs and nothing flashes', () => {
    useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false })
    draw(); query('terminal')
    act(() => command('newTerminal')!.click())
    expect(runAction.mock.calls.map(call => call[0])).toStrictEqual(['newTerminal'])
    expect(useControlStore.getState().nudge).toBeNull()
  })

  // Matt's ruling, 2026-12-11: these only move this screen's own view, so they run.
  it.each([['focusNext', 'next'], ['focusPrevious', 'previous'], ['showRelated', 'activity']])('%s runs; no flash', (id, words) => {
    draw(); query(words)
    act(() => command(id)!.click())
    expect(runAction.mock.calls.map(call => call[0])).toStrictEqual([id])
    expect(useControlStore.getState().nudge).toBeNull()
  })

  // ...and these act on the server, so they stay refused.
  it.each([['manageLayouts', 'layouts'], ['reloadWorkspace', 'reload']])('%s closes the palette, runs nothing and flashes once', (id, words) => {
    draw(); query(words)
    act(() => command(id)!.click())
    expect(useUIStore.getState().showCommandPalette).toBe(false)
    expect(runAction).not.toHaveBeenCalled()
    expect(useControlStore.getState().nudge?.count).toBe(1)
  })

  // Matt's ruling, 2026-12-11 (GAP-021): going to a panel moves this screen's ring
  // only, as the focus keys do, so the row runs; no panel takes keyboard focus
  // (workspaceControl.test.tsx, T-I-23.3.13).
  it('a panel row goes to that panel; no flash', () => {
    draw(); query('notes')
    const row = [...host.querySelectorAll<HTMLElement>('div')]
      .filter(node => node.textContent?.includes('notes.md'))
      .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0]
    expect(row).toBeTruthy()
    act(() => row!.click())
    expect(revealPanel.mock.calls.map(call => call.slice(0, 2))).toStrictEqual([['ws', 'panel-notes']])
    expect(useControlStore.getState().nudge).toBeNull()
  })
})
