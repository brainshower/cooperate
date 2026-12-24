// NewBoardForm — starting columns and creation submission
// NO-TRACE: the approved creation-dialog plan describes behavior without a unit case ID.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import NewBoardForm from './NewBoardForm'

test('shows the starting columns and creates a board without requiring a template choice', async () => {
  const user = userEvent.setup()
  const boardOp = vi.fn<Window['electronAPI']['boardOp']>().mockResolvedValue({ ok: true, board: { id: 'board:new' } } as never)
  const onCreated = vi.fn<(id: string) => void>()
  vi.stubGlobal('electronAPI', { boardOp })
  render(<NewBoardForm workspaceId="ws" onCreated={onCreated} onCancel={vi.fn<() => void>()} />)

  expect(screen.getByText('To-do → In-flight → Done')).toBeVisible()
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  await user.type(screen.getByRole('textbox', { name: 'New board name' }), 'Human board')
  await user.click(screen.getByRole('button', { name: 'Create board' }))

  expect(boardOp).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', operation: 'create', args: { name: 'Human board' } })
  expect(onCreated).toHaveBeenCalledExactlyOnceWith('board:new')
})

test('keeps a failed board draft for retry', async () => {
  const user = userEvent.setup()
  const boardOp = vi.fn<Window['electronAPI']['boardOp']>()
    .mockResolvedValueOnce({ ok: false, message: 'Invalid name' } as never)
    .mockResolvedValueOnce({ ok: true, board: { id: 'board:new' } } as never)
  const onCreated = vi.fn<(id: string) => void>()
  vi.stubGlobal('electronAPI', { boardOp })
  render(<NewBoardForm workspaceId="ws" onCreated={onCreated} onCancel={vi.fn<() => void>()} />)

  await user.type(screen.getByRole('textbox', { name: 'New board name' }), 'Research')
  const description = screen.getByRole('textbox', { name: 'New board description' })
  await user.type(description, 'First line{Enter}Second line')
  await user.click(screen.getByRole('button', { name: 'Create board' }))

  await expect(screen.findByRole('alert')).resolves.toHaveTextContent('Invalid name')
  expect(description).toHaveValue('First line\nSecond line')
  expect(onCreated).not.toHaveBeenCalled()

  await user.click(screen.getByRole('button', { name: 'Create board' }))

  expect(boardOp).toHaveBeenNthCalledWith(2, { workspaceId: 'ws', operation: 'create', args: { name: 'Research', description: 'First line\nSecond line' } })
  expect(onCreated).toHaveBeenCalledExactlyOnceWith('board:new')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
