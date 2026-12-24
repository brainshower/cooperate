// Board keys — the board's panel-scoped keys: Cmd/Ctrl+F and the Esc ladder, ←/→ between columns, and 0 as Home, which a search field types instead — Phase 5B.1 (REQ-034, REQ-035)
// Test Plan: map-panel §4.1.14, §4.1.15
// The board fixture (fixtures/board-test.ts), one app per test; cards are added with the
// `cooperate` CLI in the fixture's actor terminal. Keys are pressed on the focused Board panel.

import { test, expect } from './fixtures/board-test'
import { runCate } from './fixtures/workspace-cli-terminal'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('T-E-5B.1.05 search and Escape follow search, detail, selection order', async ({ boardFixture: f }) => {
  const board = await f.create(); await f.add(board.id, 'Keyboard card'); await f.showPanel()
  const panel = f.boardPanel(); const face = panel.getByRole('button', { name: 'Keyboard card', exact: true })
  await face.click()
  const pane = panel.getByRole('complementary', { name: 'Card details' })
  await expect(pane).toBeVisible()
  await panel.press(`${mod}+f`)
  const search = f.page.getByRole('textbox', { name: 'Search cards' })
  await expect(search).toBeFocused(); await search.fill('Keyboard')
  await expect(f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
  await search.press('Escape')
  await expect(search).toBeHidden(); await expect(f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(0); await expect(pane).toBeVisible()
  await panel.press('Escape'); await expect(pane).toHaveCount(0); await expect(face).toHaveAttribute('data-selected', 'true')
  await panel.press('Escape'); await expect(face).not.toHaveAttribute('data-selected', 'true')
})

test('T-E-5B.1.06 left and right move the selection between columns', async ({ boardFixture: f }) => {
  const board = await f.create(); await f.add(board.id, 'First column'); await f.add(board.id, 'Next column', ['--column', 'In-flight']); await f.showPanel()
  const panel = f.boardPanel(); await panel.getByRole('button', { name: 'First column', exact: true }).click()
  await panel.press('ArrowRight'); await expect(panel.getByRole('button', { name: 'Next column', exact: true })).toHaveAttribute('data-selected', 'true')
  await panel.press('ArrowLeft'); await expect(panel.getByRole('button', { name: 'First column', exact: true })).toHaveAttribute('data-selected', 'true')
})

test('T-E-5B.1.07 zero resets both scroll axes and clears detail and selection', async ({ boardFixture: f }) => {
  // Arrange: four extra columns overflow the board sideways and twelve cards overflow it downwards.
  const board = await f.create()
  for (let i = 0; i < 4; i++) await runCate(f.page, f.terminal, 'board', 'column', 'add', board.id, `Extra ${i}`)
  for (let i = 0; i < 12; i++) await f.add(board.id, `Reset card ${i}`)
  await f.showPanel(); const panel = f.boardPanel()
  const card = panel.getByRole('button', { name: 'Reset card 0', exact: true })
  await card.click()
  await expect(panel.getByRole('complementary', { name: 'Card details' })).toBeVisible()
  await expect(card).toHaveAttribute('data-selected', 'true')
  const offsets = await panel.evaluate(root => {
    const scrollable = [...root.querySelectorAll<HTMLElement>('*')].filter(e => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight)
    for (const e of scrollable) { e.scrollLeft = e.scrollWidth; e.scrollTop = e.scrollHeight }
    return scrollable.map(e => [e.scrollLeft, e.scrollTop])
  })
  expect(offsets.some(pair => pair.some(value => value > 0))).toBe(true)
  // Both axes of the board's own scroller are away from the origin before the key.
  expect(await panel.locator('[data-board-scroll]').evaluate(e => [e.scrollLeft > 0, e.scrollTop > 0])).toEqual([true, true])
  // Act
  await panel.press('0')
  // Assert
  await expect(panel.getByRole('complementary', { name: 'Card details' })).toHaveCount(0)
  await expect(panel.locator('[data-selected="true"]')).toHaveCount(0)
  await expect.poll(() => panel.evaluate(root => [...root.querySelectorAll<HTMLElement>('*')].every(e => e.scrollLeft === 0 && e.scrollTop === 0))).toBe(true)
})

test('T-E-5B.1.14 zero in search types text and preserves the open pane', async ({ boardFixture: f }) => {
  const board = await f.create(); await f.add(board.id, 'Card 0'); await f.showPanel()
  const panel = f.boardPanel(); await panel.getByRole('button', { name: 'Card 0', exact: true }).click()
  await panel.press(`${mod}+f`)
  const search = f.page.getByRole('textbox', { name: 'Search cards' }); await expect(search).toBeFocused(); await search.fill(''); await search.press('0')
  await expect(search).toHaveValue('0')
  await expect(panel.getByRole('complementary', { name: 'Card details' })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Card 0', exact: true })).toHaveAttribute('data-selected', 'true')
})
