// Window title bar — command keys and unbound controls
// Test Plan: hotkey-review §4.2.4
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createCanvasStore } from '../stores/canvasStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { useAppStore } from '../stores/appStore'
import { createDockStore } from '../stores/dockStore'
import { DockStoreProvider } from '../stores/DockStoreContext'
import DockTabStack from '../docking/DockTabStack'
import CanvasNode from './CanvasNode'

const app = useAppStore.getState()
const url = location.href
beforeEach(() => {
  history.replaceState(null, '', '?platform=darwin')
  vi.useFakeTimers()
  vi.stubGlobal('electronAPI', { onMenuTriggerAction: () => () => {}, uiBreakpoint: () => {} })
})
afterEach(() => {
  useAppStore.setState(app, true)
  history.replaceState(null, '', url)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function mountWindow(type: 'terminal' | 'map', docked: boolean) {
  const store = createCanvasStore()
  const dock = createDockStore()
  const panel = { id: 'p', title: 'Launch', type, isDirty: false, owner: null, creatorActorId: 'human:test' }
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'Launch', panels: { p: panel, q: { ...panel, id: 'q' } }, color: '', rootPath: '/tmp/title' }] })
  if (docked) {
    render(<DockStoreProvider store={dock}><DockTabStack onClosePanel={() => {}} stack={{ type: 'tabs', id: 'tabs', panelIds: ['p', 'q'], activeIndex: 0 }} zone="center" workspaceId="ws" getPanelTitle={() => panel.title} renderPanel={() => <div />} /></DockStoreProvider>)
    return
  }
  const nodeId = store.getState().addNode('p', type, { x: 0, y: 0 }, { width: 800, height: 500 })
  dock.getState().dockPanel('p', 'center')
  render(<CanvasStoreProvider store={store}><CanvasNode nodeId={nodeId} isFocused dockStoreApi={dock} renderPanel={() => <div />} /></CanvasStoreProvider>)
}
function hover(button: HTMLElement) {
  fireEvent.mouseOver(button)
  void act(() => { vi.advanceTimersByTime(250) })
  const text = screen.getByRole('tooltip').textContent
  fireEvent.mouseOut(button)
  return text
}

// Requirement: REQ-014 AC1. Title controls shall show command keys only for bound commands.
test.each([
  ['terminal', 'New Terminal', '⌘T'], ['terminal', 'Quick Chat on This Window', '⌃⌘K'],
  ['terminal', 'Close Window', '⌘W'], ['map', 'Fit Window to Contents', '⌘4'],
  ['terminal', 'Lock', ''], ['terminal', 'Maximize', ''], ['terminal', 'Split', ''],
] as const)('T-U-27B.4.05 shows %s title button %s with its current key', (type, name, key) => {
  mountWindow(type, name === 'Split')
  const button = screen.getByRole('button', { name: name === 'Lock' ? 'Lock position' : name })
  expect(hover(button)).toBe(name + key)
  expect(button).not.toHaveAttribute('title')
})

// Requirement: REQ-014 AC1. Active dock tabs shall expose an accessible close button with the current binding.
test('T-U-27B.4.09 active dock tab close shows the shortcut', () => {
  mountWindow('terminal', true)
  expect(hover(screen.getAllByRole('button', { name: 'Close Window' })[0])).toBe('Close Window⌘W')
})
