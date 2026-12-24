// Board detail pane — the Created line and body Save through a reload, deleting a comment, and the dead-owner release picker, in four themes — Phase 5B (REQ-028, REQ-029, REQ-052)
// Test Plan: map-panel §4.1.9, §4.1.10, §4.3.7
// From the round 9 design gaps in Map Panel Design Gaps (DGAP-107 → REQ-028 AC 2, DGAP-109 → REQ-029 AC 9, DGAP-111 → REQ-052 AC 3, DGAP-112 → REQ-028 AC 10).
// Each test makes its own board with one card and two agent comments from the fixture's CLI agent. Screenshots
// per theme go to the test's output folder (local evidence only). The release's dead-owner
// branch is reached by replacing the main process's board:op handler (fault injection);
// the owner's respawn itself is unit-tested (release tests). The map's dead-owner case is
// T-E-5B.3.08 in map-handoff.spec.ts; the map's picker copy and defaults, per theme, are
// T-E-5B.3.14 in map-creation-and-pane-themes.spec.ts.

import path from 'node:path'
import { test, expect } from './fixtures/board-test'
import { readBoardFolder, type BoardFixture } from './fixtures/board'
import { runCate } from './fixtures/workspace-cli-terminal'
const themes = ['dark-cold', 'dark-warm', 'clay-light', 'one-light']

/** A board with one card carrying two agent comments, shown in its panel. */
async function commentedCard(f: BoardFixture) {
  const board = await f.create('Theme board'), card = await f.add(board.id, 'Board card'), folder = path.join(f.workspace, board.path)
  await runCate(f.page, f.terminal, 'board', 'comment', card.id, 'Agent comment one')
  await runCate(f.page, f.terminal, 'board', 'comment', card.id, 'Agent comment two')
  await f.showPanel()
  return { board, card, folder }
}

/** Reloads the page once the board window is in the saved workspace, so the reload restores it
 *  (the session is written after a debounce; the pattern of comments-empty.spec.ts). */
async function reloadWithBoard(f: BoardFixture) {
  await expect.poll(() => f.page.evaluate(async root => {
    const state = await window.electronAPI.projectStateLoad(root)
    return Object.values(state?.workspace.panels ?? {}).map(panel => panel.type)
  }, f.workspace), { timeout: 6_000 }).toContain('kanban')
  await f.page.reload(); await f.showPanel()
}

for (const theme of themes) {
  test(`T-E-5B.1.18 a body saved with Save is on disk and shows after reopening the pane and after a reload in ${theme}`, async ({ boardFixture: f }, info) => {
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const { card, folder } = await commentedCard(f)
    const panel = f.boardPanel(), face = panel.locator(`[data-card-id="${card.id}"]`)

    await test.step('selecting the card keeps its assignee edge', async () => {
      const assigneeBar = await face.evaluate(el => getComputedStyle(el).borderLeftColor)
      await face.click()
      await expect(face).toHaveCSS('border-left-color', assigneeBar)
    })

    await test.step('the pane shows the Created line, and the comments heading sits outside the change mark', async () => {
      await expect(panel.locator('[data-created-line]')).toContainText(/Created (Today|Yesterday)/)
      await expect(panel.locator('[data-changed-section="comments"] h3')).toHaveCount(0)
    })

    await test.step('Save writes the body to the card file', async () => {
      await panel.locator('[data-body-preview]').click()
      await panel.getByRole('textbox', { name: 'Description', exact: true }).fill(`Saved ${theme}`)
      await panel.getByRole('button', { name: 'Save', exact: true }).scrollIntoViewIfNeeded()
      await panel.screenshot({ path: info.outputPath(`pane-${theme}.png`) })
      await panel.getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(() => readBoardFolder(folder).cards.find(c => c.fields.id === card.id)?.text).toContain(`Saved ${theme}`)
      await panel.locator('[data-comment-index]').last().scrollIntoViewIfNeeded()
      await panel.screenshot({ path: info.outputPath(`comments-${theme}.png`) })
    })

    await test.step('a new agent comment marks the card unread', async () => {
      await runCate(f.page, f.terminal, 'board', 'comment', card.id, 'Fresh unread before reload')
      await expect(face.getByLabel('Unread comments')).toBeVisible()
    })

    await test.step('the saved body shows after reopening the pane and after a reload', async () => {
      await panel.getByRole('button', { name: 'Close card details' }).click(); await face.click()
      await expect(panel.locator('[data-body-preview]')).toContainText(`Saved ${theme}`)
      await reloadWithBoard(f); await f.boardPanel().locator(`[data-card-id="${card.id}"]`).click()
      await expect(f.boardPanel().locator('[data-body-preview]')).toContainText(`Saved ${theme}`)
    })
  })
}

