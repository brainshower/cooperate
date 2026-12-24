// Board layout, the full changelog and the pane's change accent — a tall board scrolls as one surface with its columns and swimlane cells holding their cards; the expanded pending strip lists, scrolls, resizes and opens a card; the pane marks only a changed section — Phase 5B (REQ-061, REQ-048, REQ-028)
// Test Plan: map-panel §4.1.9, §4.1.21, §4.3.3
// From the round 8 design-gap fixes in Map Panel Design Gaps (DGAP-099 → REQ-061, DGAP-100 → REQ-048, DGAP-101 → REQ-028 AC 8).
// Each test makes its own board; the layout and changelog tests add 35 cards to one column through
// boardOp, so they are outgoing changes. Layout is measured in the page: `[data-board-scroll]` is the one board
// scroller and `[data-board-column-panel]` a column (BoardView.tsx:57, :87); the swimlane grid
// has no contract attribute, so `:scope > .grid` and its `.contents` cells are CSS (SwimlaneView.tsx).

import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from './fixtures/board-test'
import type { BoardFixture } from './fixtures/board'

const themes = ['dark-cold', 'dark-warm', 'clay-light', 'one-light']

/** Adds cards as the person (boardOp from the renderer), so each is an outgoing change. */
async function addAsPerson(f: BoardFixture, board: string, column: string, titles: string[]): Promise<void> {
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.windowPanelRoutes()[0].workspaceId)
  for (const title of titles) {
    const result = await f.page.evaluate(({ workspaceId, board, column, title }) => window.electronAPI.boardOp({ workspaceId, operation: 'add', args: { board, column, title, position: 'bottom' } }), { workspaceId, board, column, title })
    expect(result).toMatchObject({ ok: true })
  }
}

const tallTitles = Array.from({ length: 35 }, (_, i) => `Tall card ${i}`)

for (const theme of themes) {
  test(`T-E-5B.1.16 a tall board scrolls as one surface and its columns and swimlane cells hold their cards in ${theme}`, async ({ boardFixture: f }) => {
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const board = await f.create('Tall board')
    await f.add(board.id, 'Initial')
    await f.showPanel()
    const panel = f.boardPanel(), scroll = panel.locator('[data-board-scroll]')

    await test.step('a short board\'s columns and swimlane grid fill the board\'s height, and the board is the scroller', async () => {
      const short = await scroll.evaluate(el => ({ viewport: el.clientHeight, panels: [...el.querySelectorAll<HTMLElement>('[data-board-column-panel]')].map(panel => ({ height: panel.offsetHeight, overflow: getComputedStyle(panel).overflowY })), overflow: getComputedStyle(el).overflowY }))
      expect(short.panels.length).toBeGreaterThan(0)
      expect(short.panels.every(panel => panel.height >= short.viewport - 80 && panel.overflow === 'visible')).toBe(true)
      expect(short.overflow).toBe('auto')
      await panelTitle(panel).getByRole('button', { name: 'Swimlanes', exact: true }).click()
      await expect.poll(() => scroll.evaluate(el => { const grid = el.querySelector<HTMLElement>(':scope > .grid'); return !!grid && grid.offsetHeight >= el.clientHeight - 24 })).toBe(true)
      await panelTitle(panel).getByRole('button', { name: 'Columns', exact: true }).click()
      await expect(scroll.locator('[data-board-column-panel]').first()).toBeVisible()
    })

    await addAsPerson(f, board.id, board.columns[0].id, tallTitles)
    await expect(panel.locator('[data-card-id]')).toHaveCount(36)

    await test.step('with 36 cards, the board scrolls and every column is as tall as the tallest without overflowing', async () => {
      const measure = await scroll.evaluate(el => {
        const panels = [...el.querySelectorAll('[data-board-column-panel]')]
        return { viewport: el.clientHeight, content: el.scrollHeight, heights: panels.map(panel => (panel as HTMLElement).offsetHeight), overflowing: panels.some(panel => panel.scrollHeight > panel.clientHeight + 1) }
      })
      expect(measure.content).toBeGreaterThan(measure.viewport)
      expect(Math.max(...measure.heights) - Math.min(...measure.heights)).toBeLessThan(1)
      expect(Math.min(...measure.heights)).toBeGreaterThan(measure.viewport)
      expect(measure.overflowing).toBe(false)
    })

    await test.step('in Swimlanes every cell holds its cards', async () => {
      await panelTitle(panel).getByRole('button', { name: 'Swimlanes', exact: true }).click()
      await expect(scroll.locator(':scope > .grid')).toBeVisible()
      const cells = await scroll.evaluate(el => [...el.querySelectorAll('.grid > .contents > div:not(.sticky)')].map(cell => ({ content: cell.scrollHeight, height: cell.clientHeight })))
      expect(cells.length).toBeGreaterThan(0)
      expect(cells.every(cell => cell.content <= cell.height + 1)).toBe(true)
    })
  })
}

