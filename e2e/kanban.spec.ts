// Kanban board — a board driven from real terminals and the panel: the template, card drag and Done, comments, private-board permissions, join requests, relocation, card archive and delete, a detached board, the column composer and search reveal — Phase 5.1 (REQ-006, REQ-008, REQ-010–REQ-014, REQ-016, REQ-018–REQ-021, REQ-023), Phase 5B.1 (REQ-024, REQ-036), Phase 15d (REQ-043)
// Test Plans: phase-5-multi-agent-research §4.1, map-panel §4.1.8, §4.1.16, panel-consistency §4.6.14
// One app per test (launchBoardFixture in beforeEach, closed in afterEach) with the actor
// terminal "Board Owner"; other actors are extra terminals. Agent work is real `cooperate` CLI runs.
// The search-reveal tests are T-E-5B.1.15 (REQ-024 AC 10), one per layout; T-E-5B.1.02 in
// board-search.spec.ts is the plan's single-result reveal.

import { panelTitle } from './fixtures/window-tabs'
import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launchBoardFixture, readBoardFolder, boardFailure, type BoardFixture } from './fixtures/board'
import { runCate } from './fixtures/workspace-cli-terminal'

let f: BoardFixture

// Cleared first so a failed launch is not followed by closing the previous app again.
test.beforeEach(async () => { f = undefined as unknown as BoardFixture; f = await launchBoardFixture() })

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  if (f && info.status !== info.expectedStatus && !f.page.isClosed()) await f.page.screenshot({ path: info.outputPath('board-failure.png') }).then(() => info.attach('board-failure', { path: info.outputPath('board-failure.png'), contentType: 'image/png' })).catch(() => undefined)
  if (f) await f.close()
})

const panel = () => f.boardPanel()
const title = () => panelTitle(panel())
const column = (name: string) => panel().getByRole('region', { name, exact: true })
const face = (title: string) => panel().getByRole('button', { name: title, exact: true })
const details = () => f.page.getByRole('complementary', { name: 'Card details' })

