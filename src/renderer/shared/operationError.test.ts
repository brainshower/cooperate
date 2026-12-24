import { afterEach, expect, it, vi, test } from 'vitest'
import { createI18n, messageText } from '../../shared/i18n'
import { BoardError, failureOf } from '../../main/nodes/errors'
import { failureText, operationError } from './operationError'
import { dispatchBoardOperation } from '../kanban/boardStore'

afterEach(() => { vi.unstubAllGlobals() })

test('a refusal the UI can reach carries its message reference, and the reference reads as the English message', () => {
  const error = new BoardError('bad-args', { key: 'boards:errors.column.notEmpty', params: { name: 'Doing', count: 1 } })
  expect(error.message).toBe('Column Doing contains 1 cards')
  // The CLI and agents get the failure without the reference; the human's IPC path asks for it.
  expect(failureOf(error)).toStrictEqual({ ok: false, code: 'bad-args', message: 'Column Doing contains 1 cards' })
  const failure = failureOf(error, true)
  expect(failure.messageRef).toStrictEqual({ key: 'boards:errors.column.notEmpty', params: { name: 'Doing', count: 1 } })
  expect(messageText(failure.messageRef!)).toBe(failure.message)
  expect(failureText(failure, 'fallback')).toBe(failure.message)
})

test('an agent-only refusal stays literal and is shown as sent', () => {
  const failure = failureOf(new BoardError('no-actor', 'No actor is registered for this session'), true)
  expect(failure).toStrictEqual({ ok: false, code: 'no-actor', message: 'No actor is registered for this session' })
  expect(failureText(failure, 'fallback')).toBe('No actor is registered for this session')
  expect(failureText({ ok: false }, 'fallback')).toBe('fallback')
  expect(failureText({ ok: false, message: 'Sent text', messageRef: { key: 'boards:errors.noSuchKey' } }, 'fallback')).toBe('Sent text')
})

test('the pseudo-locale brackets the display copy and leaves the English copy alone', () => {
  const ref = { key: 'boards:errors.board.archived', params: { name: 'Research' } } as const
  expect(new BoardError('bad-args', ref).message).toBe('Board Research is archived')
  expect(createI18n(true).t(ref.key, ref.params)).toBe('⟦Board Research is archived⟧')
})

test('a refused board operation is thrown with display text, code and English detail', async () => {
  const failure = failureOf(new BoardError('bad-args', { key: 'boards:errors.column.exists', params: { name: 'Done' } }), true)
  vi.stubGlobal('window', { electronAPI: { boardOp: vi.fn().mockResolvedValue(failure) } })
  await expect(dispatchBoardOperation({ workspaceId: 'ws', operation: 'columnAdd', args: { board: 'brd_000000', name: 'Done' } }))
    .rejects.toMatchObject({ message: 'Column Done already exists', code: 'bad-args', detail: 'Column Done already exists' })
  expect(operationError({ ok: false }, 'Board operation failed').message).toBe('Board operation failed')
})
