// Browser title and tab containment in canvas, dock and detached windows — Phase: none (Window Top Declutter, CP2–CP3) (REQ-005, REQ-006, REQ-009).
// Test Plan: window-top-declutter §4.2–§4.3
// Each case launches an Electron app with real browser guests on offline HTML fixtures.
// The test checks text clipping and hit areas with real window controls, rename and dragging.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { bringNodeIntoView, closeApp, launchApp } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'
import { makeTestTemp } from '../src/test/testTempFolder'

const LONG_TITLE = 'GitHub - KoljaB/RealtimeSTT: A robust, efficient, low-latency speech-to-text library with advanced voice activity detection, wake word activation and instant transcription. '.repeat(4)
const UNBROKEN_TITLE = 'RealtimeSTT'.repeat(100)
let app: ElectronApplication
let page: Page
let fixtureDir: string
let fixturePage: number

test.beforeEach(async () => {
  fixtureDir = makeTestTemp('title-layout-')
  fixturePage = 0
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: path.join(fixtureDir, 'userdata'),
  }))
  await page.evaluate(() => {
    window.__cateE2E!.setActiveLeftSidebarView(null)
    window.__cateE2E!.setZoom(1)
    window.__cateE2E!.resetViewport()
  })
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function titlePage(title: string): string {
  // Each live guest needs its own URL. Rewriting one page.html underneath
  // multiple guests leaves title delivery dependent on Chromium's file cache,
  // which can retain the fallback "Browser" title in a long full-suite run.
  const file = path.join(fixtureDir, `page-${fixturePage++}.html`)
  writeFileSync(file, `<title>${title}</title><main>Local title regression fixture</main>`)
  return pathToFileURL(file).href
}

async function createBrowser(title = LONG_TITLE): Promise<{ panelId: string; nodeId: string; node: Locator }> {
  const panelId = await page.evaluate((url) => window.__cateE2E!.createBrowser({ x: 100, y: 100 }, url), titlePage(title))
  const nodeId = (await page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId))!
  // Leave room for the canvas's own tab bar above the Browser title.
  await page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 900, height: 550 }), nodeId)
  await bringNodeIntoView(page, nodeId, { x: 110, y: 95 })
  const node = page.locator(`[data-node-id="${nodeId}"]`)
  await expect(node.locator(`[data-dock-panel-id="${panelId}"]`)).toHaveText(title.trim())
  return { panelId, nodeId, node }
}

// DOM Range exposes the untruncated glyph bounds. Intersect with clipping
// ancestors to measure where text can actually paint, rather than merely
// asserting the flex item's box (which was already narrow before the fix).
async function expectContainedTitle(tab: Locator): Promise<void> {
  // Retried: layout settles a frame or more after a resize or zoom.
  await expect(async () => {
    const layout = await tab.evaluate((pill) => {
      const title = pill.querySelector<HTMLElement>(':scope > span.truncate, :scope > span.contents > span.truncate, :scope > input')!
      const range = document.createRange()
      range.selectNodeContents(title)
      let paintedRight = range.getBoundingClientRect().right
      const header = pill.closest('.dock-tab-bar')!
      for (let ancestor: Element | null = title; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor)
        if (['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX)) {
          paintedRight = Math.min(paintedRight, ancestor.getBoundingClientRect().right)
        }
        if (ancestor === header) break
      }
      const titleRight = title.getBoundingClientRect().right
      const closeLeft = pill.querySelector('[data-tab-close]')?.getBoundingClientRect().left ?? pill.getBoundingClientRect().right
      const tabAreaRight = pill.parentElement!.getBoundingClientRect().right
      const firstControlLeft = header.querySelector('[data-title-window-buttons] button')!.getBoundingClientRect().left
      const controls = [...header.querySelectorAll<HTMLElement>('[data-title-window-buttons] button')].map((button) => {
        const r = button.getBoundingClientRect()
        // The existing corner resize band overlaps the top of the close button.
        // Check the lower half to isolate title interference from resize chrome.
        const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 2)
        return {
          label: button.getAttribute('aria-label'),
          width: parseFloat(getComputedStyle(button).width),
          // Canvas mini-dock controls stay compact even though Phase 9.1
          // gives their tabs the shared padded C5 treatment.
          expectedWidth: button.hasAttribute('data-grab-button') ? 18 : header.closest('[data-node-id]') ? 22 : 24,
          // Canvas controls intentionally hide and become inert on unfocused nodes.
          active: button.closest('[data-node-id]')?.getAttribute('data-node-active') !== 'false',
          clear: !!hit && button.contains(hit),
        }
      })
      return { paintedRight, titleRight, closeLeft, tabAreaRight, firstControlLeft, controls }
    })
    expect(layout.paintedRight, 'title glyphs must be clipped inside their allocated area').toBeLessThanOrEqual(layout.titleRight + 1)
    expect(layout.titleRight, 'title must end before its close affordance').toBeLessThanOrEqual(layout.closeLeft + 1)
    expect(layout.tabAreaRight, 'tab area must end before right-hand controls').toBeLessThanOrEqual(layout.firstControlLeft + 1)
    for (const control of layout.controls) {
      expect(control.width, `${control.label} retains its width`).toBeCloseTo(control.expectedWidth)
      if (control.active) expect(control.clear, `${control.label} receives pointer events`).toBe(true)
    }
  }).toPass({ timeout: 5_000 })
}