// These are real CLI + renderer + disk cases. Board file assertions parse YAML
// independently of the production card parser, and every write uses the UI or CLI,
// except the search tests, which seed and archive cards through the renderer's board
// IPC (`electronAPI.boardOp`, the human's own channel) to keep the setup short.
test('T-E-5.1.02 terminal template creates a scratch board panel with actor identity and a visible card', async () => {
  const board = await f.create('Plan', ['--template', 'todo']); await f.showPanel()
  await expect(column('To-do')).toBeVisible(); await expect(column('Done')).toBeVisible()
  await expect(title().locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Board Owner'); await expect(title()).not.toContainText('scratch')
  // The scratch warning moved from the header to the settings sheet's Storage line (Panel Consistency REQ-021 AC6).
  await title().getByRole('button', { name: 'Board settings', exact: true }).click(); await expect(panel().locator('[data-settings-sheet]')).toContainText('Scratch · not in git')
  await panel().getByRole('button', { name: 'Close board settings', exact: true }).click(); await expect(panel().locator('[data-settings-sheet]')).toBeHidden()
  const folder = path.join(f.workspace, '.cooperate/boards/plan'); expect(existsSync(path.join(folder, 'board.yaml'))).toBe(true)
  expect(readBoardFolder(folder).board).toMatchObject({ owner: f.actor.id, created_by: f.actor.id, id: board.id })
  await f.add('Plan', 'Read X'); await expect(face('Read X')).toBeVisible()
  await expect(face('Read X')).toHaveText('Read X')
  expect(await runCate(f.page, f.terminal, 'board', 'show', 'Plan')).toContain('Read X')
  await panel().screenshot({ path: test.info().outputPath('board-template.png') })
  await test.info().attach('board-template', { path: test.info().outputPath('board-template.png'), contentType: 'image/png' })
})

test('T-E-5.1.03 dragging reorders only one file and moving to Done freezes the dimmed card', async () => {
  // The renderer's clock is Playwright's, installed before the board panel mounts, so the panel's
  // 30 s elapsed tick is fake and fastForward moves it. Time still flows normally until then.
  await f.page.clock.install()
  // Control is assigned, so its clock starts in To-do and keeps ticking: it proves the tick ran.
  const board = await f.create(); const a = await f.add('Plan', 'First', ['--assign', f.actor.id]); await f.add('Plan', 'Second'); const c = await f.add('Plan', 'Third'); await f.add('Plan', 'Control', ['--assign', f.actor.id]); await f.showPanel()
  const folder = path.join(f.workspace, board.path); const before = readBoardFolder(folder)

  await test.step('Drag Third above First and verify only its file changed', async () => {
    await face('Third').dragTo(face('First'), { targetPosition: { x: 30, y: 2 } })
    await expect.poll(() => readBoardFolder(folder).history.filter(event => event.action === 'card-reordered').length).toBe(1)
    const reordered = readBoardFolder(folder); const changed = reordered.cards.find(card => card.fields.id === c.id)!
    expect(changed.fields.order < a.order).toBe(true); expect(changed.filename).not.toBe(before.cards.find(card => card.fields.id === c.id)!.filename)
    for (const card of before.cards.filter(card => card.fields.id !== c.id)) expect(reordered.cards.find(next => next.fields.id === card.fields.id)!.mtimeMs).toBe(card.mtimeMs)
  })

  await test.step('Move First into Done', async () => {
    // The empty column removes its add-card outline on drag start. Travel across
    // the board and wait for Done to show its drop position before releasing.
    await face('First').hover()
    const done = column('Done')
    const outline = done.getByRole('button', { name: 'Add a card to Done', exact: true })
    await expect(outline).toBeVisible()
    const box = await done.boundingBox()
    expect(box).not.toBeNull()
    await f.page.mouse.down()
    try {
      await f.page.mouse.move(box!.x - 80, box!.y + 80, { steps: 6 })
      await expect(outline).toBeHidden()
      await f.page.mouse.move(box!.x + 80, box!.y + 80, { steps: 4 })
      // BoardView renders this line only when the column accepts dragover.
      await expect(done.locator('[data-insert-line]')).toBeVisible()
    } finally {
      await f.page.mouse.up()
    }
    await expect(done.getByRole('button', { name: 'First', exact: true })).toBeVisible()
    await expect.poll(() => readBoardFolder(folder).cards.find(card => card.fields.id === a.id)?.fields.status).toBe('done')
    await expect(face('First')).toHaveCSS('opacity', '0.62')
  })

  await test.step('Advance two minutes and compare Done with the running control', async () => {
    const elapsed = (title: string) => face(title).getByLabel('Elapsed', { exact: true })
    await expect(elapsed('First')).toBeVisible(); await expect(elapsed('Control')).toHaveText(/^\d+m$/)
    const minutes = async (title: string) => Number.parseInt(await elapsed(title).innerText(), 10)
    const frozen = await elapsed('First').innerText(); const ticking = await minutes('Control')
    await f.page.clock.fastForward('02:00')
    // Two minutes on: the ticking card gains at least two, the Done card reads what it read.
    await expect.poll(() => minutes('Control')).toBeGreaterThanOrEqual(ticking + 2)
    await expect(elapsed('First')).toHaveText(frozen)
    expect(readBoardFolder(folder).history.filter(event => event.action === 'card-moved')).toHaveLength(1)
  })
})

test('T-E-5.1.04 composer and docked details append a human comment and update the thread marker', async () => {
  const board = await f.create(); await f.showPanel()
  // Board Inline Add REQ-004: an empty column's card outline opens the composer.
  await panel().getByRole('button', { name: 'Add a card to To-do', exact: true }).click()
  const composer = panel().getByRole('textbox', { name: 'New card in To-do', exact: true }); await composer.fill('Human composed'); await composer.press('Enter')
  await expect(face('Human composed')).toBeVisible(); await face('Human composed').click(); await expect(details()).toBeVisible()
  await expect(details().getByLabel('Assignee', { exact: true })).toHaveText('Assign…')
  await details().getByRole('textbox', { name: 'Comment', exact: true }).fill('A useful note from the human')
  const post = details().getByRole('button', { name: 'Post', exact: true })
  await expect(post).toBeEnabled(); await post.click()
  const folder = path.join(f.workspace, board.path)
  await expect.poll(() => readBoardFolder(folder).history.filter(event => event.action === 'comment-added').length).toBe(1)
  const card = readBoardFolder(folder).cards[0]; expect(card.text).toMatch(/### [^\n]+ — human:[^\n]+\nA useful note from the human/)
  // REQ-028/054 supersede the storage line and numerical comment count.
  await expect(details()).not.toContainText(card.filename); await expect(details()).not.toContainText(card.fields.id)
  // REQ-053: a locally written conversation remains pending until release.
  const thread = face('Human composed').locator('[data-thread-marker]')
  await expect(thread).toBeVisible(); await expect(thread).toHaveAttribute('aria-label', 'Unread comments')
  await expect(face('Human composed')).toHaveAttribute('data-handoff-accent', 'true')
  const bounds = await details().boundingBox(); const boardBounds = await panel().boundingBox(); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(boardBounds!.x + boardBounds!.width + 1)
})

test('T-E-5.1.05 private-board permissions hold for owner, participant and an uninvited third actor', async () => {
  const b = await f.terminalActor('Participant B'); const c = await f.terminalActor('Reader C'); await f.create()
  await runCate(f.page, f.terminal, 'board', 'invite', 'Plan', b.actor.id)
  const owned = await f.add('Plan', 'Owner card', ['--assign', f.actor.id]); const unassigned = await f.add('Plan', 'Unassigned')
  await boardFailure(f, b.terminal, 'owner-only', 'assign', owned.id, b.actor.id)
  await boardFailure(f, b.terminal, 'not-card-holder', 'move', owned.id, 'Done')
  const next = JSON.parse(await runCate(f.page, b.terminal, 'board', 'next', 'Plan', '--json')) as { card: { id: string } }; expect(next.card.id).toBe(unassigned.id)
  await runCate(f.page, b.terminal, 'board', 'move', next.card.id, 'Done')
  await boardFailure(f, c.terminal, 'not-participant', 'show', 'Plan'); await boardFailure(f, c.terminal, 'not-participant', 'next', 'Plan')
})

test('T-E-5.1.06 join narrative renders in Needs Input and human accept/decline persist participation history', { annotation: { type: 'covers', description: 'T-E-039' } }, async () => {
  const c = await f.terminalActor('Reader C'); const board = await f.create('Plan', ['--visibility', 'workspace'])
  const narrative = 'assigned by the human in chat'
  const join = JSON.parse(await runCate(f.page, c.terminal, 'board', 'join', 'Plan', '--narrative', narrative, '--json')) as { interruptId: string }
  const row = f.page.getByRole('region', { name: 'Needs Input', exact: true }).locator(`[data-interrupt-id="${join.interruptId}"]`)
  await expect(row).toContainText('Reader C asks to join board Plan'); await expect(row).toContainText(narrative)
  await row.getByRole('button', { name: /Reveal/ }).click()
  const form = f.page.getByRole('dialog').filter({ hasText: narrative }); await expect(form).toHaveAttribute('data-question-slideout', /.+/); await expect(f.page.locator('[data-participation-request]')).toHaveCount(0); await form.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(row).toHaveCount(0); await runCate(f.page, c.terminal, 'board', 'add', 'Plan', 'Joined successfully')
  const folder = path.join(f.workspace, board.path); expect(readBoardFolder(folder).history).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'participant-added', actor: c.actor.id, via: 'join-accepted' })]))
  await runCate(f.page, f.terminal, 'board', 'remove', 'Plan', c.actor.id)
  const declined = JSON.parse(await runCate(f.page, c.terminal, 'board', 'join', 'Plan', '--narrative', 'Another attempt', '--json')) as { interruptId: string }
  const declineRow = f.page.locator(`[data-interrupt-id="${declined.interruptId}"]`); await declineRow.getByRole('button', { name: /Reveal/ }).click()
  await f.page.getByRole('dialog').filter({ hasText: 'Another attempt' }).getByRole('button', { name: 'Decline', exact: true }).click()
  await expect.poll(() => readBoardFolder(folder).history.some(event => event.action === 'participant-request-declined' && event.interrupt === declined.interruptId)).toBe(true)
})

