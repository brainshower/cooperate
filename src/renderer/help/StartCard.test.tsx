// Start card — tabs-only workspace, current bindings and keyboard access
// Test Plan: hotkey-review §4.6
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { storedShortcut } from '../../shared/types'
import DockZone from '../docking/DockZone'
import { createDockStore } from '../stores/dockStore'
import { DockStoreProvider } from '../stores/DockStoreContext'
import { useAppStore } from '../stores/appStore'
import { createDefaultWorkspace } from '../stores/appStore/helpers'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'

const initial = useAppStore.getState()
const settings = useSettingsStore.getState()
const ui = useUIStore.getState()
const url = location.href

beforeEach(() => {
  useAppStore.setState({ workspaces: [createDefaultWorkspace('Tabs', '/scratch', 'ws')], selectedWorkspaceId: 'ws' })
})

afterEach(() => {
  useAppStore.setState(initial, true)
  useSettingsStore.setState(settings, true)
  useUIStore.setState(ui, true)
  history.replaceState(null, '', url)
})

function Tabs() {
  return <DockStoreProvider store={createDockStore()}>
    <DockZone workspaceId="ws" position="center" renderPanel={() => null} getPanelTitle={() => ''} />
  </DockStoreProvider>
}

// Requirement: REQ-029: When the tabs-only workspace is empty, the centre zone shall offer the start card.
test('T-U-27D.8.01 offers Start here in the empty tab area', () => {
  render(<Tabs />)
  expect(within(screen.getByTestId('dock-zone-center')).getByRole('heading', { name: 'Start here' })).toBeVisible()
})

// Requirement: REQ-029: The start card shall offer four commands followed by keyboard help with their keys.
// Requirement: REQ-004: The card shall display the current platform bindings including user changes.
test.each([
  ['darwin', '⇧⌘', '⌘'],
  ['linux', 'Ctrl+Shift+', 'Ctrl+'],
])('T-U-27D.8.02 displays the actions in order and follows %s bindings', (platform, shift, mod) => {
  history.replaceState(null, '', '?platform=' + platform)
  render(<Tabs />)
  const card = screen.getByRole('region', { name: 'Start here' })
  expect(within(card).getByRole('img', { name: 'Help' })).toBeVisible()
  expect(within(card).getAllByRole('button').map(button => button.textContent)).toStrictEqual([
    'New agent chat' + shift + 'A', 'New browser' + shift + 'B', 'New document' + shift + 'E',
    'Find command, setting, or file' + mod + 'K', 'All keyboard shortcuts',
  ])
  expect(card).toHaveTextContent('All keyboard shortcuts' + shift + 'H')

  act(() => useSettingsStore.setState({ customShortcuts: { newEditor: storedShortcut('j', { command: true }) } }))
  expect(screen.getByRole('button', { name: /New document/ })).toHaveTextContent('New document' + mod + 'J')
})

// Requirement: REQ-029: The start card shall omit Search inside files.
test('T-U-27D.8.03 omits Search inside files', () => {
  render(<Tabs />)
  expect(screen.getByRole('region', { name: 'Start here' })).not.toHaveTextContent(/search inside files/i)
})

// Requirement: REQ-029: Showing the card shall preserve focus and allow Tab and Enter to reach and run its controls.
test('T-U-27D.8.06 keeps focus until Tab reaches the actions and Enter opens shortcuts', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<input />)
  await user.tab()
  rerender(<><input /><Tabs /></>)
  expect(screen.getByRole('textbox')).toHaveFocus()
  await user.tab()
  expect(screen.getByRole('button', { name: /New agent chat/ })).toHaveFocus()
  await user.tab()
  expect(screen.getByRole('button', { name: /New browser/ })).toHaveFocus()
  await user.tab()
  expect(screen.getByRole('button', { name: /New document/ })).toHaveFocus()
  await user.tab()
  expect(screen.getByRole('button', { name: /Find command/ })).toHaveFocus()
  await user.tab()
  expect(screen.getByRole('button', { name: 'All keyboard shortcuts' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(useUIStore.getState().showShortcutHelp).toBe(true)
})