async function expectTitleFits(tab: Locator, fits: boolean): Promise<void> {
  await expect.poll(() => tab.evaluate((pill) => {
    const title = pill.querySelector<HTMLElement>(':scope > span.truncate, :scope > span.contents > span.truncate, :scope > input')!
    const segments = [...title.children] as HTMLElement[]
    return [title, ...segments].every((element) => element.scrollWidth <= element.clientWidth + 1)
  }), { message: fits ? 'full title is visible' : 'title is truncated to fit' }).toBe(fits)
}

test('AUX-browser-title-resize titles use available width and restore their full text after resizing and detaching', async () => {
  const { panelId, node } = await createBrowser('System-1/2 Hybrid Architecture Research')
  const tab = node.locator(`[data-dock-panel-id="${panelId}"]`)
  await tab.click()
  for (const width of [900, 300, 900]) {
    await node.evaluate((element, value) => { element.style.width = `${value}px` }, width)
    await expectTitleFits(tab, width === 900)
    await expectContainedTitle(tab)
  }
  const layout = await tab.evaluate((pill) => ({
    width: pill.getBoundingClientRect().width,
    available: pill.parentElement!.getBoundingClientRect().width,
  }))
  expect(layout.width).toBeGreaterThan(200)
  expect(layout.width).toBeLessThan(layout.available - 20)

  const newWindow = app.waitForEvent('window')
  expect(await page.evaluate((id) => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  const detached = await newWindow
  const detachedTab = detached.locator(`[data-dock-panel-id="${panelId}"]`)
  await expect(detachedTab).toBeVisible()
  const browserWindow = await app.browserWindow(detached)
  await browserWindow.evaluate((win) => win.setSize(900, 500))
  await expectTitleFits(detachedTab, true)
  await expectContainedTitle(detachedTab)
})

test('AUX-browser-tab-width multiple titles expand when space allows and shrink together when crowded', async () => {
  const { panelId, node } = await createBrowser('System-1/2 Hybrid Architecture Research')
  await node.locator(`[data-dock-panel-id="${panelId}"]`).click()
  await node.getByRole('button', { name: 'New Browser', exact: true }).click()
  const secondId = (await node.locator('[data-dock-panel-id]').last().getAttribute('data-dock-panel-id'))!
  const secondTab = node.locator(`[data-dock-panel-id="${secondId}"]`)
  const title = 'Cate Skills Review and Implementation Notes'
  await page.evaluate(({ id, url }) => window.__cateE2E!.navigateBrowser(id, url), { id: secondId, url: titlePage(title) })
  await expect(secondTab).toHaveText(title)
  for (const width of [900, 400, 900]) {
    await node.evaluate((element, value) => { element.style.width = `${value}px` }, width)
    for (const tab of await node.locator('[data-dock-panel-id]').all()) {
      await expectTitleFits(tab, width === 900)
      await expectContainedTitle(tab)
    }
  }
})

test('AUX-browser-title-segments named browser titles show both segments fully when their combined text fits', async () => {
  const { panelId, node } = await createBrowser('Documentation')
  const tab = node.locator(`[data-dock-panel-id="${panelId}"]`)
  await tab.click()
  const name = 'System-1/2 Hybrid Architecture Research'
  await page.evaluate(({ id, name }) => window.__cateE2E!.namePanel(id, name), { id: panelId, name })
  await expect(tab).toHaveText(`${name} · Documentation`)
  for (const width of [900, 300, 900]) {
    await node.evaluate((element, value) => { element.style.width = `${value}px` }, width)
    await expectTitleFits(tab, width === 900)
    await expectContainedTitle(tab)
  }
  // A long page title with a short custom name exercises the opposite balance.
  const title = 'Architecture Documentation and Implementation Reference'
  await page.evaluate(({ id, url }) => window.__cateE2E!.navigateBrowser(id, url), { id: panelId, url: titlePage(title) })
  await page.evaluate((id) => window.__cateE2E!.namePanel(id, 'Docs'), panelId)
  await expect(tab).toHaveText(`Docs · ${title}`)
  await expectTitleFits(tab, true)
  await expectContainedTitle(tab)

  expect(await page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'center'), panelId)).toBe(true)
  const dockedTab = page.locator(`[data-dock-panel-id="${panelId}"]`)
  await expect(dockedTab).toBeVisible()
  await expectTitleFits(dockedTab, true)
  await expectContainedTitle(dockedTab)
})