test('T-E-5.1.07 relocation moves history, publishes project visibility and preserves the write gate', async () => {
  const b = await f.terminalActor('Reader B'); const board = await f.create(); await f.add('Plan', 'Read this'); await f.showPanel()
  const oldFolder = path.join(f.workspace, board.path); const historyCount = readBoardFolder(oldFolder).history.length
  const output = await runCate(f.page, f.terminal, 'board', 'relocate', 'Plan', 'docs/plans/plan')
  expect(output).toContain('project-tree'); expect(output).toContain('visible to every agent')
  const folder = path.join(f.workspace, 'docs/plans/plan'); expect(existsSync(oldFolder)).toBe(false); expect(readBoardFolder(folder).history).toHaveLength(historyCount + 1)
  await title().getByRole('button', { name: 'Board settings', exact: true }).click(); await expect(panel().locator('[data-settings-sheet]')).toContainText('docs/plans/plan'); await title().locator('[data-owner-dot]').click(); await expect(f.page.getByRole('dialog', { name: 'Owner card' })).toContainText('Workspace'); await title().locator('[data-owner-dot]').click()
  expect(await runCate(f.page, b.terminal, 'board', 'show', 'Plan')).toContain('Read this'); await boardFailure(f, b.terminal, 'not-participant', 'add', 'Plan', 'No write access')
  mkdirSync(path.join(f.workspace, 'occupied')); writeFileSync(path.join(f.workspace, 'occupied/file.txt'), 'keep')
  await boardFailure(f, f.terminal, 'folder-not-empty', 'relocate', 'Plan', 'occupied')
})

