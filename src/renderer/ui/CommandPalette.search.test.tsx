// The command palette shows each command's keys, finds workspace search by
// its name and common words, and offers to search the workspace for any text.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false },
}))
const runAction = vi.fn((..._args: unknown[]) => Promise.resolve())
vi.mock('../lib/runAction', () => ({ runAction: (...args: unknown[]) => runAction(...args) }))
const searchWorkspaceFor = vi.fn()
vi.mock('../workspaceSearch/entryPoint', () => ({ searchWorkspaceFor: (query: string) => searchWorkspaceFor(query) }))

import { CommandPalette } from './CommandPalette'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'

let host: HTMLDivElement
let root: Root
const fsSearch = vi.fn(async () => [] as unknown[])

function mount(): void {
  act(() => {
    root.render(
      <WindowTypeContext.Provider value="main">
        <CommandPalette />
      </WindowTypeContext.Provider>,
    )
  })
}
beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { fsSearch } })
  useAppStore.setState({
    workspaces: [
      { id: 'ws-A', name: 'Proj', color: '', rootPath: '/tmp/p', panels: { canvas: { id: 'canvas', type: 'canvas', title: 'Canvas' } } } as never,
      { id: 'ws-B', name: 'Quarterly', color: '', rootPath: '/tmp/q', panels: {} } as never,
    ],
    selectedWorkspaceId: 'ws-A',
  })
  useSettingsStore.setState({ customShortcuts: {} })
  useUIStore.getState().setShowCommandPalette(true)
  runAction.mockClear(); searchWorkspaceFor.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mount()
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  useUIStore.getState().setShowCommandPalette(false)
  useSettingsStore.setState({ customShortcuts: {} })
})

const input = (): HTMLInputElement => host.querySelector<HTMLInputElement>('input')!
function type(query: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), query)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function press(key: string): void {
  act(() => { input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
}
const row = (id: string): HTMLElement | null => host.querySelector<HTMLElement>(`[data-palette-command="${id}"]`)
const keys = (id: string): string | undefined => row(id)?.querySelector('[data-palette-keys]')?.textContent ?? undefined
const searchRow = (): HTMLElement | null => host.querySelector<HTMLElement>('[data-palette-search]')
/** Whether the search row is the selected (highlighted) row. */
const searchSelected = (): boolean => Boolean(searchRow()?.querySelector('div')?.className.includes('ring-1'))

it('commands show their keys; one without a binding shows none', () => {
  expect(keys('toggleSearch')).toMatch(/F$/)
  expect(keys('newTerminal')).toBeTruthy()
  expect(keys('settings')).toMatch(/,$/)
  // A command with no keys of its own (Open Map) shows none.
  expect(row('openMap')?.querySelector('[data-palette-keys]')).toBeNull()
})

it('a custom binding is what the palette shows', () => {
  act(() => { useSettingsStore.setState({ customShortcuts: { toggleSearch: { key: 'g', command: true, shift: false, option: true, control: false } } }) })
  expect(keys('toggleSearch')).toMatch(/G$/i)
  expect(keys('toggleSearch')).not.toMatch(/F$/)
})

it('workspace search is called Search Inside Files and found by find, grep, contents and the old name', () => {
  expect(row('toggleSearch')?.querySelector('.truncate')?.textContent).toBe('Search Inside Files')
  for (const word of ['search', 'find', 'Find in files', 'grep', 'contents', 'toggle search']) {
    type(word)
    expect(row('toggleSearch'), word).not.toBeNull()
  }
})

it('typed text can be searched for: a row pinned last, with the search keys; it runs the search', () => {
  expect(searchRow()).toBeNull()
  type('  vendor renewal  ')
  expect(searchRow()?.textContent).toContain('Search inside files for “vendor renewal”')
  expect(searchRow()?.querySelector('[data-palette-keys]')?.textContent).toMatch(/F$/)
  act(() => { searchRow()!.querySelector('div')!.click() })
  expect(searchWorkspaceFor).toHaveBeenCalledWith('vendor renewal')
  expect(useUIStore.getState().showCommandPalette).toBe(false)
})

it('a match comes first and Return opens it; the search row is last and reached with ↑', () => {
  type('Quarterly')
  expect(searchSelected()).toBe(false)
  press('ArrowUp')
  expect(searchSelected()).toBe(true)
  press('Enter')
  expect(searchWorkspaceFor).toHaveBeenCalledWith('Quarterly')
})

it('with nothing else matching, the search row is selected and Return searches', () => {
  type('zqxjv')
  expect(host.textContent).not.toContain('No results')
  expect(searchSelected()).toBe(true)
  press('Enter')
  expect(searchWorkspaceFor).toHaveBeenCalledWith('zqxjv')
})

it('a command still runs from Return when it matches', () => {
  type('zoom in')
  press('Enter')
  expect(runAction).toHaveBeenCalledWith('zoomIn', undefined, { source: 'palette' })
  expect(searchWorkspaceFor).not.toHaveBeenCalled()
})

it('without an open workspace there is nothing to search', () => {
  act(() => { useAppStore.setState({ selectedWorkspaceId: '' }) })
  type('vendor')
  expect(searchRow()).toBeNull()
})
