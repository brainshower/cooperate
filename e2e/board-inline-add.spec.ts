// Board inline add — a card typed into any gap of a column lands there, an empty column's card outline starts the first card, swimlane adds assign the lane's person, and a drag shows no add controls — Phase: none, a smaller feature (REQ-001, REQ-002, REQ-004, REQ-005, REQ-006)
// Test Plan: board-inline-add §4.2
// The board fixture (fixtures/board-test.ts), one app per test; cards are seeded with the
// `cooperate` CLI in the fixture's actor terminal ("Board Owner"), and the human adds cards
// through the panel with the real mouse and keyboard. Stored order is read from the board
// folder's card files, sorted by their order keys.

import path from 'node:path'
import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures/board-test'
import { readBoardFolder, type BoardFixture } from './fixtures/board'
import { panelTitle } from './fixtures/window-tabs'

/** Titles of a column's live cards (by column name) in stored order. */
function storedOrder(f: BoardFixture, boardPath: string, columnName: string): string[] {
  const folder = readBoardFolder(path.join(f.workspace, boardPath))
  const column = folder.board.columns.find(entry => entry.name === columnName)?.id
  return folder.cards
    .filter(card => card.fields.status === column && !card.fields.archived_at)
    .sort((a, b) => (a.fields.order < b.fields.order ? -1 : 1)).map(card => card.fields.title)
}
/** Titles of the card faces shown in a column (or a swimlane cell), top to bottom. */
const shownOrder = (cell: Locator) => cell.locator('[data-card-id]').evaluateAll(faces => faces.map(face => face.getAttribute('aria-label')))
const box = async (locator: Locator) => { const rect = await locator.boundingBox(); expect(rect).not.toBeNull(); return rect! }

test('T-E-001 a card typed in the gap between two cards lands between them', async ({ boardFixture: f }) => {
  const board = await f.create()
  for (const title of ['Alpha', 'Bravo', 'Charlie']) await f.add(board.id, title)
  await f.showPanel()
  const todo = f.boardPanel().getByRole('region', { name: 'To-do', exact: true })
  await expect(todo.locator('[data-card-id]')).toHaveCount(3)

  const bar = todo.getByRole('button', { name: 'Add a card after Alpha in To-do', exact: true })

  await test.step('hovering the gap shows its plus', async () => {
    await expect(bar).toHaveCSS('opacity', '0')
    await bar.hover()
    await expect(bar).toHaveCSS('opacity', '1')
  })

  await test.step('the person clicks it and types a card', async () => {
    await bar.click()
    const composer = todo.getByRole('textbox', { name: 'New card in To-do', exact: true })
    await expect(composer).toBeFocused()
    await composer.fill('Between'); await composer.press('Enter')
  })

  await expect.poll(() => shownOrder(todo)).toEqual(['Alpha', 'Between', 'Bravo', 'Charlie'])
  await expect.poll(() => storedOrder(f, board.path, 'To-do')).toEqual(['Alpha', 'Between', 'Bravo', 'Charlie'])
})

test('T-E-002 the composer keeps adding below each new card, and moves to another gap on the first click', async ({ boardFixture: f }) => {
  const board = await f.create()
  for (const title of ['Alpha', 'Bravo']) await f.add(board.id, title)
  await f.showPanel()
  const todo = f.boardPanel().getByRole('region', { name: 'To-do', exact: true })
  const composer = todo.getByRole('textbox', { name: 'New card in To-do', exact: true })

  await test.step('three cards in a row after Alpha, without reopening', async () => {
    await todo.getByRole('button', { name: 'Add a card after Alpha in To-do', exact: true }).click()
    // Returns faster than the board can update are a component case (T-U-027): here the board
    // always catches up between two typed titles.
    for (const title of ['One', 'Two', 'Three']) { await composer.fill(title); await composer.press('Enter') }
    await expect(composer).toHaveValue('')
  })

  await expect.poll(() => storedOrder(f, board.path, 'To-do')).toEqual(['Alpha', 'One', 'Two', 'Three', 'Bravo'])

  await test.step('one click on a lower gap moves the open, empty composer there', async () => {
    await todo.getByRole('button', { name: 'Add a card after Bravo in To-do', exact: true }).click()
    const bravo = await box(todo.getByRole('button', { name: 'Bravo', exact: true }))
    expect((await box(composer)).y).toBeGreaterThan(bravo.y + bravo.height)
    await composer.fill('Last'); await composer.press('Enter')
  })

  await expect.poll(() => storedOrder(f, board.path, 'To-do')).toEqual(['Alpha', 'One', 'Two', 'Three', 'Bravo', 'Last'])
  await composer.press('Escape')
  await expect(composer).toHaveCount(0)
})

