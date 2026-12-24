// ToolCreationDialog — naming a new map or board, creating it, and opening it where it was asked for
// NO-TRACE: the dialog that names a new map or board, its placement and its error dialog have no plan case.
//
// Rendered with Testing Library over the real UI store. The map and board operations go out
// through the preload bridge (`window.electronAPI`, faked); opening the new panel is the app
// store's createMap / createKanban, stubbed on the real store because opening a panel needs a
// workspace with a canvas the test doesn't build.

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { ToolCreationDialog } from './ToolCreationDialog'

type Api = Window['electronAPI']
type App = ReturnType<typeof useAppStore.getState>
const initialApp = useAppStore.getState()
const initialUI = useUIStore.getState()
let api: { mapOp: ReturnType<typeof vi.fn<Api['mapOp']>>; boardOp: ReturnType<typeof vi.fn<Api['boardOp']>> }
let createMap: ReturnType<typeof vi.fn<App['createMap']>>
let createKanban: ReturnType<typeof vi.fn<App['createKanban']>>

beforeEach(() => {
  api = {
    mapOp: vi.fn<Api['mapOp']>(async () => ({ map: { id: 'map-1' } }) as never),
    boardOp: vi.fn<Api['boardOp']>(async () => ({ board: { id: 'board-1' } }) as never),
  }
  vi.stubGlobal('electronAPI', api)
  createMap = vi.fn<App['createMap']>(() => 'panel-1')
  createKanban = vi.fn<App['createKanban']>(() => 'panel-2')
  useAppStore.setState({ createMap, createKanban })
})

afterEach(() => {
  useAppStore.setState(initialApp, true)
  useUIStore.setState(initialUI, true)
})

test('shows nothing until a map or board is asked for', () => {
  render(<ToolCreationDialog />)

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('creates a named map and opens it in the canvas it was asked from', async () => {
  const user = userEvent.setup()
  useUIStore.getState().setToolCreation({ tool: 'map', workspaceId: 'ws', placement: { target: 'canvas', canvasPanelId: 'second' } })
  render(<ToolCreationDialog />)

  const name = screen.getByRole('textbox', { name: 'New map name' })
  expect(name).toHaveFocus()
  expect(screen.getByRole('button', { name: 'Create map' })).toBeDisabled()
  await user.type(name, '   ')
  expect(screen.getByRole('button', { name: 'Create map' })).toBeDisabled()
  await user.type(name, 'Research')
  const description = screen.getByRole('textbox', { name: 'New map description' })
  await user.type(description, 'Collect sources{Enter}Compare findings')
  expect(description).toHaveValue('Collect sources\nCompare findings')
  await user.click(screen.getByRole('button', { name: 'Create map' }))

  expect(api.mapOp).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', operation: 'create', args: { name: 'Research', description: 'Collect sources\nCompare findings' } })
  expect(createMap).toHaveBeenCalledExactlyOnceWith('ws', 'map-1', undefined, { target: 'canvas', canvasPanelId: 'second' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('creates a board with starting columns in the dock stack it was asked from', async () => {
  const user = userEvent.setup()
  useUIStore.getState().setToolCreation({ tool: 'board', workspaceId: 'ws', placement: { target: 'dock', zone: 'left', stackId: 'stack-1' } })
  render(<ToolCreationDialog />)

  await user.type(screen.getByRole('textbox', { name: 'New board name' }), 'Tasks')
  expect(screen.getByText('To-do → In-flight → Done')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Create board' }))

  expect(api.boardOp).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', operation: 'create', args: { name: 'Tasks' } })
  expect(createKanban).toHaveBeenCalledExactlyOnceWith('ws', 'board-1', undefined, { target: 'dock', zone: 'left', stackId: 'stack-1' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('Cancel closes without creating a map or opening a panel', async () => {
  const user = userEvent.setup()
  useUIStore.getState().setToolCreation({ tool: 'map', workspaceId: 'ws' })
  render(<ToolCreationDialog />)

  await user.type(screen.getByRole('textbox', { name: 'New map name' }), 'Research')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(api.mapOp).not.toHaveBeenCalled()
  expect(createMap).not.toHaveBeenCalled()
})

test('Escape closes without creating a board', async () => {
  const user = userEvent.setup()
  useUIStore.getState().setToolCreation({ tool: 'board', workspaceId: 'ws' })
  render(<ToolCreationDialog />)

  await user.keyboard('{Escape}')

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(api.boardOp).not.toHaveBeenCalled()
})

test('a map the server did not create keeps the dialog open with the reason and opens nothing', async () => {
  const user = userEvent.setup()
  api.mapOp.mockResolvedValue({} as never)
  useUIStore.getState().setToolCreation({ tool: 'map', workspaceId: 'ws' })
  render(<ToolCreationDialog />)

  await user.type(screen.getByRole('textbox', { name: 'New map name' }), 'Research')
  await user.click(screen.getByRole('button', { name: 'Create map' }))

  await expect(screen.findByRole('alert')).resolves.toHaveTextContent('Map was not created')
  expect(screen.getByRole('dialog', { name: 'New map' })).toBeInTheDocument()
  expect(createMap).not.toHaveBeenCalled()
})

test('prevents another map submission while creation is pending', async () => {
  const user = userEvent.setup()
  const { promise, resolve } = Promise.withResolvers<Awaited<ReturnType<Api['mapOp']>>>()
  api.mapOp.mockReturnValueOnce(promise)
  useUIStore.getState().setToolCreation({ tool: 'map', workspaceId: 'ws' })
  render(<ToolCreationDialog />)

  const name = screen.getByRole('textbox', { name: 'New map name' })
  await user.type(name, 'Research{Enter}')
  expect(screen.getByRole('button', { name: 'Creating…' })).toBeDisabled()
  await user.keyboard('{Enter}')

  expect(api.mapOp).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', operation: 'create', args: { name: 'Research' } })
  await act(async () => { resolve({ map: { id: 'map-1' } } as never) })
})

test('a tool that cannot open says why first, and closing that clears it', async () => {
  const user = userEvent.setup()
  useUIStore.getState().setToolCreation({ tool: 'map', workspaceId: 'ws' })
  useUIStore.getState().setToolCreationError('Maps need a local workspace folder')
  render(<ToolCreationDialog />)

  expect(screen.getByRole('alert')).toHaveTextContent('Maps need a local workspace folder')
  expect(screen.getByText('Cannot open tool')).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'New map name' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Close' }))

  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'New map name' })).toBeVisible()
})