test('T-E-5.1.08 context archive, drag restore and confirmed human deletion preserve history', async () => {
  const board = await f.create(); const card = await f.add('Plan', 'Archive me'); await f.showPanel()
  await face('Archive me').click({ button: 'right' }); await f.page.getByRole('menu').getByRole('menuitem', { name: 'Archive', exact: true }).click()
  await expect(face('Archive me')).toHaveCount(0); await title().getByRole('button', { name: 'Archived', exact: true }).click(); await expect(column('Archived').getByRole('button', { name: 'Archive me', exact: true })).toBeVisible()
  // Nothing can be added to Archived (Board Inline Add REQ-006 AC 2), while To-do has its card outline.
  await expect(column('Archived').getByRole('button', { name: /^Add a card/ })).toHaveCount(0); await expect(column('To-do').getByRole('button', { name: 'Add a card to To-do', exact: true })).toBeVisible()
  await face('Archive me').dragTo(column('To-do'), { targetPosition: { x: 80, y: 80 } }); await expect(column('To-do').getByRole('button', { name: 'Archive me', exact: true })).toBeVisible()
  await face('Archive me').click({ button: 'right' }); await f.page.getByRole('menu').getByRole('menuitem', { name: 'Archive', exact: true }).click()
  await boardFailure(f, f.terminal, 'human-only', 'delete', card.id)
  await face('Archive me').click({ button: 'right' }); const dialog = f.page.waitForEvent('dialog'); const deleting = f.page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click(); const confirmation = await dialog
  expect(confirmation.message()).toContain('Delete this card permanently'); await confirmation.accept(); await deleting
  const folder = path.join(f.workspace, board.path); await expect.poll(() => readBoardFolder(folder).cards.length).toBe(0); await expect.poll(() => readBoardFolder(folder).history.map(event => event.action)).toEqual(expect.arrayContaining(['card-archived', 'card-restored', 'card-deleted']))
})

