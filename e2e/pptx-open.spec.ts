// PPTX presentations — opening a deck from the file tree — Phase: none, a smaller feature (REQ-013)
// Test Plan: pptx-presentations §4.3.1
// A deck clicked in Files goes to the default app (PowerPoint, Keynote), never to a
// panel. Main is started with CATE_E2E_SHELL_OBSERVE, so it records the open instead of
// launching an app. In a remote workspace (openRemoteDecks: the app's own connect path
// with a runtime daemon of its own) a local app can't open the file, so a notice says so.
// One app per test, closed in afterEach.
import { test, expect } from '@playwright/test'
import path from 'node:path'
import { cleanupPptxApps, launchPptxApp, openRemoteDecks, shellActions } from './fixtures/pptx-app'

test.afterEach(async () => {
  await cleanupPptxApps()
})

test('T-E-007 a deck clicked in Files opens in the default app, not in a panel', async () => {
  const app = await launchPptxApp(['colors.pptx'], { observeShell: true, terminal: false })
  const deck = path.join(app.workspace, 'decks', 'colors.pptx')
  const panelsBefore = await app.page.evaluate(() => window.__cateE2E!.nodes().length)

  // Files: open the decks folder, then click the deck.
  await app.page.evaluate(() => {
    window.__cateE2E!.setSidebarHidden('left', false)
    window.__cateE2E!.openSidebarView('explorer')
  })
  const files = app.page.locator('[data-nav-section-body="files"]')
  await files.locator(`[data-filepath="${app.workspace}/decks"]`).click()
  await files.locator(`[data-filepath="${deck}"]`).click()

  await expect.poll(() => shellActions(app)).toEqual([expect.objectContaining({ action: 'open', path: deck })])
  expect(await app.page.evaluate(file => window.__cateE2E!.panelForFile(file), deck)).toBeNull()
  expect(await app.page.evaluate(() => window.__cateE2E!.nodes().length)).toBe(panelsBefore)
})

test('T-E-008 a deck clicked in Files of a remote workspace shows why it cannot open, and opens nothing', async () => {
  const app = await launchPptxApp([], { observeShell: true, terminal: false })
  const remote = await openRemoteDecks(app, ['colors.pptx'], { terminal: false })
  const panelsBefore = await app.page.evaluate(() => window.__cateE2E!.nodes().length)

  // Files: open the remote workspace's decks folder, then click the deck.
  await app.page.evaluate(() => {
    window.__cateE2E!.setSidebarHidden('left', false)
    window.__cateE2E!.openSidebarView('explorer')
  })
  const files = app.page.locator('[data-nav-section-body="files"]')
  await files.locator(`[data-filepath="${remote.rootPath}/decks"]`).click()
  await files.locator(`[data-filepath="${remote.rootPath}/decks/colors.pptx"]`).click()

  const notice = app.page.getByTestId('transient-notice')
  await expect(notice).toContainText("Can't open colors.pptx")
  await expect(notice).toContainText('Ask the agent to save it as a PDF')
  expect(await shellActions(app)).toEqual([])
  expect(await app.page.evaluate(() => window.__cateE2E!.nodes().length)).toBe(panelsBefore)
})
