// @vitest-environment jsdom
// Unfiled resource actions — board deletion and recovery
// Test Plan: map-board-nav-open §2
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { useThingActions } from './thingActions'

afterEach(() => {
  const notice = useTransientNoticeStore.getState().notice
  if (notice) useTransientNoticeStore.getState().clear(notice.id)
})

// Requirement: REQ-005: When an archived board cannot be permanently deleted, Files shall direct the user to Manage Boards.
test('T-I-0.129.08 a failed permanent deletion points to the archived board in Manage Boards', async () => {
  const boardOp = vi.fn<typeof window.electronAPI.boardOp>()
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, message: 'Folder is locked' })
  const showContextMenu = vi.fn<typeof window.electronAPI.showContextMenu>().mockImplementation(async items =>
    items.some(item => item.id === 'delete') ? 'delete' : null)
  vi.stubGlobal('electronAPI', { boardOp, showContextMenu })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const { result } = renderHook(() => useThingActions('ws', '/workspace'))
  const board = { kind: 'board', id: 'board-test', name: 'Release Plan', folder: '.cooperate/boards/release', filed: false, missing: false } as const

  await act(() => result.current.menu(board, { shown: false, show: vi.fn<() => void>(), hide: vi.fn<() => void>() }))

  expect(boardOp.mock.calls.map(([request]) => request.operation)).toStrictEqual(['archiveBoard', 'deleteBoard'])
  expect(useTransientNoticeStore.getState().notice?.text).toMatch(/Manage Boards.*Folder is locked/)
})