test('T-E-003 the gaps\' plus takes no room: cards stay 8 px apart and don\'t move when it shows', async ({ boardFixture: f }) => {
  const board = await f.create()
  for (const title of ['Alpha', 'Bravo', 'Charlie']) await f.add(board.id, title)
  await f.showPanel()
  const todo = f.boardPanel().getByRole('region', { name: 'To-do', exact: true })
  const faces = todo.locator('[data-card-id]')
  await expect(faces).toHaveCount(3)
  const before = await Promise.all([0, 1, 2].map(index => box(faces.nth(index))))
  const bar = todo.getByRole('button', { name: 'Add a card after Bravo in To-do', exact: true })
  await bar.hover(); await expect(bar).toHaveCSS('opacity', '1')
  const during = await Promise.all([0, 1, 2].map(index => box(faces.nth(index))))
  expect(during).toEqual(before)
  // The bars add no height: neighbouring cards keep the column's 8 px gap.
  expect(Math.round(before[1].y - (before[0].y + before[0].height))).toBe(8)
  expect(Math.round(before[2].y - (before[1].y + before[1].height))).toBe(8)
})

test('T-E-004 an empty column\'s card outline sits where the first card goes, and a click below it starts that card', async ({ boardFixture: f }) => {
  const board = await f.create()
  await f.showPanel()
  const done = f.boardPanel().getByRole('region', { name: 'Done', exact: true })
  const body = done.locator('[data-board-column-panel]')
  const outline = done.getByRole('button', { name: 'Add a card to Done', exact: true })
  // The button fills the empty body; the dashed card it draws is its first child span
  // (EmptyColumnOutline in src/renderer/kanban/CardInsertion.tsx).
  const shape = outline.locator(':scope > span').first()
  await expect(outline).toBeVisible()
  const bodyBox = await box(body), shapeBox = await box(shape), outlineBox = await box(outline)
  expect(Math.round(shapeBox.y - bodyBox.y)).toBe(8)

  // The outline button covers the whole empty body, so a click low in the body, well below the
  // drawn outline, starts the card.
  expect(Math.abs(outlineBox.height - bodyBox.height)).toBeLessThanOrEqual(1)
  await body.click({ position: { x: bodyBox.width / 2, y: bodyBox.height - 6 } })
  const composer = done.getByRole('textbox', { name: 'New card in Done', exact: true })
  await expect(composer).toBeFocused()
  const composerBox = await box(composer)
  expect(Math.abs(composerBox.y - shapeBox.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(composerBox.height - shapeBox.height)).toBeLessThanOrEqual(1)

  await composer.fill('First done'); await composer.press('Enter')
  const first = done.getByRole('button', { name: 'First done', exact: true })
  await expect(first).toBeVisible()
  expect(Math.abs((await box(first)).y - shapeBox.y)).toBeLessThanOrEqual(1)
  await expect.poll(() => storedOrder(f, board.path, 'Done')).toEqual(['First done'])
})

test('T-E-005 a card added in a person\'s swimlane is assigned to them, in the place clicked', async ({ boardFixture: f }) => {
  const board = await f.create()
  await f.add(board.id, 'Owner one', ['--assign', f.actor.id])
  await f.add(board.id, 'Loose')
  await f.add(board.id, 'Owner two', ['--assign', f.actor.id])
  await f.showPanel()
  await panelTitle(f.boardPanel()).getByRole('button', { name: 'Swimlanes', exact: true }).click()
  // Lanes are the board's participants, then Unassigned: the owner's To-do cell is the first.
  const ownerCell = f.boardPanel().getByRole('region', { name: 'To-do', exact: true }).first()
  await expect.poll(() => shownOrder(ownerCell)).toEqual(['Owner one', 'Owner two'])

  await test.step('pointing anywhere in an empty cell shows its plus', async () => {
    const emptyCell = f.boardPanel().getByRole('region', { name: 'In-flight', exact: true }).first()
    const bar = emptyCell.getByRole('button', { name: 'Add a card to In-flight', exact: true })
    const cell = await box(emptyCell)
    await expect(bar).toHaveCSS('opacity', '0')
    await f.page.mouse.move(cell.x + cell.width / 2, cell.y + cell.height / 2)
    await expect(bar).toHaveCSS('opacity', '1')
  })

  await ownerCell.getByRole('button', { name: 'Add a card after Owner one in To-do', exact: true }).click()
  const composer = ownerCell.getByRole('textbox', { name: 'New card in To-do', exact: true })
  await composer.fill('Owner middle'); await composer.press('Enter')

  await expect.poll(() => shownOrder(ownerCell)).toEqual(['Owner one', 'Owner middle', 'Owner two'])
  await expect.poll(() => storedOrder(f, board.path, 'To-do')).toEqual(['Owner one', 'Loose', 'Owner middle', 'Owner two'])
  const stored = readBoardFolder(path.join(f.workspace, board.path)).cards.find(card => card.fields.title === 'Owner middle')
  expect(stored?.fields.assignee).toBe(f.actor.id)
})

test('T-E-006 while a card is dragged no add control shows; the drop still moves it into the empty column and the add controls return', async ({ boardFixture: f }) => {
  const board = await f.create()
  for (const title of ['Alpha', 'Bravo']) await f.add(board.id, title)
  await f.showPanel()
  const panel = f.boardPanel()
  const todo = panel.getByRole('region', { name: 'To-do', exact: true })
  const done = panel.getByRole('region', { name: 'Done', exact: true })
  await expect(done.getByRole('button', { name: 'Add a card to Done', exact: true })).toBeVisible()

  const from = await box(todo.getByRole('button', { name: 'Bravo', exact: true }))
  const to = await box(done.locator('[data-board-column-panel]'))
  await f.page.mouse.move(from.x + 30, from.y + from.height / 2)
  await f.page.mouse.down()
  await f.page.mouse.move(from.x + 60, from.y + from.height / 2, { steps: 4 })
  await f.page.mouse.move(to.x + 60, to.y + 30, { steps: 8 })
  // A few moves inside the target, so it gets its own dragover events.
  await f.page.mouse.move(to.x + 70, to.y + 36, { steps: 3 })
  await f.page.mouse.move(to.x + 80, to.y + 40, { steps: 3 })

  await test.step('mid-drag: the drop line, and no bar or outline', async () => {
    await expect(done.locator('[data-insert-line]')).toHaveCount(1)
    await expect(panel.locator('[data-card-insertion], [data-card-outline]')).toHaveCount(0)
  })

  await f.page.mouse.up()
  await expect(done.getByRole('button', { name: 'Bravo', exact: true })).toBeVisible()
  await expect.poll(() => storedOrder(f, board.path, 'Done')).toEqual(['Bravo'])
  await expect(todo.getByRole('button', { name: 'Add a card after Alpha in To-do', exact: true })).toHaveCount(1)
})
