// ManageBoardsDialog — a workspace's saved boards: open an active one, restore or delete an archived one
// NO-TRACE: the Manage Boards dialog (loading, the two groups, open, restore, delete and their
// failures) has no plan case.
//
// Rendered with Testing Library over the real UI and board stores. The board state and board
// operations go through the preload bridge (`window.electronAPI`, faked: a state request that
// answers when the test says so, and a broadcast the test sends); the delete confirmation is the
// browser's `window.confirm`, stubbed. Opening a board is the app store's createKanban, stubbed on
// the real store because opening a panel needs a workspace with a canvas the test doesn't build.

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BoardStatePayload } from '../../shared/boardBridge'
import { useBoardStore } from '../kanban/boardStore'
import { payload, snapshot } from '../kanban/fixtures.test-support'
import { useAppStore } from '../stores/appStore'
import { useUIStore, type UIStore } from '../stores/uiStore'
import { ManageBoardsDialog } from './ManageBoardsDialog'

type Api = Window['electronAPI']
type App = ReturnType<typeof useAppStore.getState>
const initialApp = useAppStore.getState()
const initialUI = useUIStore.getState()
const initialBoards = useBoardStore.getState()
let broadcast: (state: BoardStatePayload) => void
let answerState: (state: BoardStatePayload) => void
let failState: (error: Error) => void
let createKanban: ReturnType<typeof vi.fn<App['createKanban']>>
let api: {
  onBoardState: ReturnType<typeof vi.fn<Api['onBoardState']>>
  boardState: ReturnType<typeof vi.fn<Api['boardState']>>
  boardOp: ReturnType<typeof vi.fn<Api['boardOp']>>
}

/** One active board ("Research" in .cooperate/boards/research) and one archived ("Research" in /repo/old). */
function state(): BoardStatePayload {
  const active = snapshot([])
  return { ...payload([]), boards: [active, { ...snapshot([]), board: { ...active.board, id: 'board:archived', path: '/repo/old', archived_at: '2026-01-01' } }] }
}

beforeEach(() => {
  api = {
    onBoardState: vi.fn<Api['onBoardState']>((callback) => { broadcast = callback; return () => {} }),
    boardState: vi.fn<Api['boardState']>(() => new Promise((resolve, reject) => { answerState = resolve; failState = reject })),
    boardOp: vi.fn<Api['boardOp']>(async () => ({ ok: true }) as never),
  }
  vi.stubGlobal('electronAPI', api)
  createKanban = vi.fn<App['createKanban']>(() => 'panel-1')
  useAppStore.setState({ createKanban, selectedWorkspaceId: 'other' })
})

afterEach(() => {
  useAppStore.setState(initialApp, true)
  useUIStore.setState(initialUI, true)
  useBoardStore.setState(initialBoards, true)
})

/** Open Manage Boards for workspace `ws`, as the sidebar does, and let the first state arrive. */
async function openLoaded(invocation: NonNullable<UIStore['boardManagement']> = { workspaceId: 'ws' }) {
  useUIStore.getState().setBoardManagement(invocation)
  render(<ManageBoardsDialog />)
  await stateRequested()
  await act(async () => { answerState(state()) })
}

