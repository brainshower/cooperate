// Canvas toolbar — current keys and concise tool names
// Test Plan: hotkey-review §4.2.4
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { CanvasStoreProvider } from '../../stores/CanvasStoreContext'
import { useUIStore } from '../../stores/uiStore'
import { useAppStore } from '../../stores/appStore'
import { ToolbarItems } from './ToolbarItems'
import MinimapButton from '../MinimapButton'

const initial = useUIStore.getState()
const initialApp = useAppStore.getState()
const url = location.href
beforeEach(() => {
  vi.useFakeTimers()
  history.replaceState(null, '', '?platform=darwin')
  vi.stubGlobal('electronAPI', { extensionList: async () => [], extensionInstalled: async () => [], onExtensionsChanged: () => () => {} })
  useUIStore.setState({ activeTool: 'select', minimapOpen: false })
  useAppStore.setState({ selectedWorkspaceId: 'test', workspaces: [{ id: 'test', name: 'Launch', color: '', panels: {}, rootPath: '/tmp/toolbar' }] })
})
afterEach(() => {
  releaseCanvasStoreForPanel('board')
  useUIStore.setState(initial, true)
  useAppStore.setState(initialApp, true)
  history.replaceState(null, '', url)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function toolbar(layout: 'rail' | 'horizontal') {
  render(<CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('board')}>
    <ToolbarItems layout={layout} workspaceId="test" canvasPanelId="board" rootPath="/tmp/toolbar" />
    <MinimapButton />
  </CanvasStoreProvider>)
}
function hover(name: string) {
  const button = screen.getByRole('button', { name })
  fireEvent.mouseOver(button)
  void act(() => { vi.advanceTimersByTime(250) })
  const text = screen.getByRole('tooltip').textContent
  fireEvent.mouseOut(button)
  return text
}
const buttons = {
  'New Terminal': '⌘T', 'New Browser': '⇧⌘B', 'New Document': '⇧⌘E', 'New Agent Chat': '⇧⌘A',
  'Zoom In': '⌘+', 'Zoom Out': '⌘−', 'Zoom to 100%': '⌘0', 'Show Agent Activity': '⌃⌘R',
  'Show or Hide Minimap': '⇧⌘M', Hand: '⌃Space',
}
// Requirement: REQ-014 AC1. Floating and docked toolbars shall show the name and current key of every command.
test.each(['horizontal', 'rail'] as const)('T-U-27B.4.04 shows action keys on the %s toolbar', layout => {
  toolbar(layout)
  expect(Object.keys(buttons).map(hover)).toStrictEqual(Object.entries(buttons).map(([name, key]) => name + key))
  fireEvent.click(screen.getByRole('button', { name: 'Hand' }))
  expect(hover('Select')).toBe('Select⌃Space')
})

// Requirement: REQ-014 AC7. Toolbar tips shall omit drag, recommendation and modifier instructions.
test('T-U-27B.4.08 limits each tooltip to its command and shortcut', () => {
  toolbar('horizontal')
  expect([hover('New Terminal'), hover('Hand'), hover('Show or Hide Minimap')]).toStrictEqual(['New Terminal⌘T', 'Hand⌃Space', 'Show or Hide Minimap⇧⌘M'])
})
