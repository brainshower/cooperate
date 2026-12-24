// The command palette's ways into the two settings screens: the two settings
// commands, and a workspace result's "Configuration…" secondary action.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false },
}))
vi.mock('../lib/runAction', () => ({ runAction: vi.fn(async () => {}) }))

import { CommandPalette } from './CommandPalette'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'

let host: HTMLDivElement
let root: Root
const appInitial = useAppStore.getState()
const workspace = (id: string, name: string, rootPath: string) =>
  ({ id, name, color: '', rootPath, panels: {} }) as never
const command = (id: string) => host.querySelector<HTMLElement>(`[data-palette-command="${id}"]`)
const input = () => host.querySelector('input')!

function draw() {
  act(() => root.render(
    <WindowTypeContext.Provider value="main"><CommandPalette /></WindowTypeContext.Provider>,
  ))
}
function query(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function reopen() {
  act(() => root.unmount())
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  useUIStore.getState().setShowCommandPalette(true)
  root = createRoot(host)
  draw()
}

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  useAppStore.setState({
    workspaces: [workspace('ws', 'Proj', '/tmp/p'), workspace('other', 'Other Project', '/other')],
    selectedWorkspaceId: 'ws',
  })
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  useUIStore.getState().setShowCommandPalette(true)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  useUIStore.getState().setShowCommandPalette(false)
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  useAppStore.setState(appInitial, true)
})

it('phase17 T-I-101 palette opens both screens, configures a workspace result with ⌘ Enter ' +
  'without switching, and omits configuration with no workspace', () => {
  draw(); query('settings')
  expect(command('settings')?.textContent).toContain('Global Settings')
  expect(command('workspaceConfiguration')?.textContent).toContain('Workspace Configuration')
  const order = [...host.querySelectorAll<HTMLElement>('[data-palette-command]')]
    .map(row => row.dataset.paletteCommand)
  expect(order.indexOf('settings')).toBeLessThan(order.indexOf('workspaceConfiguration'))
  act(() => command('settings')!.click())
  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'global' })

  reopen(); query('settings')
  act(() => command('workspaceConfiguration')!.click())
  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'workspace', workspaceId: 'ws' })

  // A selected workspace result shows "Configuration…"; ⌘ Enter opens it in place.
  reopen(); query('Other Project')
  expect(host.textContent).toContain('Configuration…')
  act(() => input().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
  ))
  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'workspace', workspaceId: 'other' })
  expect(useAppStore.getState().selectedWorkspaceId).toBe('ws')

  // Unavailable commands stay out of the palette, even after recent use.
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: undefined })
  reopen(); query('settings')
  expect(command('workspaceConfiguration')).toBeFalsy()
  expect(useUIStore.getState().settingsTarget).toBeNull()
  expect(useUIStore.getState().showSettings).toBe(false)
})

it('phase17 T-I-102 Skills opens Workspace → Skills for a folder workspace, ' +
  'otherwise Global AI → global skills', () => {
  draw()
  const skills = () => command('skills')!
  expect(skills().textContent).toBe('Skills')
  act(() => skills().click())
  expect(useUIStore.getState().settingsTarget)
    .toStrictEqual({ screen: 'workspace', workspaceId: 'ws', section: 'skills' })

  // A workspace without a folder has no workspace skills to show.
  const global = { screen: 'global', section: 'ai', anchor: 'global-skills' }
  useAppStore.setState({ workspaces: [workspace('loose', 'Loose', '')], selectedWorkspaceId: 'loose' })
  reopen()
  act(() => skills().click())
  expect(useUIStore.getState().settingsTarget).toStrictEqual(global)

  useAppStore.setState({ workspaces: [], selectedWorkspaceId: null } as never)
  reopen()
  act(() => skills().click())
  expect(useUIStore.getState().settingsTarget).toStrictEqual(global)
})
