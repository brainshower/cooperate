// Temporary boards — keep and finish — Phase 12 (REQ-001, REQ-002, REQ-003)
// Test Plan: provisional-boards §2
import path from 'node:path'
import { test, expect } from './fixtures/board-test'
import { readBoardFolder } from './fixtures/board'
import { runCate } from './fixtures/workspace-cli-terminal'

test('T-E-12.9.05 keep a temporary board from its header', {
  annotation: { type: 'requirement', description: 'REQ-002: The user shall be able to keep a temporary board permanently.' },
}, async ({ boardFixture: f }) => {
  const board = await f.create('Working notes', ['--temporary'])
  await f.showPanel()
  const keep = f.page.getByTestId('keep-temporary-board')
  await expect(keep).toBeVisible()
  await keep.click()
  await expect(keep).toHaveCount(0)
  await runCate(f.page, f.terminal, 'agent', 'return', '--outcome', 'done', '--summary', 'Finished')
  await expect(f.page.getByTestId('board-panel')).toBeVisible()
  expect(readBoardFolder(path.join(f.workspace, board.path)).board.temporary).toBe(false)
})

test('T-E-12.9.06 successful completion removes the temporary board from the canvas and archives it', {
  annotation: { type: 'requirement', description: 'REQ-003: When the owner reports success, the app shall archive a completed temporary board.' },
}, async ({ boardFixture: f }) => {
  const board = await f.create('Research steps', ['--temporary'])
  await f.add(board.id, 'Review', ['--column', 'Done'])
  const { panelId } = await f.showPanel()
  // The panel shows before its window has reported it, and finishing only sees reported panels.
  await expect.poll(() => runCate(f.page, f.terminal, 'panel', 'list', '--json')).toContain(panelId)
  const outcome = await runCate(f.page, f.terminal, 'agent', 'return', '--outcome', 'done', '--summary', 'Reviewed')
  await expect(f.page.getByTestId('board-panel'), outcome).toHaveCount(0)
  await expect.poll(() => readBoardFolder(path.join(f.workspace, board.path)).board.archived_at).toBeTruthy()
})
