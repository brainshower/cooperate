// @vitest-environment jsdom
// Workspace navigation — context menu and chooser entry from the sidebar.
// Test Plans: navigation-consolidation §4.2, settings-reorg §4.4.1, remote-works-like-local §4.5.13
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { WorkspaceState } from '../../shared/types'
import { useChooserStore } from '../chooser/chooserStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { WindowWorkspaces } from './WindowWorkspaces'

const initialApp = useAppStore.getState()
const initialUi = useUIStore.getState()
const initialChooser = useChooserStore.getState()
const workspace = (id: string, name: string): WorkspaceState => ({
  id, name, color: '', rootPath: '', panels: {}, worktrees: [],
})
const product = workspace('product', 'Product')
const studio = workspace('studio', 'Design Studio')

function Header({ hidden = false }: { hidden?: boolean }) {
  const current = useAppStore(state => state.workspaces.find(item => item.id === state.selectedWorkspaceId))
  return <WindowWorkspaces workspace={current} navigator={false} hidden={hidden} />
}

beforeEach(() => {
  window.sessionStorage.removeItem('nav.workspaces.expanded')
  vi.stubGlobal('electronAPI', {
    workspaceUpdate: vi.fn<Window['electronAPI']['workspaceUpdate']>(),
  } satisfies Partial<Window['electronAPI']>)
})

afterEach(() => {
  useAppStore.setState(initialApp, true)
  useUIStore.setState(initialUi, true)
  useChooserStore.setState(initialChooser, true)
  window.sessionStorage.removeItem('nav.workspaces.expanded')
})

// Requirement: REQ-013: When the user chooses configuration from a name, the menu shall target that workspace.
test('T-I-001 configuration from another workspace row keeps the current workspace selected', async () => {
  useAppStore.setState({ workspaces: [product, studio], selectedWorkspaceId: product.id })
  const user = userEvent.setup()
  render(<Header />)

  await user.pointer({ target: screen.getByRole('button', { name: studio.name }), keys: '[MouseRight]' })
  await user.click(screen.getByRole('menuitem', { name: /^Workspace Configuration/ }))

  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'workspace', workspaceId: studio.id })
  expect(useAppStore.getState().selectedWorkspaceId).toBe(product.id)
})

// Requirement: REQ-013: When the user cancels inline rename, the sidebar shall keep the name and restore focus.
test('T-I-002 canceling rename from a collapsed name restores focus', async () => {
  useAppStore.setState({ workspaces: [product], selectedWorkspaceId: product.id })
  const user = userEvent.setup()
  render(<Header />)
  const name = screen.getByRole('button', { name: /Product · Workspaces in this window/ })

  await user.pointer({ target: name, keys: '[MouseRight]' })
  await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
  const editor = screen.getByRole('textbox', { name: 'Workspace name' })
  await user.clear(editor)
  await user.type(editor, 'Abandoned name{Escape}')

  await waitFor(() => expect(screen.getByRole('button', { name: /Product · Workspaces in this window/ })).toHaveFocus())
  expect(useAppStore.getState().workspaces[0].name).toBe(product.name)
})

// Covers: T-I-003
// Requirement: REQ-033, REQ-013: When the user activates the plus button, the sidebar shall open the workspace chooser list.
test('T-I-23.4.28 the plus opens the workspace chooser from the header', async () => {
  useAppStore.setState({ workspaces: [product], selectedWorkspaceId: product.id })
  const user = userEvent.setup()
  render(<Header />)

  await user.click(screen.getByRole('button', { name: 'Open workspace…' }))

  expect(useChooserStore.getState()).toMatchObject({ mode: 'mid-session', step: 'list' })
  expect(useAppStore.getState().workspaces).toStrictEqual([product])
  expect(screen.queryByRole('button', { name: 'Switch workspace' })).not.toBeInTheDocument()
})

// Requirement: REQ-013: When the sidebar is hidden, the workspace menu shall dismiss.
test('T-I-004 hiding the sidebar dismisses the open workspace menu', async () => {
  useAppStore.setState({ workspaces: [product], selectedWorkspaceId: product.id })
  const user = userEvent.setup()
  const { rerender } = render(<Header />)
  await user.pointer({ target: screen.getByRole('button', { name: /Product · Workspaces in this window/ }), keys: '[MouseRight]' })
  expect(screen.getByRole('menu', { name: product.name })).toBeVisible()

  rerender(<Header hidden />)

  expect(screen.queryByRole('menu', { name: product.name })).not.toBeInTheDocument()
})

// Requirement: REQ-030: When no workspace is open, the workspace header shall offer no configuration action.
test('T-U-028 an empty workspace header has no workspace context menu', async () => {
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' })
  const user = userEvent.setup()
  render(<Header />)

  await user.pointer({ target: screen.getByRole('button', { name: /Workspaces in this window/ }), keys: '[MouseRight]' })

  expect(screen.queryByRole('menuitem', { name: /^Workspace Configuration/ })).not.toBeInTheDocument()
})
