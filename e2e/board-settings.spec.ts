// Board settings — columns, an activity flag and archive from the board's settings sheet, contributors from its owner card, and staged column order — Phase 5B.1 (REQ-056), Phase 15a (REQ-019, REQ-021, REQ-022, REQ-023)
// Test Plans: map-panel §4.1.20, panel-consistency §4.5.1, §4.5.2
// The board fixture (fixtures/board-test.ts), one app per test, with the actor terminal
// "Board Owner". The sheet opens from the header gear; contributors moved to the owner card
// (Phase 15), reached through the header's owner dot. Board file assertions parse the YAML on
// disk (readBoardFolder), and each is backed by what the board shows.

import { panelTitle } from './fixtures/window-tabs'
import path from 'node:path'
import type { Locator } from 'playwright'
import { test, expect, chooseNativeMenu } from './fixtures/board-test'
import { readBoardFolder } from './fixtures/board'

test('T-E-5B.1.11 Settings adds, renames and removes a column', { annotation: { type: 'covers', description: 'T-E-017' } }, async ({ boardFixture: f }) => {
  const board = await f.create(); await f.showPanel(); const panel = f.boardPanel()
  await panelTitle(panel).getByRole('button', { name: 'Board settings', exact: true }).click()
  await panel.getByRole('button', { name: '＋ Add column', exact: true }).click()
  await panel.getByRole('textbox', { name: 'New column name' }).fill('Review')
  await panel.getByRole('button', { name: 'Add column', exact: true }).click()
  const folder = path.join(f.workspace, board.path)
  await panel.getByRole('spinbutton', { name: 'Stalled after', exact: true }).fill('17')
  await panel.getByRole('spinbutton', { name: 'Stalled after', exact: true }).press('Tab')
  await expect.poll(() => readBoardFolder(folder).board.stalled_after_minutes).toBe(17)
  await expect.poll(() => readBoardFolder(folder).board.columns.map(c => c.name)).toContain('Review')
  await expect(panel.getByRole('region', { name: 'Review', exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Column name Review', exact: true }).click()
  const name = panel.getByRole('textbox', { name: 'Column name Review', exact: true })
  await name.fill('Approved'); await name.press('Tab')
  await expect.poll(() => readBoardFolder(folder).board.columns.map(c => c.name)).toContain('Approved')
  await expect(panel.locator('[data-board-columns]')).toContainText('Approved')
  await expect(panel.locator('[data-settings-sheet]')).toBeVisible()
  await panel.getByRole('button', { name: 'Remove column Approved', exact: true }).click()
  await expect.poll(() => readBoardFolder(folder).board.columns.map(c => c.name)).not.toContain('Approved')
  await expect(panel.getByRole('region', { name: 'Approved', exact: true })).toHaveCount(0)
})

test('T-E-5B.1.12 Settings archives the board and Manage Boards retains it under Archived', async ({ boardFixture: f }) => {
  const board = await f.create('Archive from Settings'); await f.showPanel()
  await panelTitle(f.boardPanel()).getByRole('button', { name: 'Board settings', exact: true }).click()
  f.page.on('dialog', dialog => { void dialog.accept() })
  await f.boardPanel().getByRole('button', { name: 'Archive board', exact: true }).click()
  await expect.poll(() => readBoardFolder(path.join(f.workspace, board.path)).board.archived_at).not.toBeNull()
  // f2484bab replaced the persistent sidebar Boards section with the Manage
  // Boards dialog, reached from the canvas Board tool's native menu.
  await chooseNativeMenu(f, 'Manage Boards…')
  await f.page.getByRole('button', { name: 'Board', exact: true }).click()
  const archived = f.page.getByRole('region', { name: 'Archived boards', exact: true })
  await expect(archived.getByText(board.name, { exact: true })).toBeVisible()
  await expect(f.page.getByRole('region', { name: 'Active boards', exact: true }).getByText(board.name, { exact: true })).toHaveCount(0)
})

test('T-E-5B.1.13 the owner card invites and removes a participant', async ({ boardFixture: f }) => {
  const peer = await f.terminalActor('Invited teammate'); const board = await f.create(); await f.showPanel()
  await panelTitle(f.boardPanel()).locator('[data-owner-dot]').click()
  const owner = f.page.getByRole('dialog', { name: 'Owner card' })
  await owner.getByRole('button', { name: '＋ Invite', exact: true }).click()
  await owner.getByRole('button', { name: 'Invited teammate', exact: true }).click()
  const folder = path.join(f.workspace, board.path)
  await expect.poll(() => readBoardFolder(folder).board.participants).toContain(peer.actor.id)
  const remove = owner.getByRole('button', { name: 'Remove contributor Invited teammate', exact: true })
  await expect(remove).toBeVisible(); await remove.click()
  await expect.poll(() => readBoardFolder(folder).board.participants).not.toContain(peer.actor.id)
  await expect(remove).toHaveCount(0)
})

// The board's column order, read from its column sections' names.
const boardColumnOrder = (panel: Locator) => panel.locator('[data-board-columns] > section[aria-label]').evaluateAll(sections => sections.map(section => section.getAttribute('aria-label')!))
const sheetRowOrder = (panel: Locator) => panel.locator('[data-column-row]').evaluateAll(rows => rows.map(row => row.getAttribute('data-column-row')))

test('T-E-019 a column reorder closed without Save leaves the board file and the board unchanged', async ({ boardFixture: f }) => {
  const board = await f.create(); await f.showPanel(); const panel = f.boardPanel()
  const folder = path.join(f.workspace, board.path)
  const before = readBoardFolder(folder).board.columns.map(column => column.id)
  const names = readBoardFolder(folder).board.columns.map(column => column.name)
  await panelTitle(panel).getByRole('button', { name: 'Board settings', exact: true }).click()
  await panel.locator('[data-column-row]').first().focus()
  await f.page.keyboard.press('Alt+ArrowDown')
  await expect(panel.getByRole('button', { name: 'Save order', exact: true })).toBeVisible()
  expect(readBoardFolder(folder).board.columns.map(column => column.id)).toEqual(before)
  expect(await boardColumnOrder(panel)).toEqual(names)
  await panel.getByRole('button', { name: 'Close board settings', exact: true }).click()
  await expect(panel.locator('[data-settings-sheet]')).toBeHidden()
  expect(readBoardFolder(folder).board.columns.map(column => column.id)).toEqual(before)
  expect(await boardColumnOrder(panel)).toEqual(names)
  await panelTitle(panel).getByRole('button', { name: 'Board settings', exact: true }).click()
  await expect(panel.locator('[data-column-row]').first()).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Save order', exact: true })).toHaveCount(0)
  expect(await sheetRowOrder(panel)).toEqual(before)
})

test('T-E-018 Save order writes a dragged column order to the board file and the board shows it', async ({ boardFixture: f }) => {
  const board = await f.create(); await f.showPanel(); const panel = f.boardPanel()
  const folder = path.join(f.workspace, board.path)
  const before = readBoardFolder(folder).board.columns.map(column => column.id)
  const firstName = readBoardFolder(folder).board.columns[0].name
  await panelTitle(panel).getByRole('button', { name: 'Board settings', exact: true }).click()
  // A pointer drag of the first column's handle onto the third row places it before that row.
  await panel.getByRole('button', { name: `Reorder column ${firstName}`, exact: true }).dragTo(panel.locator(`[data-column-row="${before[2]}"]`))
  expect(await sheetRowOrder(panel)).toEqual([before[1], before[0], ...before.slice(2)])
  await panel.getByRole('button', { name: 'Save order', exact: true }).click()
  await expect.poll(() => readBoardFolder(folder).board.columns.map(column => column.id)).toEqual([before[1], before[0], ...before.slice(2)])
  const names = readBoardFolder(folder).board.columns.map(column => column.name)
  await expect.poll(() => boardColumnOrder(panel)).toEqual(names)
})
