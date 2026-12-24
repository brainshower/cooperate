// Shortcut settings — advisory, document bindings and displaced keys
// Test Plan: hotkey-review §4.1
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import { fireEvent, queryByAttribute, render, screen, within } from '@testing-library/react'
import { storedShortcut } from '../../shared/types'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { getResolvedShortcuts } from '../stores/shortcutStore'
import { ShortcutSettings, ShortcutResetButton } from './ShortcutSettings'

const initialSettings = useSettingsStore.getState()
const initialUI = useUIStore.getState()
beforeEach(() => {
  vi.stubGlobal('electronAPI', { settingsSet: async () => {}, settingsReset: async () => {} })
  useSettingsStore.setState({ customShortcuts: {} })
  useUIStore.setState({ shortcutMoves: {} })
})
afterEach(() => {
  useSettingsStore.setState(initialSettings, true)
  useUIStore.setState(initialUI, true)
  vi.unstubAllGlobals()
})

const shortcutRow = (action: string) => queryByAttribute('data-shortcut-action', document.body, action)!
const recorder = (action: string) => queryByAttribute('data-shortcut-recorder', shortcutRow(action), /./)!

describe('Tool shortcut advisory', () => {
  const url = location.href
  afterEach(() => { history.replaceState(null, '', url) })

  // Requirement: REQ-007 AC4. On Mac the input language and completion note shall follow any moved-key message.
  it('T-U-27A.7.01 explains both uses of Control Space after the moved line', () => {
    history.replaceState(null, '', '?platform=darwin')
    useSettingsStore.setState({ customShortcuts: { toggleTool: storedShortcut('') } })
    useUIStore.setState({ shortcutMoves: { toggleTool: 'No shortcut. ⌃Space moved to New Browser.' } })
    render(<ShortcutSettings />)
    expect(shortcutRow('toggleTool').textContent).toContain(
      'No shortcut. ⌃Space moved to New Browser.macOS may use ⌃Space to switch input languages. While you type in the code editor, ⌃Space opens autocomplete.',
    )
  })

  // Requirement: REQ-007 AC4. Linux shall omit the Mac note.
  it('T-U-27A.7.02 omits the input language advisory on Linux', () => {
    history.replaceState(null, '', '?platform=linux')
    render(<ShortcutSettings />)
    expect(shortcutRow('toggleTool').textContent).not.toContain('macOS')
  })
})

// Requirement: REQ-002 AC5. Preview and Outline shall allow recording, clearing and resetting keys.
test.each([
  ['markdownPreview', 'Preview Markdown', 'v'],
  ['toggleOutline', 'Show or Hide Outline', 'o'],
] as const)('T-U-27A.2.03 %s is rebindable', (action, label, key) => {
  render(<ShortcutSettings />)
  const row = within(shortcutRow(action))
  expect(row.getByText(label)).toBeVisible()
  fireEvent.click(recorder(action))
  fireEvent.keyDown(document, { key: 'j', ctrlKey: true, altKey: true })
  expect(getResolvedShortcuts()[action].key).toBe('j')
  fireEvent.click(row.getByRole('button', { name: 'Disable shortcut' }))
  expect(row.getByText('None')).toBeVisible()
  fireEvent.click(row.getByRole('button', { name: 'Reset to default' }))
  expect(getResolvedShortcuts()[action]).toStrictEqual(storedShortcut(key, { command: true, shift: true }))
})

// Requirement: REQ-004 AC3. A displaced action shall remain editable and recover the new default after reset.
test('T-U-27A.4.06 a displaced canvas shortcut accepts a new key and both reset paths', () => {
  const binding = storedShortcut('n', { command: true, shift: true })
  useSettingsStore.setState({ customShortcuts: { newTerminal: binding } })
  render(<><ShortcutSettings /><ShortcutResetButton /></>)
  const row = within(shortcutRow('newCanvas'))
  expect(row.getByText('None')).toBeVisible()
  fireEvent.click(recorder('newCanvas'))
  fireEvent.keyDown(document, { key: 'j', ctrlKey: true, altKey: true })
  expect(getResolvedShortcuts().newCanvas.key).toBe('j')
  fireEvent.click(within(shortcutRow('newTerminal')).getByRole('button', { name: 'Reset to default' }))
  fireEvent.click(row.getByRole('button', { name: 'Reset to default' }))
  expect(getResolvedShortcuts().newCanvas).toStrictEqual(binding)
  fireEvent.click(row.getByRole('button', { name: 'Disable shortcut' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reset all to defaults' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reset shortcuts' }))
  expect(getResolvedShortcuts().newCanvas).toStrictEqual(binding)
})
