// Keyboard Shortcuts — Show Agent Activity in the Working with AI group.
// Test Plan: window-relations §4.1.1
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { useUIStore } from '../stores/uiStore'
import { QuickView } from './QuickView'

const url = location.href
const ui = useUIStore.getState()

afterEach(() => {
  history.replaceState(null, '', url)
  useUIStore.setState(ui, true)
  localStorage.clear()
})

// Requirement: REQ-001. Help shall show the current agent activity shortcut.
test('T-U-005 shows agent activity under Working with AI', () => {
  history.replaceState(null, '', '?platform=darwin')
  ui.setShowShortcutHelp(true)
  render(<QuickView />)
  fireEvent.click(screen.getByRole('button', { name: 'Working with AI' }))
  const row = screen.getByRole('button', { name: /Show agent activity/ })
  expect(within(row).getByTestId('keycap')).toHaveTextContent('⌃⌘R')
})