test('T-E-5B.3.12 the expanded changelog lists all 35 changes, scrolls, resizes to at most 60% of the panel and opens the clicked card', async ({ boardFixture: f }) => {
  const board = await f.create('Changelog board')
  await f.add(board.id, 'Initial')
  await f.showPanel()
  await addAsPerson(f, board.id, board.columns[0].id, tallTitles)
  const panel = f.boardPanel(), scroll = panel.locator('[data-board-scroll]')
  await expect(panel.locator('[data-card-id]')).toHaveCount(36)
  const strip = panel.locator('[data-pending-strip="outgoing"]')
  const list = strip.locator('[data-pending-breakdown]')

  await test.step('expanding lists every change', async () => {
    await expect(list).toHaveCount(0)
    await strip.getByRole('button', { name: 'Expand outgoing changes' }).click()
    await expect(strip.locator('[data-pending-change]')).toHaveCount(35)
  })

  await test.step('the list scrolls', async () => {
    expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await list.evaluate(el => { el.scrollTop = el.scrollHeight })
    expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  })

  await test.step('the top edge resizes the strip to at most 60% of the panel, and the columns still hold their cards', async () => {
    const beforeResize = await strip.evaluate(el => el.clientHeight)
    const handle = (await strip.locator('[data-pending-resize]').boundingBox())!
    await f.page.mouse.move(handle.x + handle.width / 2, handle.y + 2)
    await f.page.mouse.down(); await f.page.mouse.move(handle.x + handle.width / 2, handle.y - 70, { steps: 8 }); await f.page.mouse.up()
    const height = await strip.evaluate(el => el.clientHeight)
    const parentHeight = await panel.evaluate(el => el.clientHeight)
    expect(height).toBeGreaterThan(beforeResize)
    expect(height).toBeLessThanOrEqual(parentHeight * 0.6 + 1)
    const resizedPanels = await scroll.evaluate(el => [...el.querySelectorAll<HTMLElement>('[data-board-column-panel]')].map(panel => ({ height: panel.offsetHeight, overflow: panel.scrollHeight > panel.clientHeight + 1 })))
    expect(resizedPanels.every(panel => !panel.overflow)).toBe(true)
    expect(Math.max(...resizedPanels.map(panel => panel.height)) - Math.min(...resizedPanels.map(panel => panel.height))).toBeLessThan(1)
  })

  await test.step('a row opens its card, newest first', async () => {
    await expect(strip.locator('[data-pending-change]').first()).toContainText('Tall card 34')
    await strip.locator('[data-pending-change]').first().click()
    await expect(panel.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Tall card 34')
  })
})

test('T-E-5B.1.17 an added card\'s pane marks only its changed body and leaves the identity row and the pane edge unaccented', async ({ boardFixture: f }) => {
  const board = await f.create('Accent board')
  await f.add(board.id, 'Initial')
  await f.showPanel()
  await addAsPerson(f, board.id, board.columns[0].id, ['Added card'])
  const panel = f.boardPanel()
  await expect(panel.locator('[data-pending-strip="outgoing"]')).toBeVisible()
  await panel.getByRole('button', { name: 'Added card', exact: true }).click()
  await expect(panel.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Added card')
  const pane = panel.getByRole('complementary', { name: 'Card details' })
  // No accent down the pane's edge.
  await expect(pane).toHaveCSS('box-shadow', 'none')
  // Identity and state sit in a fixed, unaccented header. Reviewing an
  // added card accents its editable body without boxing or shifting the title.
  await expect(pane.locator('[data-changed-section]')).toHaveCount(1)
  const mark = pane.locator('[data-changed-section="body"]')
  await expect(mark).toHaveCSS('padding-left', '9px')
  await expect(mark).toHaveCSS('border-left-width', '2px')
  await expect(mark).toHaveCSS('box-shadow', 'none')
  const identity = pane.locator('[data-pane-row="identity"]')
  await expect(identity).toHaveCSS('border-left-width', '0px')
  await expect(identity).toHaveCSS('box-shadow', 'none')
})
