// Workspace configuration — shortcut routing
// Test Plan: hotkey-review §4.1.3
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fireEvent, renderHook } from '@testing-library/react'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useShortcuts } from './useShortcuts'

const app = useAppStore.getState()
const ui = useUIStore.getState()
const url = location.href

beforeEach(() => {
  history.replaceState(null, '', '?platform=darwin')
  vi.stubGlobal('electronAPI', {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
  })
  useAppStore.setState({
    workspaces: ['a', 'b'].map(id => ({ id, name: id, rootPath: '', color: '', panels: {} })),
  })
})

afterEach(() => {
  useAppStore.setState(app, true)
  useUIStore.setState(ui, true)
  history.replaceState(null, '', url)
})

function press(key = ',') {
  return fireEvent.keyDown(document.body, { key, code: 'Comma', metaKey: true, altKey: true })
}

// Requirement: REQ-003 AC1. When Option Command comma is pressed, Settings shall open for the selected workspace.
test.each([',', '≤'])('T-I-27A.3.01 opens configuration for the selected workspace with Option Command comma (%s)', key => {
  useAppStore.setState({ selectedWorkspaceId: 'b' })
  renderHook(() => useShortcuts())
  press(key)
  expect(useUIStore.getState().showSettings).toBe(true)
  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'workspace', workspaceId: 'b' })
})

// Requirement: REQ-003 AC2. When no workspace is selected, the shortcut shall leave Settings closed.
test('T-I-27A.3.02 ignores the key at the chooser', () => {
  useAppStore.setState({ selectedWorkspaceId: '' })
  renderHook(() => useShortcuts())
  expect(press()).toBe(true)
  expect(useUIStore.getState().showSettings).toBe(false)
  expect(useUIStore.getState().settingsTarget).toBeNull()
})