/** The dialog asks for the board state once the workspace has synced (asynchronously). */
async function stateRequested() {
  await vi.waitFor(() => { expect(api.boardState).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', forDisplay: true }) })
}

const active = () => screen.getByRole('region', { name: 'Active boards' })
const archived = () => screen.getByRole('region', { name: 'Archived boards' })

test('loads the workspace\'s boards and lists active and archived apart, each with its path', async () => {
  useUIStore.getState().setBoardManagement({ workspaceId: 'ws' })
  render(<ManageBoardsDialog />)
  expect(screen.getByRole('status')).toHaveTextContent('Loading boards…')
  await stateRequested()

  await act(async () => { answerState(state()) })

  expect(api.boardState).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', forDisplay: true })
  expect(active()).toHaveTextContent('.cooperate/boards/research')
  expect(archived()).toHaveTextContent('/repo/old')
  expect(screen.queryByText('Loading boards…')).not.toBeInTheDocument()
})

test('Open opens the board in the workspace it was asked from and closes', async () => {
  const user = userEvent.setup()
  await openLoaded()

  await user.click(within(active()).getByRole('button', { name: 'Open' }))

  expect(createKanban).toHaveBeenCalledExactlyOnceWith('ws', 'board:one', undefined, undefined)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('Open opens the board in the canvas and at the position it was asked from', async () => {
  const user = userEvent.setup()
  await openLoaded({ workspaceId: 'ws', placement: { target: 'canvas', canvasPanelId: 'second' }, position: { x: 12, y: 34 } })

  await user.click(screen.getByRole('button', { name: 'Open' }))

  expect(createKanban).toHaveBeenCalledExactlyOnceWith('ws', 'board:one', { x: 12, y: 34 }, { target: 'canvas', canvasPanelId: 'second' })
})

test('a board that can\'t be opened says so and keeps the dialog open', async () => {
  const user = userEvent.setup()
  createKanban.mockReturnValue(null as never)
  await openLoaded()

  await user.click(screen.getByRole('button', { name: 'Open' }))

  expect(screen.getByRole('alert')).toHaveTextContent('Could not open board.')
  expect(screen.getByRole('dialog', { name: 'Manage Boards' })).toBeInTheDocument()
})

test('Restore asks to unarchive the board, and the next broadcast moves it to Active', async () => {
  const user = userEvent.setup()
  await openLoaded()

  await user.click(within(archived()).getByRole('button', { name: 'Restore' }))
  const updated = state()
  updated.boards[1].board.archived_at = null
  act(() => broadcast(updated))

  expect(api.boardOp).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', operation: 'settings', args: { board: 'board:archived', unarchive: true } })
  expect(archived()).toHaveTextContent('No archived boards.')
  expect(active()).toHaveTextContent('/repo/old')
})

test('Delete names the board and its folder and deletes nothing when the person says no', async () => {
  const user = userEvent.setup()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await openLoaded()

  await user.click(screen.getByRole('button', { name: 'Delete' }))

  expect(confirm).toHaveBeenCalledExactlyOnceWith('Delete board Research and its folder /repo/old permanently?')
  expect(api.boardOp).not.toHaveBeenCalled()
  expect(archived()).toHaveTextContent('/repo/old')
})

test('Delete, confirmed, deletes the board, and the next broadcast drops it', async () => {
  const user = userEvent.setup()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await openLoaded()

  await user.click(screen.getByRole('button', { name: 'Delete' }))
  act(() => broadcast({ ...state(), boards: [state().boards[0]] }))

  expect(api.boardOp).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', operation: 'deleteBoard', args: { board: 'board:archived' } })
  expect(archived()).toHaveTextContent('No archived boards.')
})

test('while a change is pending every action waits, and a failure is shown without closing', async () => {
  const user = userEvent.setup()
  let settle!: (result: unknown) => void
  api.boardOp.mockReturnValue(new Promise(resolve => { settle = resolve }) as never)
  await openLoaded()

  await user.click(screen.getByRole('button', { name: 'Restore' }))
  expect(screen.getByRole('status')).toHaveTextContent('Updating board…')
  expect(screen.getByRole('button', { name: 'Restore' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled()
  await act(async () => { settle({ ok: false, message: 'Permission denied' }) })

  expect(api.boardOp).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', operation: 'settings', args: { board: 'board:archived', unarchive: true } })
  expect(screen.getByRole('alert')).toHaveTextContent('Permission denied')
  expect(screen.getByRole('button', { name: 'Restore' })).toBeEnabled()
  expect(screen.getByRole('dialog', { name: 'Manage Boards' })).toBeInTheDocument()
})

// The error line's colour token is a redline check (finding UNIT-017).
test('a load that fails says why, in the theme\'s error colour', async () => {
  useUIStore.getState().setBoardManagement({ workspaceId: 'ws' })
  render(<ManageBoardsDialog />)
  await stateRequested()

  await act(async () => { failState(new Error('Disconnected')) })

  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('Disconnected')
  expect(alert).toHaveClass('text-status-failed')
  expect(alert.className).not.toMatch(/\btext-red-/)
})

test('a broadcast after closing is not kept', async () => {
  await openLoaded()
  act(() => useUIStore.getState().setBoardManagement(null))

  act(() => broadcast({ ...state(), boards: [] }))

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(useBoardStore.getState().workspaces.ws?.boards).toHaveLength(2)
})

test('Escape closes the dialog', async () => {
  const user = userEvent.setup()
  await openLoaded()

  await user.keyboard('{Escape}')

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('ignores another workspace\'s broadcast, shows empty groups, and keeps a newer broadcast over a late first answer', async () => {
  useUIStore.getState().setBoardManagement({ workspaceId: 'ws' })
  render(<ManageBoardsDialog />)

  act(() => broadcast({ ...state(), workspaceId: 'other' }))
  expect(screen.getByRole('status')).toHaveTextContent('Loading boards…')
  act(() => broadcast({ ...state(), boards: [] }))
  await stateRequested()
  await act(async () => { answerState(state()) })

  expect(active()).toHaveTextContent('No active boards.')
  expect(archived()).toHaveTextContent('No archived boards.')
  expect(screen.queryByText('Research')).not.toBeInTheDocument()
})
