// Window Top Declutter — browser page navigation, saved tabs and CLI control — Phase Window Top Declutter (REQ-016, REQ-017, REQ-018)
// Test Plan: window-top-declutter §4.4.3, §4.4.4, §4.4.5
// One isolated app per test with local guest pages and a real terminal for the CLI case.
import { expect, test } from '@playwright/test'
import { addSiblingWindowTab, launchSavedWindow, windowStack, windowTab } from './fixtures/window-tabs'
import { clickVisibleGuest, launchSwitcherFixture } from './fixtures/switcher-app'
import { launchBoardFixture } from './fixtures/board'
import { runCate } from './fixtures/workspace-cli-terminal'

let running: { close(): Promise<void> } | undefined

test.afterEach(async () => { await running?.close(); running = undefined })

test('T-E-020 New Browser opens a window tab, links stay within it, and close returns to the first page', async () => {
  const f = await launchSwitcherFixture()
  running = f
  const original = f.pageUrl('Original')
  const first = await f.browser(original, { x: 300, y: 120 })
  const stack = windowStack(f.page, first.panelId)
  const secondId = await addSiblingWindowTab(f.page, first.panelId, 'New Browser')
  const second = f.page.locator(`[data-panel-host="${secondId}"]`)

  await test.step('follow a link inside the second tab', async () => {
    await expect(second.getByText('Browse', { exact: true })).toBeVisible()
    const from = f.pageUrl('Second', 'Linked')
    await second.locator('[data-browser-toolbar]').getByRole('textbox').fill(from)
    await second.locator('[data-browser-toolbar]').getByRole('textbox').press('Enter')
    await clickVisibleGuest(f, from)
    await expect(second.locator('[data-browser-toolbar]').getByRole('textbox')).toHaveValue(f.pageUrl('Linked'))
    await expect(stack.locator('[data-tab-panel-id]')).toHaveCount(2)
  })

  await test.step('close the second tab and return to the first page', async () => {
    await windowTab(f.page, secondId).locator('[data-tab-close]').click()
    await expect(windowTab(f.page, secondId)).toHaveCount(0)
    await expect(windowStack(f.page, first.panelId).locator('[data-browser-toolbar]').getByRole('textbox')).toHaveValue(original)
  })
})

test('T-E-021 a saved browser window restores pages in displayed order and keeps its selection', async () => {
  const makePage = (name: string) => ({ id: name, title: name, url: `data:text/html,<title>${name}</title>` })
  const selected = makePage('Selected')
  const id = 'legacy-browser'
  const f = await launchSavedWindow(id, {
    type: 'browser', title: 'Saved browser', activeTabId: selected.id,
    tabs: [makePage('First'), { ...makePage('Pinned'), pinned: true }, selected],
  })
  running = f
  const stack = windowStack(f.page, id)
  const tabs = stack.locator('[data-tab-panel-id]')
  await expect(tabs).toHaveCount(3)
  await expect(tabs).toHaveText(['Pinned', 'First', 'Selected'])
  await expect(stack.locator('[data-browser-toolbar]:visible').getByRole('textbox')).toHaveValue(selected.url)
})

test('T-E-022 the CLI opens, lists, selects and closes browser tabs in one window', async () => {
  const f = await launchBoardFixture()
  running = f
  const original = 'data:text/html,<title>Original</title>'
  const opened = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', original, '--json')) as { panelId: string }
  const stack = windowStack(f.page, opened.panelId)
  let sibling = ''

  await test.step('new-tab returns a second panel in the browser window', async () => {
    const result = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'new-tab', '--panel', opened.panelId, '--json')) as { panelId: string }
    sibling = result.panelId
    expect(sibling).not.toBe(opened.panelId)
    await expect(stack.locator('[data-tab-panel-id]')).toHaveCount(2)
    const report = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'tabs', '--panel', opened.panelId, '--json'))
    expect(report.tabs).toEqual([
      expect.objectContaining({ id: opened.panelId, url: original, active: false }),
      expect.objectContaining({ id: sibling, active: true }),
    ])
  })

  await test.step('select the first tab by its prefix and close the second', async () => {
    await runCate(f.page, f.terminal, 'browser', 'select-tab', opened.panelId.slice(0, 8), '--panel', opened.panelId)
    await expect(stack.locator('[data-browser-toolbar]:visible').getByRole('textbox')).toHaveValue(original)
    await runCate(f.page, f.terminal, 'browser', 'close-tab', sibling, '--panel', opened.panelId)
    await expect(windowTab(f.page, sibling)).toHaveCount(0)
    await expect(windowTab(f.page, opened.panelId)).toBeVisible()
  })

  await test.step('close the last tab and its window', async () => {
    await runCate(f.page, f.terminal, 'browser', 'close-tab', opened.panelId, '--panel', opened.panelId)
    await expect(stack).toHaveCount(0)
  })
})
