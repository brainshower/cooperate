// Document title controls — shortcut hints on hover and in the folded menu.
// Test Plan: hotkey-review §4.2
import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { storedShortcut } from '../../shared/types'
import { TitleStripControls } from '../docking/TitleStripControls'
import { useSettingsStore } from '../stores/settingsStore'
import { EditorPanelHeader } from './EditorPanelHeader'
import { PanelChromeProvider } from './panelChrome'

const initial = useSettingsStore.getState()
const url = location.href
beforeEach(() => {
  history.replaceState(null, '', '?platform=darwin')
  useSettingsStore.setState({ customShortcuts: {} })
})
afterEach(() => {
  useSettingsStore.setState(initial, true)
  history.replaceState(null, '', url)
})

function controls() {
  return {
    outlineOpen: false, isMarkdown: true, markdownPreview: false, reload: null,
    toggleOutline: vi.fn<() => void>(), toggleMarkdownPreview: vi.fn<() => void>(), search: vi.fn<() => void>(),
  }
}

// Requirement: REQ-014: When hovered, document title controls shall show the command name and its current key, omitting a cleared key.
test.each([
  ['Outline', 'Show or Hide Outline', '⇧⌘O', 'toggleOutline'],
  ['Preview', 'Preview Markdown', '⇧⌘V', 'markdownPreview'],
] as const)('T-U-27B.4.10 hovering %s shows %s with its current shortcut', async (name, label, key, action) => {
  const user = userEvent.setup()
  render(<EditorPanelHeader {...controls()} />)

  await user.hover(screen.getByRole('button', { name }))

  const tip = await screen.findByRole('tooltip')
  expect(tip.textContent).toBe(label + key)
  act(() => useSettingsStore.setState({ customShortcuts: { [action]: storedShortcut('j', { control: true }) } }))
  // The tip appears on a timer, so it may start following the shortcuts just after it is found.
  await waitFor(() => { expect(tip.textContent).toBe(label + '⌃J') })
  act(() => useSettingsStore.setState({ customShortcuts: { [action]: storedShortcut('') } }))
  await waitFor(() => { expect(tip.textContent).toBe(label) })
})

function NarrowDocument(props: ReturnType<typeof controls>) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return <div className="dock-tab-bar">
    <TitleStripControls onTarget={setTarget} />
    <PanelChromeProvider enabled api={{ titleControls: target, setCornerClaimed: () => {} }}>
      <EditorPanelHeader {...props} />
    </PanelChromeProvider>
  </div>
}

// Requirement: REQ-013: When document controls fold, their menu shall show the commands with their current keys and invoke the chosen control.
test('T-U-27B.3.08 the folded document menu shows current shortcuts and runs the selected Preview Markdown command', async () => {
  const user = userEvent.setup()
  const props = controls()
  const showContextMenu = vi.fn<Window['electronAPI']['showContextMenu']>(async items =>
    items.find(item => item.label === 'Markdown view')?.submenu?.find(item => item.label === 'Preview Markdown')?.id ?? null)
  vi.stubGlobal('electronAPI', { ...window.electronAPI, showContextMenu })
  render(<NarrowDocument {...props} />)
  const more = await screen.findByRole('button', { name: 'More controls' })
  act(() => useSettingsStore.setState({ customShortcuts: { toggleOutline: storedShortcut('j', { control: true }) } }))

  await user.click(more)

  expect(showContextMenu).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ label: 'Show or Hide Outline', accelerator: 'Ctrl+J' }),
    expect.objectContaining({ label: 'Markdown view', submenu: [
      expect.objectContaining({ label: 'Edit', checked: true }),
      expect.objectContaining({ label: 'Preview Markdown', accelerator: 'CmdOrCtrl+Shift+V', checked: false }),
    ] }),
    expect.objectContaining({ label: 'Search' }),
  ])
  expect(props.toggleMarkdownPreview).toHaveBeenCalledExactlyOnceWith()
  expect(props.toggleOutline).not.toHaveBeenCalled()
})

// Requirement: REQ-013 AC5. While previewing, the toggle shortcut shall select Edit in the folded menu.
test('T-U-27B.3.10 the folded shortcut switches back to Edit while previewing', async () => {
  const user = userEvent.setup()
  const props = controls()
  const showContextMenu = vi.fn<Window['electronAPI']['showContextMenu']>(async items =>
    items.find(item => item.label === 'Markdown view')?.submenu?.find(item => item.accelerator)?.id ?? null)
  vi.stubGlobal('electronAPI', { ...window.electronAPI, showContextMenu })
  render(<NarrowDocument {...props} markdownPreview />)
  await user.click(await screen.findByRole('button', { name: 'More controls' }))
  const choices = showContextMenu.mock.calls[0][0].find(item => item.label === 'Markdown view')!.submenu!
  expect(choices.filter(item => item.accelerator)).toStrictEqual([
    expect.objectContaining({ label: 'Edit', accelerator: 'CmdOrCtrl+Shift+V', checked: false }),
  ])
  expect(props.toggleMarkdownPreview).toHaveBeenCalledExactlyOnceWith()
})
