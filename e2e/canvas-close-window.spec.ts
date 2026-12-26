// NO-TRACE: Regression for Close Window targeting a background canvas or the wrong split pane, and keyboard routing from a browser page.
import { test, expect, type Page } from '@playwright/test'
import { focusGuest, launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'
import { pressInGuest } from './fixtures/context'

const primaryModifier = process.platform === 'darwin' ? 'meta' : 'control'
let fixture: SwitcherFixture
let page: Page

test.beforeEach(async () => {
  fixture = await launchSwitcherFixture()
  page = fixture.page
})

test.afterEach(async () => { await fixture.close() })

test('AUX-close-canvas Close Window keeps the next document on the second canvas', {
  annotation: [
    { type: 'requirement', description: 'REQ-CloseCanvasWindow: When a document on a second canvas has keyboard focus, the app shall close that document.' },
    { type: 'requirement', description: 'REQ-CloseCanvasWindow: When the last document closes, the app shall open the next document on that same canvas.' },
  ],
}, async () => {
  await expect(page.getByTestId('empty-canvas-cards')).toBeVisible()
  const first = await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
  await page.evaluate(() => window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).not.toBe(first)
  await page.evaluate(() => window.__cateE2E!.createEditor({ x: 100, y: 100 }))
  const editor = page.getByTestId('editor-source')
  const second = await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())

  await test.step('Close from inside the second canvas document', async () => {
    await editor.click()
    await page.keyboard.press('ControlOrMeta+w')
    await expect(editor).toHaveCount(0)
    await expect(page.getByTestId('empty-canvas-cards')).toBeVisible()
  })

  await test.step('Open another document without clicking the canvas', async () => {
    await page.keyboard.press('ControlOrMeta+Shift+e')
    await expect(editor).toBeVisible()
    expect(await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).toBe(second)
  })
})

test('AUX-close-split Close Window closes the focused right pane and leaves the left browser open', {
  annotation: { type: 'requirement', description: 'REQ-CloseSplitPane: When the right pane has focus, the app shall close only that pane.' },
}, async () => {
  await page.evaluate(() => window.__cateE2E!.createEditor({ x: 80, y: 80 }))
  const editor = page.getByTestId('editor-source')
  await expect(editor).toBeVisible()
  const browser = await page.evaluate(() => {
    const api = window.__cateE2E!
    return api.splitNodeWithBrowser(api.nodes()[0].id, 'about:blank', 'left')
  })
  const left = page.getByTestId('panel-host-' + browser)
  await expect(left).toBeVisible()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+w')
  await expect(editor).toHaveCount(0)
  await expect(left).toBeVisible()
})

test('AUX-close-guest Close Window reaches the canvas from inside a browser page', {
  annotation: { type: 'requirement', description: 'REQ-CloseGuest: When a browser page has keyboard focus, the app shall close its browser window on the close shortcut.' },
}, async () => {
  const url = fixture.pageUrl('CloseWindow')
  const browser = await fixture.browser(url, { x: 80, y: 80 })
  const host = page.getByTestId('panel-host-' + browser.panelId)
  await expect(host).toBeVisible()
  await focusGuest(fixture, url, browser.panelId)

  expect(await pressInGuest(fixture.app, url, { key: 'w', modifiers: [primaryModifier] })).toBe(true)

  await expect(host).toHaveCount(0)
  await expect(page.getByTestId('empty-canvas-cards')).toBeVisible()
})