test('T-E-5.1.09 detached board details update within a second after a real terminal comment', async () => {
  await f.create(); const card = await f.add('Plan', 'Detached card'); const { panelId } = await f.showPanel()
  const existing = new Set(f.app.windows()); expect(await f.page.evaluate(id => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  await expect.poll(() => f.app.windows().some(page => !existing.has(page) && page.url().includes('type=dock')), { timeout: 15_000 }).toBe(true)
  const detached = f.app.windows().find(page => !existing.has(page) && page.url().includes('type=dock'))!; await detached.waitForFunction(() => window.__cateE2E?.ready === true)
  const detachedPanel = detached.getByRole('region', { name: 'Board', exact: true }); await expect(detachedPanel).toBeVisible(); await detachedPanel.getByRole('button', { name: 'Detached card', exact: true }).click()
  const detail = detached.getByRole('complementary', { name: 'Card details' }); await expect(detail).toBeVisible()
  const bounds = await detail.boundingBox(); const boardBounds = await detachedPanel.boundingBox(); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(boardBounds!.x + boardBounds!.width + 1)
  await runCate(f.page, f.terminal, 'board', 'comment', card.id, 'Comment from the owner terminal')
  await expect(detail).toContainText('Comment from the owner terminal', { timeout: 1000 })
  await detachedPanel.screenshot({ path: test.info().outputPath('detached-board-details.png') })
  await test.info().attach('detached-board-details', { path: test.info().outputPath('detached-board-details.png'), contentType: 'image/png' })
})

test('T-E-5B.1.08 the composer adds three cards without reopening', async () => {
  const board = await f.create(); await f.showPanel()
  await panel().getByRole('button', { name: 'Add a card to To-do', exact: true }).click()
  const composer = panel().getByRole('textbox', { name: 'New card in To-do', exact: true })
  for (const title of ['One', 'Two', 'Three']) {
    await composer.fill(title); await composer.press('Enter')
    await expect(face(title)).toBeVisible(); await expect(composer).toBeVisible(); await expect(composer).toHaveValue('')
  }
  await composer.press('Escape'); await expect(composer).toHaveCount(0)
  expect(readBoardFolder(path.join(f.workspace, board.path)).cards.map(card => card.fields.title).sort()).toEqual(['One', 'Three', 'Two'])
})

for (const layout of ['Columns', 'Swimlanes']) {
  test(`T-E-5B.1.15 a board search result reveals an offscreen card on both axes and returns focus to the board in ${layout}`, async () => {
    // Arrange: seven columns, the destination last in the last one, the board scrolled to the origin.
    const board = await f.create()
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.windowPanelRoutes()[0].workspaceId)
    await f.page.evaluate(async ({ workspaceId, board }) => {
      for (let index = 0; index < 4; index++) await window.electronAPI.boardOp({ workspaceId, operation: 'columnAdd', args: { board, name: `Extra ${index}` } })
      for (let index = 0; index < 18; index++) await window.electronAPI.boardOp({ workspaceId, operation: 'add', args: { board, column: 'Extra 3', title: index === 17 ? 'Search destination' : `Filler ${index}`, position: 'bottom' } })
    }, { workspaceId, board: board.id })
    await f.showPanel()
    // Columns is the default layout; choosing it again is a no-op, so both layouts take the same path.
    await title().getByRole('button', { name: layout, exact: true }).click()
    await expect(title().getByRole('button', { name: layout, exact: true })).toHaveAttribute('aria-pressed', 'true')
    const scroll = panel().locator('[data-board-scroll]')
    const target = face('Search destination')
    const state = () => target.evaluate(element => {
      const container = element.closest('[data-board-scroll]') as HTMLElement
      const card = element.getBoundingClientRect(), viewport = container.getBoundingClientRect()
      return { selected: element.getAttribute('data-selected'), scrollLeft: container.scrollLeft, scrollTop: container.scrollTop,
        focused: document.activeElement?.getAttribute('aria-label'),
        intersects: card.bottom > viewport.top && card.top < viewport.bottom && card.right > viewport.left && card.left < viewport.right }
    })
    const searchDestination = async () => {
      await title().getByRole('button', { name: 'Search cards', exact: true }).click()
      const input = f.page.getByRole('textbox', { name: 'Search cards', exact: true })
      await input.fill('Search destination')
      return input
    }
    const result = () => f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option').filter({ hasText: 'Search destination' })
    await scroll.evaluate(element => { element.scrollLeft = 0; element.scrollTop = 0 })
    expect((await state()).intersects).toBe(false)
    const before = await state()

    await test.step('choosing the result scrolls both axes to the card, selects it and focuses the board', async () => {
      await searchDestination(); await result().click()
      await test.info().attach('search-navigation-state', { body: JSON.stringify({ before, after: await state() }, null, 2), contentType: 'application/json' })
      await expect.poll(state).toMatchObject({ selected: 'true', focused: 'Board', intersects: true })
      expect((await state()).scrollLeft).toBeGreaterThan(0)
      expect((await state()).scrollTop).toBeGreaterThan(0)
      await expect(f.page.getByRole('listbox', { name: 'Search results' })).toHaveCount(0)
    })

    await test.step('Enter on the same result reveals it again after the board is scrolled away', async () => {
      await scroll.evaluate(element => { element.scrollLeft = 0; element.scrollTop = 0 })
      expect((await state()).intersects).toBe(false)
      await (await searchDestination()).press('Enter')
      await expect.poll(state).toMatchObject({ selected: 'true', focused: 'Board', intersects: true })
    })

    await test.step('choosing a result closes the open card details', async () => {
      await panel().press('Enter')
      await expect(details()).toBeVisible()
      await searchDestination(); await result().click()
      await expect(details()).toHaveCount(0)
      await expect.poll(state).toMatchObject({ selected: 'true', focused: 'Board', intersects: true })
    })

    await test.step('an archived result is revealed after Show', async () => {
      const cardId = await target.getAttribute('data-card-id')
      await f.page.evaluate(({ workspaceId, card }) => window.electronAPI.boardOp({ workspaceId, operation: 'archive', args: { card } }), { workspaceId, card: cardId! })
      await expect(target).toHaveCount(0)
      await searchDestination()
      await f.page.getByRole('listbox').getByRole('button', { name: 'Show', exact: true }).click()
      await result().click()
      await expect.poll(state).toMatchObject({ selected: 'true', focused: 'Board', intersects: true })
    })
  })
}