test('AUX-browser-title-controls long browser titles stay clear of canvas controls through resize, zoom and maximize', async () => {
  const { panelId, node } = await createBrowser()
  const tab = node.locator(`[data-dock-panel-id="${panelId}"]`)
  await tab.click()
  for (const width of [800, 400]) {
    // Constrain the real node's layout without synthesizing a native resize drag.
    await node.evaluate((element, value) => { element.style.width = `${value}px` }, width)
    await expectContainedTitle(tab)
  }
  await page.evaluate(() => window.__cateE2E!.setZoom(0.75))
  await expectContainedTitle(tab)
  await page.evaluate(() => window.__cateE2E!.setZoom(1))
  await node.getByRole('button', { name: 'Lock position', exact: true }).click()
  await expect(node.getByRole('button', { name: 'Lock position', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await node.getByRole('button', { name: 'Lock position', exact: true }).click()
  await expect(node.getByRole('button', { name: 'Lock position', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await node.getByRole('button', { name: 'Maximize', exact: true }).click()
  await expect(node.getByRole('button', { name: 'Restore', exact: true })).toBeVisible()
  await expectContainedTitle(tab)
  await node.getByRole('button', { name: 'Restore', exact: true }).click()
  await expectContainedTitle(tab)
  await node.getByTestId('window-close').click({ position: { x: 9, y: 16 } })
  await expect(node).toHaveCount(0)
})

test('AUX-browser-title-detached named and unbroken browser titles remain contained in canvas and detached headers', async () => {
  const { panelId, node } = await createBrowser(UNBROKEN_TITLE)
  const tab = node.locator(`[data-dock-panel-id="${panelId}"]`)
  await tab.click()
  await node.evaluate((element) => { element.style.width = '400px' })
  await expectContainedTitle(tab)
  const name = 'research'.repeat(50)
  await page.evaluate(({ id, name }) => window.__cateE2E!.namePanel(id, name), { id: panelId, name })
  await expect(tab.locator('[data-panel-name]')).toHaveText(name)
  await expect(tab.locator('[data-panel-page-title]')).toHaveText(UNBROKEN_TITLE)
  await expect(tab).toHaveText(`${name} · ${UNBROKEN_TITLE}`)
  await expectContainedTitle(tab)
  const newWindow = app.waitForEvent('window')
  expect(await page.evaluate((id) => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  const detached = await newWindow
  const detachedTab = detached.locator(`[data-dock-panel-id="${panelId}"]`)
  await expect(detachedTab).toBeVisible()
  const browserWindow = await app.browserWindow(detached)
  await browserWindow.evaluate((win) => win.setSize(400, 400))
  await expectContainedTitle(detachedTab)
  await expect(detachedTab).toHaveText(`${name} · ${UNBROKEN_TITLE}`)
})

test('AUX-browser-split-title multiple tabs, rename inputs and split headers reserve space for controls', async () => {
  const { panelId, nodeId, node } = await createBrowser()
  const firstTab = node.locator(`[data-dock-panel-id="${panelId}"]`)
  await firstTab.click()
  await node.evaluate((element) => { element.style.width = '400px' })
  await node.getByRole('button', { name: 'New Browser', exact: true }).click()
  await expect(node.locator('[data-dock-panel-id]')).toHaveCount(2)
  const secondId = (await node.locator('[data-dock-panel-id]').last().getAttribute('data-dock-panel-id'))!
  // `.last()` is a live locator and can resolve to another tab after dock
  // focus/layout updates. Pin every later assertion to the panel we navigate.
  const secondTab = node.locator(`[data-dock-panel-id="${secondId}"]`)
  await page.evaluate(({ id, url }) => window.__cateE2E!.navigateBrowser(id, url), { id: secondId, url: titlePage(UNBROKEN_TITLE) })
  await expect(secondTab).toHaveText(UNBROKEN_TITLE)
  await expectContainedTitle(firstTab)
  await expectContainedTitle(secondTab)

  // Select the real Rename command without depending on native popup input.
  await app.evaluate(({ Menu }) => {
    const original = Menu.prototype.popup
    Menu.prototype.popup = function(options) {
      Menu.prototype.popup = original
      const item = this.items.find((candidate) => candidate.label === 'Rename')!
      item.click(item, undefined, { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, triggeredByAccelerator: false })
      options?.callback?.()
    }
  })
  await secondTab.click({ button: 'right' })
  const rename = secondTab.locator('input')
  await expect(rename).toBeVisible()
  await rename.fill(LONG_TITLE)
  await expectContainedTitle(secondTab)
  await rename.press('Escape')
  await expect(secondTab).toHaveText(UNBROKEN_TITLE)
  await secondTab.click()
  await expectContainedTitle(secondTab)

  // A canvas window's local tab stack can be split by dragging a panel into it.
  const thirdId = await page.evaluate(({ id, url }) => window.__cateE2E!.splitNodeWithBrowser(id, url), {
    id: nodeId, url: titlePage(LONG_TITLE),
  })
  await expect(node.locator('.dock-tab-bar')).toHaveCount(2)
  await expect(node.locator('[data-dock-panel-id]')).toHaveCount(3)
  const thirdTab = node.locator(`[data-dock-panel-id="${thirdId}"]`)
  await expect(thirdTab).toHaveText(LONG_TITLE.trim())
  for (const tab of await node.locator('[data-dock-panel-id]').all()) await expectContainedTitle(tab)
  await node.getByRole('button', { name: 'Lock position', exact: true }).click()
  await expect(node.getByRole('button', { name: 'Lock position', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('AUX-browser-tab-placeholder a tab drag placeholder cannot paint over the target window controls', async () => {
  const { panelId, nodeId: targetId, node } = await createBrowser()
  const sourceId = await page.evaluate((url) => window.__cateE2E!.createBrowser({ x: 650, y: 350 }, url), titlePage(UNBROKEN_TITLE))
  const sourceNodeId = (await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), sourceId))!
  await page.evaluate(({ target, source }) => {
    const canvas = window.__cateE2E!
    canvas.setZoom(1)
    canvas.moveNode(target, { x: 100, y: 100 })
    canvas.resizeNode(target, { width: 400, height: 500 })
    canvas.moveNode(source, { x: 650, y: 350 })
    canvas.resizeNode(source, { width: 480, height: 400 })
  }, { target: targetId, source: sourceNodeId })
  await bringNodeIntoView(page, sourceNodeId, { x: 650, y: 350 })
  const sourceTitle = page.locator(`[data-dock-panel-id="${sourceId}"]`)
  await expect(sourceTitle).toHaveText(UNBROKEN_TITLE)
  await sourceTitle.click()
  const sourceStack = sourceTitle.locator('xpath=ancestor::*[@data-dock-stack-id][1]')
  await sourceStack.getByRole('button', { name: 'New Browser', exact: true }).click()
  const sourceTab = sourceStack.locator(`[data-tab-panel-id="${sourceId}"]`)
  await expect(sourceTab).toBeVisible()
  await settleCamera(page)
  const source = (await sourceTab.boundingBox())!
  const target = (await node.boundingBox())!
  await page.mouse.move(source.x + 30, source.y + 6)
  await page.mouse.down()
  try {
    await page.mouse.move(target.x + 200, target.y + 10, { steps: 20 })
    await expect(node.getByText('+ new tab', { exact: true })).toBeVisible()
    await expectContainedTitle(node.locator(`[data-dock-panel-id="${panelId}"]`))
    const placeholder = node.getByText('+ new tab', { exact: true })
    const contained = await placeholder.evaluate((element) => {
      const area = element.parentElement!.getBoundingClientRect()
      const control = element.closest('.dock-tab-bar')!.querySelector('button')!.getBoundingClientRect()
      return area.right <= control.left
    })
    expect(contained, 'placeholder clips before the control group').toBe(true)
  } finally {
    await page.keyboard.press('Escape')
    await page.mouse.up()
  }
})
