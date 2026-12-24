// Board search — a title result reveals and selects its card — Phase 5B.1 (REQ-024)
// Test Plan: map-panel §4.1.8
// Thirteen CLI-made cards in one column, so the last is below the board's visible
// area; the search is opened, typed in and its result clicked as a user does. What
// matches and what a result row shows are unit-tested (T-U-5B.1.37 … .41).

import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from './fixtures/board-test'

test('T-E-5B.1.02 a title result scrolls the board to a card below the fold and selects it', async ({ boardFixture: f }) => {
  const board = await f.create()
  for (let i = 0; i < 12; i++) await f.add(board.id, `Earlier ${i}`)
  await f.add(board.id, 'Find this final card', ['--assign', f.actor.id])
  await f.showPanel()
  await panelTitle(f.boardPanel()).getByRole('button', { name: 'Search cards' }).click()
  const search = f.page.getByRole('textbox', { name: 'Search cards' })
  await expect(search).toBeFocused()
  await search.fill('final card')
  const result = f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option').filter({ hasText: 'Find this final card' })
  await expect(result).toContainText('To-do'); await expect(result).toContainText('Board Owner')
  await result.click()
  const face = f.boardPanel().getByRole('button', { name: 'Find this final card', exact: true })
  await expect(face).toHaveAttribute('data-selected', 'true')
  await expect(face).toBeInViewport()
  // The board, not the column, is the scroller (`[data-board-scroll]`, BoardView.tsx:87).
  expect(await f.boardPanel().locator('[data-board-scroll]').evaluate(element => element.scrollTop)).toBeGreaterThan(0)
})
