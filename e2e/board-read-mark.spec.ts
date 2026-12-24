// Board read marks — an agent's comment writes no read mark; the person's first open records one, without history — Phase 5B.1 (REQ-006, REQ-030)
// Test Plan: map-panel §4.1.6
// The comment comes from the fixture's CLI agent in a real terminal; the sidecar,
// history and card file are read from disk. The person's actor id comes from
// boardState (the read mark has no visible form besides the "new" divider).

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures/board-test'
import { readBoardFolder } from './fixtures/board'
import { runCate } from './fixtures/workspace-cli-terminal'

test('T-E-5B.1.01 an agent comment writes no read mark; the first open records it without history, and the second shows no divider', async ({ boardFixture: f }) => {
  const board = await f.create(); const card = await f.add(board.id, 'Unread thread')
  const folder = path.join(f.workspace, board.path)
  await runCate(f.page, f.terminal, 'board', 'comment', card.id, 'First unread comment')
  expect(existsSync(path.join(folder, '.seen'))).toBe(false)
  const before = readBoardFolder(folder)
  await f.showPanel(); await f.boardPanel().getByRole('button', { name: card.title, exact: true }).click()
  const pane = f.page.getByRole('complementary', { name: 'Card details' })
  await expect(pane).toContainText('First unread comment')
  await expect(pane.getByText('new', { exact: true })).toBeVisible()
  const human = await f.page.evaluate(async () => (await window.electronAPI.boardState({ workspaceId: window.__cateE2E!.selectedWorkspaceId() })).humanActorId)
  const seen = path.join(folder, '.seen', `${human}.json`)
  await expect.poll(() => existsSync(seen) && JSON.parse(readFileSync(seen, 'utf8'))[card.id]).toBe(0)
  expect(readBoardFolder(folder).history).toEqual(before.history)
  expect(readBoardFolder(folder).cards[0].text).toBe(before.cards[0].text)
  await pane.getByRole('button', { name: 'Close card details' }).click()
  await f.boardPanel().getByRole('button', { name: card.title, exact: true }).click()
  await expect(pane).toContainText('First unread comment')
  await expect(pane.getByText('new', { exact: true })).toHaveCount(0)
})
