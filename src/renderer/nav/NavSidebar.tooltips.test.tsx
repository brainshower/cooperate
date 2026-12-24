// @vitest-environment jsdom
// Navigation buttons — teach their shortcuts through the shared tooltip.
// Test Plan: hotkey-review §4.2.4
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_NAV_SIDEBAR, NAV_SECTIONS } from '../../shared/navSidebar'
import { storedShortcut } from '../../shared/types'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { useNavStore } from './navStore'
import { NavSidebar } from './NavSidebar'

const initialSettings = useSettingsStore.getState()
const initialApp = useAppStore.getState()
const initialChats = useChatsStore.getState()
const initialNav = useNavStore.getState()
const url = location.href

afterEach(() => {
  useSettingsStore.setState(initialSettings, true)
  useAppStore.setState(initialApp, true)
  useChatsStore.setState(initialChats, true)
  useNavStore.setState(initialNav, true)
  history.replaceState(null, '', url)
})

function setupNavigation() {
  history.replaceState(null, '', '?platform=darwin')
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI,
    onFsWatchEvent: vi.fn<Window['electronAPI']['onFsWatchEvent']>(() => () => {}),
    fsWatchStart: vi.fn<Window['electronAPI']['fsWatchStart']>().mockResolvedValue(undefined),
    fsWatchStop: vi.fn<Window['electronAPI']['fsWatchStop']>().mockResolvedValue(undefined),
    gitIsRepo: vi.fn<Window['electronAPI']['gitIsRepo']>().mockResolvedValue(false),
  })
  useNavStore.setState({ loaded: true, nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [...NAV_SECTIONS] } })
  useAppStore.setState({
    workspaces: [{ id: 'ws', name: 'Example', color: '', rootPath: '/example', panels: {}, worktrees: [] }],
    selectedWorkspaceId: 'ws',
  })
  useChatsStore.setState({
    loadedRoots: { '/example': true },
    chatsByRoot: { '/example': [{
      id: 'chat', title: 'Conversation', createdAt: 1, updatedAt: 1, lastMessageAt: 1,
      voice: { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false },
    }] },
  })
  const user = userEvent.setup()
  render(<NavSidebar />)
  return user
}

// Requirement: REQ-014 AC1, AC4. When hovered, each navigation action shall show its name and current key in an app tooltip without an HTML title.
test.each([
  ['Hide sidebar', 'Show or Hide Sidebar', '⌘B'],
  ['New Agent Chat', 'New Agent Chat', '⇧⌘A'],
  ['Open workspace…', 'Open Workspace', '⌘O'],
  ['New voice conversation', 'New Voice Conversation', '⌃⌘V'],
  ['Continue by voice', 'Continue Voice Conversation', '⌃⇧⌘V'],
])('T-U-27B.4.06 hovering %s shows %s and %s', async (name, label, key) => {
  const user = setupNavigation()
  const button = screen.getByRole('button', { name })

  await user.hover(button)

  expect(button).not.toHaveAttribute('title')
  const tip = await screen.findByRole('tooltip')
  expect(tip.textContent).toBe(label + key)
  expect(within(tip).getByText(key)).toBeVisible()
})

// Covers: T-U-27B.4.05
// Requirement: REQ-014 AC2. When the user hovers over Pop out or Dock back, navigation shall show only the action name.
test.each([
  ['docked', 'Pop out'],
  ['navigator', 'Dock back'],
] as const)('the %s sidebar shows a name-only tip for %s', async (mode, name) => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  useNavStore.setState({ loaded: true, nav: DEFAULT_NAV_SIDEBAR })
  const user = userEvent.setup()
  render(<NavSidebar mode={mode} />)
  const button = screen.getByRole('button', { name })

  await user.hover(button)

  expect(button).not.toHaveAttribute('title')
  const tip = await screen.findByRole('tooltip')
  expect(tip.textContent).toBe(name)
})

// Requirement: REQ-013 AC6 and REQ-014 AC3. The Settings menu shall show the current Workspace Configuration key and omit it when cleared.
test('T-U-27B.3.11 the footer Settings menu tracks Workspace Configuration', async () => {
  const user = setupNavigation()
  await user.click(screen.getByRole('button', { name: 'Settings' }))
  const item = screen.getByRole('menuitem', { name: /Workspace Configuration/ })
  expect(item).toHaveTextContent(/^Workspace Configuration⌥⌘,$/)
  act(() => useSettingsStore.setState({ customShortcuts: { workspaceConfiguration: storedShortcut('j', { command: true }) } }))
  expect(item).toHaveTextContent(/^Workspace Configuration⌘J$/)
  act(() => useSettingsStore.setState({ customShortcuts: { workspaceConfiguration: storedShortcut('') } }))
  expect(item).toHaveAccessibleName('Workspace Configuration')
})