test('T-E-5B.1.19 the person deletes an agent\'s comment from its × and it stays deleted after a reload', async ({ boardFixture: f }) => {
  const { card, folder } = await commentedCard(f)
  const panel = f.boardPanel()
  await panel.locator(`[data-card-id="${card.id}"]`).click()
  await expect(panel.locator('[data-comment-index]')).toHaveCount(2)
  await panel.getByRole('button', { name: /Delete comment by/ }).first().click()
  await expect(panel.locator('[data-comment-index]')).toHaveCount(1)
  await expect(panel.locator('[data-comment-index]')).toContainText('Agent comment two')
  await expect.poll(() => readBoardFolder(folder).history.some(e => e.action === 'comment-removed')).toBe(true)
  await reloadWithBoard(f); await f.boardPanel().locator(`[data-card-id="${card.id}"]`).click()
  const comments = f.boardPanel().locator('[data-comment-index]')
  await expect(comments).toHaveCount(1)
  await expect(comments).toContainText('Agent comment two')
  await expect(comments).not.toContainText('Agent comment one')
})

for (const theme of themes) {
  test(`T-E-5B.3.13 a board release whose owner is gone asks for a replacement owner with its copy and defaults in ${theme}`, async ({ boardFixture: f }, info) => {
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const { card } = await commentedCard(f)
    const panel = f.boardPanel()
    // Release is offered by the board's changes strip once the person has changed something: they save a body edit.
    await panel.locator(`[data-card-id="${card.id}"]`).click()
    await panel.locator('[data-body-preview]').click()
    await panel.getByRole('textbox', { name: 'Description', exact: true }).fill(`Changed for release in ${theme}`)
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Release', exact: true })).toBeVisible()
    const owner = f.page.getByRole('form', { name: 'Choose release owner' })

    await test.step('a normal release shows no owner picker', async () => {
      // Isolated IPC fault injection drives the rare dead-owner branch; backend owner
      // resumability and respawn invariants are covered by nodes/release tests.
      // The stub counts the release it answers, so the check below runs after the answer arrived.
      await f.app.evaluate(({ ipcMain }, surface) => {
        const counter = globalThis as { releasesAnswered?: number }
        counter.releasesAnswered = 0
        ipcMain.removeHandler(`${surface}:op`)
        ipcMain.handle(`${surface}:op`, (_event, request: { operation?: string }) => {
          counter.releasesAnswered = (counter.releasesAnswered ?? 0) + Number(request?.operation === 'release')
          return { ok: true }
        })
      }, 'board')
      await panel.getByRole('button', { name: 'Release', exact: true }).click()
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await expect.poll(() => f.app.evaluate(() => (globalThis as { releasesAnswered?: number }).releasesAnswered)).toBe(1)
      await expect(owner).toHaveCount(0)
    })

    await test.step('with owner-required, Choose release owner explains, is filled in and can be sent', async () => {
      await f.app.evaluate(({ ipcMain }, surface) => {
        ipcMain.removeHandler(`${surface}:op`)
        ipcMain.handle(`${surface}:op`, () => ({ ok: false, code: 'owner-required', message: 'Previous owner unavailable' }))
        ipcMain.removeHandler('team:spawnOptions')
        ipcMain.handle('team:spawnOptions', () => ({ roles: [{ name: 'Researcher', host: 'pi', model: 'test/default' }], models: [{ provider: 'test', id: 'default', label: 'Default model' }], defaultModel: 'test/default' }))
      }, 'board')
      await panel.getByRole('button', { name: 'Release', exact: true }).click()
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(owner).toContainText("This board's previous owner is no longer running")
      await expect(owner.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
      await expect(owner.getByRole('combobox', { name: 'Owner role' })).toHaveValue('Researcher')
      await expect(owner.getByRole('combobox', { name: 'Owner model' })).toHaveValue('test/default')
      await owner.screenshot({ path: info.outputPath(`owner-${theme}.png`) })
    })
  })
}
