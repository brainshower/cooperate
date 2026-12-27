// Navigation Consolidation phase 3: the palette shows or hides sidebar
// sections, resets the sidebar layout and opens the workspace chooser.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false } }))


import { CommandPalette } from './CommandPalette'
import { useChooserStore } from '../chooser/chooserStore'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { flushNavSave, useNavStore } from '../nav/navStore'
import { DEFAULT_NAV_SIDEBAR, sectionsForRoot } from '../../shared/navSidebar'

let host: HTMLDivElement
let root: Root
const row = (title: string) => [...host.querySelectorAll<HTMLElement>('[data-palette-command]')].find(el => el.textContent?.includes(title))
function draw(windowType: 'main' | 'dock' = 'main') {
  act(() => root.render(<WindowTypeContext.Provider value={windowType}><CommandPalette /></WindowTypeContext.Provider>))
}

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/p', panels: {} } as never], selectedWorkspaceId: 'ws' })
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: ['windows'], byRoot: {} }, loaded: true, searchFocusRequest: 0 })
  useUIStore.setState({ leftSidebarHidden: true })
  useUIStore.getState().setShowCommandPalette(true)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); flushNavSave(); host.remove(); useUIStore.getState().setShowCommandPalette(false) })

it('offers Hide for a shown section and Show for a hidden one, each doing just that', () => {
  draw()
  expect(row('Show or Hide Files')).toBeTruthy()
  expect(row('Show Windows in Sidebar')).toBeTruthy()
  act(() => row('Show Windows in Sidebar')!.click())
  expect(useNavStore.getState().nav.hidden).not.toContain('windows')
  expect(useUIStore.getState().leftSidebarHidden).toBe(false)
  useUIStore.getState().setShowCommandPalette(true)
  draw()
  act(() => useNavStore.getState().setSectionOpen('/tmp/p', 'files', true))
  act(() => row('Show or Hide Files')!.click())
  expect(sectionsForRoot(useNavStore.getState().nav, '/tmp/p', true).files.open).toBe(false)
})

it('Reset Sidebar Layout restores the defaults; Switch Workspace… opens the chooser', () => {
  draw()
  act(() => row('Reset Sidebar Layout')!.click())
  expect(useNavStore.getState().nav.hidden).toStrictEqual(['artifacts'])
  useUIStore.getState().setShowCommandPalette(true)
  draw()
  act(() => row('Switch Workspace…')!.click())
  expect(useChooserStore.getState()).toMatchObject({ mode: 'mid-session', step: 'list' })
  useChooserStore.getState().hide()
})

it('New Agent is now New Agent Chat', () => {
  draw()
  expect(row('New Agent Chat')).toBeTruthy()
  expect(row('New Agent Chat')!.querySelector('.truncate')!.textContent).toBe('New Agent Chat')
  expect([...host.querySelectorAll('[data-palette-command] .truncate')].map(el => el.textContent)).not.toContain('New Agent')
})

it('a detached window has no sidebar entries', () => {
  draw('dock')
  expect(row('Reset Sidebar Layout')).toBeUndefined()
  expect(row('in Sidebar')).toBeUndefined()
})
