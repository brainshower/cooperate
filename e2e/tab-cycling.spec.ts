// Canvas Keyboard Navigation and Window Top Declutter — tab cycling and MRU in the running app — Phase 13 and Window Top Declutter CP2 (REQ-008, REQ-016, REQ-025, REQ-007)
// Test Plans: canvas-keyboard-navigation §4, window-top-declutter §4.2
import { test, expect } from '@playwright/test'
import { settleCamera } from './fixtures/camera'
import { getNodeRect } from './fixtures/electron-app'
import { pressInGuest } from './fixtures/context'
import { focusGuest, launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'

// eslint-disable-next-line playwright/no-skipped-test -- the keyboard navigation plan verifies the native macOS keymap.
test.skip(process.platform !== 'darwin', 'macOS-only verification (Requirements §2)')

let f: SwitcherFixture

test.beforeEach(async () => { f = await launchSwitcherFixture() })

test.afterEach(async () => { if (f) await f.close() })

const activePanel = () => f.page.evaluate(() => window.__cateE2E!.activePanelId())
const mru = () => f.page.evaluate(() => window.__cateE2E!.mru())

test('T-E-022 a window with 3 editor tabs: Cmd+Shift+] ×3 returns to the first and Cmd+Shift+[ goes to the last; the MRU front follows each step', { annotation: { type: 'plan', description: 'canvas-keyboard-navigation' } }, async () => {
  const stacked = await f.editor({ x: 300, y: 120 })
  const first = stacked.panelId
  const second = await f.page.evaluate((id) => window.__cateE2E!.addEditorTab(id), stacked.nodeId)
  const third = await f.page.evaluate((id) => window.__cateE2E!.addEditorTab(id), stacked.nodeId)
  await f.page.evaluate((id) => { const h = window.__cateE2E!; h.resizeNode(id, { width: 600, height: 400 }); h.setZoom(1); h.resetViewport() }, stacked.nodeId)
  await settleCamera(f.page)
  // Click the window, then make the first tab current through the keys from wherever we are.
  const rect = (await getNodeRect(f.page, stacked.nodeId))!
  await f.page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
  const visibleTab = () => f.page.evaluate((id) => window.__cateE2E!.nodes().find((n) => n.id === id)?.panelId, stacked.nodeId)
  const order = [first, second, third]
  await expect.poll(visibleTab).toBe(third)
  await expect.poll(activePanel).toBe(third)
  await f.page.keyboard.press('Meta+Shift+]')
  await expect.poll(visibleTab).toBe(first)
  await expect.poll(activePanel).toBe(first)
  for (let i = 1; i <= 3; i += 1) {
    await f.page.keyboard.press('Meta+Shift+]')
    const expected = order[i % 3]
    await expect.poll(visibleTab, { timeout: 5_000 }).toBe(expected)
    await expect.poll(activePanel, { timeout: 5_000 }).toBe(expected)
    await expect.poll(async () => (await mru())[0]).toBe(`p:${expected}`)
  }
  // Three steps forward returned to where we started; one back goes to the previous tab.
  expect(await visibleTab()).toBe(first)
  await f.page.keyboard.press('Meta+Shift+[')
  const back = third
  await expect.poll(visibleTab, { timeout: 5_000 }).toBe(back)
  await expect.poll(activePanel, { timeout: 5_000 }).toBe(back)
  await expect.poll(async () => (await mru())[0]).toBe(`p:${back}`)
})

test('T-E-023 guest keyboard shortcuts switch browser window tabs and navigate Back within a tab', { annotation: { type: 'plan', description: 'canvas-keyboard-navigation' } }, async () => {
  const url = f.pageUrl('one')
  const secondUrl = f.pageUrl('two')
  const browser = await f.browser(url, { x: 300, y: 120 })
  await f.page.evaluate(id => { const h = window.__cateE2E!; h.resizeNode(id, { width: 700, height: 500 }); h.setZoom(1); h.resetViewport() }, browser.nodeId)
  const second = await f.page.evaluate(({ id, url }) => window.__cateE2E!.browserNewTab(id, url), { id: browser.panelId, url: secondUrl })
  const third = await f.page.evaluate(({ id, url }) => window.__cateE2E!.browserNewTab(id, url), { id: browser.panelId, url: f.pageUrl('three') })
  expect(second && third).toBeTruthy()
  const node = f.page.locator(`[data-node-id="${browser.nodeId}"]`)
  await expect(node.locator('[data-tab-panel-id]')).toHaveCount(3)
  const address = node.locator('[data-browser-toolbar]').getByRole('textbox')
  await node.locator(`[data-dock-panel-id="${browser.panelId}"]`).click()
  const nextInHistory = f.pageUrl('one-b')
  await address.fill(nextInHistory)
  await address.press('Enter')
  await focusGuest(f, nextInHistory, browser.panelId)

  await test.step('Next Tab and Previous Tab move between window tabs', async () => {
    expect(await pressInGuest(f.app, nextInHistory, { key: ']', modifiers: ['meta', 'shift'] })).toBe(true)
    await expect(address).toHaveValue(secondUrl)
    await expect.poll(activePanel).toBe(second)
    await expect.poll(async () => (await mru())[0]).toBe(`p:${second}`)
    await focusGuest(f, secondUrl, second!)
    expect(await pressInGuest(f.app, secondUrl, { key: '[', modifiers: ['meta', 'shift'] })).toBe(true)
    await expect(address).toHaveValue(nextInHistory)
  })

  await test.step('Back navigates in the same browser tab', async () => {
    await focusGuest(f, nextInHistory, browser.panelId)
    expect(await pressInGuest(f.app, nextInHistory, { key: '[', modifiers: ['meta'] })).toBe(true)
    await expect(address).toHaveValue(url)
    await expect(node.locator('[data-tab-panel-id]')).toHaveCount(3)
  })
})

test('T-E-007 Next and Previous Tab switch between the visible window pills',
  { annotation: { type: 'plan', description: 'window-top-declutter' } },
  async () => {
    const editor = await f.editor({ x: 110, y: 140 })
    await f.page.evaluate(id => { const h = window.__cateE2E!; h.focusPanel(id); h.setZoom(1); h.resetViewport() }, editor.panelId)
    const node = f.page.locator(`[data-node-id="${editor.nodeId}"]`)
    await expect(node.locator('[data-window-title]')).toBeVisible()

    await node.locator('[data-window-button]').first().click()
    const pills = node.locator('[data-tab-panel-id]')
    await expect(pills).toHaveCount(2)
    const firstBody = node.locator(`[data-panel-host="${editor.panelId}"]`)
    await expect(firstBody).toHaveCount(0)

    await f.page.keyboard.press('Meta+Shift+]')
    await expect(firstBody).toBeVisible()
    await f.page.keyboard.press('Meta+Shift+[')
    await expect(firstBody).toHaveCount(0)
  },
)
