// Kanban panel — reveal an archived card when its details open
// NO-TRACE: Component regression supplements Agent Activity Rows T-E-003 in e2e/agent-activity-rows.spec.ts.
import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import KanbanPanel from './KanbanPanel'
import { payload, detail, card } from '../kanban/fixtures.test-support'
import { useBoardStore } from '../kanban/boardStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { requestResourceReveal } from '../shared/resourceReveal'

const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')

afterEach(() => {
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  useBoardStore.setState({ workspaces: {} })
  useInterruptStore.setState({ resolvedIds: [] })
})

test('scrolls the revealed archived card into view when its details open', async () => {
  const archivedCard = card({ title: 'Archived destination', archived_at: '2026-09-14T10:00:00Z' })
  const state = payload([archivedCard])
  const loadedDetail = detail(archivedCard)
  const detailReply = Promise.withResolvers<typeof loadedDetail>()
  const boardDetail = vi.fn<typeof window.electronAPI.boardDetail>().mockReturnValue(detailReply.promise)
  vi.stubGlobal('electronAPI', {
    boardState: vi.fn<typeof window.electronAPI.boardState>().mockResolvedValue(state),
    onBoardState: vi.fn<typeof window.electronAPI.onBoardState>(() => () => {}),
    boardDetail,
  })
  const scrolls: { face: HTMLElement; detailsOpen: boolean }[] = []
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value(this: HTMLElement) {
      scrolls.push({ face: this, detailsOpen: screen.queryByRole('complementary', { name: 'Card details' }) !== null })
    },
  })
  render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)

  await act(async () => requestResourceReveal('panel', archivedCard.id))
  const face = screen.getByRole('button', { name: archivedCard.title, pressed: true })
  expect(scrolls).toContainEqual({ face, detailsOpen: false })
  await act(async () => detailReply.resolve(loadedDetail))

  expect(screen.getByRole('complementary', { name: 'Card details' })).toBeVisible()
  expect(scrolls).toContainEqual({ face, detailsOpen: true })

  scrolls.length = 0
  boardDetail.mockResolvedValue(detail({ ...archivedCard, description: 'Refreshed research notes' }))
  await act(async () => useInterruptStore.setState({ resolvedIds: ['other-interrupt'] }))
  expect(screen.getByRole('complementary', { name: 'Card details' })).toHaveTextContent('Refreshed research notes')
  expect(scrolls.map(scroll => scroll.face)).not.toContain(face)
})
