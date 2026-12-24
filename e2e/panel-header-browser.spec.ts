// Panel Consistency — the Browser title strip, toolbar row, settings sheet and owner card over the native page, and its owner dot — Phase 15c (REQ-014, REQ-020, REQ-027, REQ-004, REQ-016)
// Test Plan: panel-consistency §4.2.11, §4.4.2, §4.5.7, §4.5.10
// The context fixture (fixtures/context-app.ts): a real native Browser view opened by the
// fixture's agent terminal through `cooperate browser open`, on a local page whose counter ticks
// every 100ms, so "still live" and "frozen" are read from the guest page itself. T-E-048 opens
// its browser as the person (__cateE2E.createBrowser). The AUX-15c tests (Test Plan §4.5.10)
// keep the 15c design-gap fixes from coming back (Panel Consistency Design Gaps DGAP-039,
// DGAP-040, DGAP-041) and save screenshots for design-spec-verify, one generated test per
// theme. Closed in afterEach.
import { expect, test, type Locator } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { launchContextFixture, focusPanel, nodeIdOf, clickIntoGuest, type ContextFixture } from './fixtures/context-app'
import { windowStack } from './fixtures/window-tabs'
import { bringNodeIntoView } from './fixtures/electron-app'
import { runCate, runInCateTerminal, cate } from './fixtures/workspace-cli-terminal'

let fixture: ContextFixture | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

const designThemes = ['dark-cold', 'dark-warm', 'clay-light', 'light-subtle', 'one-light'] as const

/** A local page: `ticks` counts every 100ms, `clicks` counts mouse presses in the page. */
const pageHtml = (title: string) => `<html><title>${title}</title><body style="background:#ace"><h1>Native page</h1><output id="ticks">0</output><output id="clicks">0</output><script>setInterval(()=>document.getElementById("ticks").textContent=String(Number(document.getElementById("ticks").textContent)+1),100);document.addEventListener("mousedown",()=>document.getElementById("clicks").textContent=String(Number(document.getElementById("clicks").textContent)+1))</script><button onclick="this.textContent='Clicked'">Page action</button></body></html>`

/** The native view showing `target`, or null when no view shows it. */
const nativeView = (f: ContextFixture, target: string) => f.app.evaluate(({ BrowserWindow }, url) => {
  for (const win of BrowserWindow.getAllWindows()) for (const child of win.contentView.children) {
    const view = child as import('electron').WebContentsView
    if (view.webContents?.getURL() === url) return { bounds: view.getBounds(), visible: view.getVisible() }
  }
  return null
}, target)

/** A counter's text, read from inside the guest page. */
const guestCount = (f: ContextFixture, target: string, id: 'ticks' | 'clicks') => f.app.evaluate(async ({ webContents }, input) => {
  const guest = webContents.getAllWebContents().find(item => item.getURL() === input.url)
  return guest ? Number(await guest.executeJavaScript(`document.getElementById(${JSON.stringify(input.id)}).textContent`)) : -1
}, { url: target, id })

/** A theme token's computed color, from a probe inside the panel. */
const tokenColor = (panel: Locator, token: string) => panel.evaluate((el, name) => {
  const probe = document.createElement('span'); probe.style.color = `var(${name})`; el.append(probe)
  const value = getComputedStyle(probe).color; probe.remove(); return value
}, token)

async function openAgentBrowser(f: ContextFixture) {
  return test.step('the agent opens a live local page in a Browser', async () => {
    const url = `file://${f.file('header.html', pageHtml('Header geometry'))}`
    const { panelId } = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', url, '--json')) as { panelId: string }
    const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
    await f.page.evaluate(id => {
      const canvas = window.__cateE2E!
      canvas.resizeNode(id, { width: 1000, height: 600 })
      canvas.setZoom(1)
    }, nodeId)
    await bringNodeIntoView(f.page, nodeId, { x: 300, y: 100 })
    await focusPanel(f.page, panelId)
    const panel = f.page.locator(`[data-panel-host="${panelId}"]`)
    const header = f.page.locator(`[data-window-title="${panelId}"]`)
    await expect(panel.locator('[data-panel-header]')).toHaveCount(0)
    await expect(header).toBeVisible()
    await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: true })
    return { url, panelId, panel, header }
  }, { box: true })
}

test('T-E-010 the Browser sheet narrows a live native page, and the owner card covers it with a frozen snapshot until it closes',
  { annotation: { type: 'covers', description: 'T-E-016, T-E-023, T-I-040' } },
  async () => {
  const f = fixture = await launchContextFixture()
  const { url, panelId, panel, header } = await openAgentBrowser(f)
  const second = `file://${f.file('second.html', pageHtml('Second page'))}`
  const sheet = panel.locator('[data-settings-sheet]')
  const dot = header.locator('[data-owner-dot]')

  const full = await test.step('before the person touches it, the title sits over a 36px toolbar and its owner mark names the agent', async () => {
    await expect(panel.locator('[data-browser-toolbar]')).toHaveCSS('height', '36px')
    await expect(dot).toHaveAttribute('aria-label', `Owner: ${f.actor.displayName}`)
    return (await nativeView(f, url))!.bounds
  })

  await test.step('bookmarking the page and opening the sheet narrows the live page, which keeps ticking with no snapshot', async () => {
    await panel.getByRole('button', { name: 'Bookmark this page', exact: true }).click()
    await panel.locator('[data-browser-toolbar]').getByRole('button', { name: 'Browser settings', exact: true }).click()
    await expect(sheet).toBeVisible()
    await expect.poll(async () => (await nativeView(f, url))?.bounds.width).toBe(full.width - 330)
    expect((await nativeView(f, url))!.visible).toBe(true)
    await expect(panel.locator('[data-browser-native-view] img')).toHaveCount(0)
    const counter = await guestCount(f, url, 'ticks')
    await expect.poll(() => guestCount(f, url, 'ticks')).toBeGreaterThan(counter)
    const toolbar = await panel.locator('[data-browser-toolbar]').boundingBox()
    const sheetBox = await sheet.boundingBox()
    expect(toolbar!.x + toolbar!.width).toBeCloseTo(sheetBox!.x, 0)
  })

  await test.step('the sheet zooms the page in and resets it', async () => {
    await sheet.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect(sheet.locator('output')).toHaveText('110')
    await sheet.getByRole('button', { name: 'Reset zoom', exact: true }).click()
    await expect(sheet.locator('output')).toHaveText('100')
  })

  await test.step('from another page, the bookmark row takes the page back to the bookmarked page', async () => {
    await sheet.getByRole('button', { name: 'Close browser settings' }).click()
    await expect.poll(async () => (await nativeView(f, url))?.bounds.width).toBe(full.width)
    const address = panel.getByPlaceholder('Enter a URL', { exact: true })
    await address.fill(second)
    await address.press('Enter')
    await expect.poll(() => nativeView(f, second)).toMatchObject({ visible: true })
    await expect.poll(() => nativeView(f, url)).toBeNull()
    await panel.locator('[data-browser-toolbar]').getByRole('button', { name: 'Browser settings', exact: true }).click()
    await sheet.getByRole('button', { name: 'Header geometry', exact: true }).click()
    await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: true })
    await expect.poll(() => nativeView(f, second)).toBeNull()
    await sheet.getByRole('button', { name: 'Close browser settings' }).click()
    await expect.poll(async () => (await nativeView(f, url))?.bounds.width).toBe(full.width)
  })

  await test.step('the owner card covers the page with a frozen snapshot until it closes', async () => {
    // The person's clicks claimed the page (REQ-027 c3), so the dot is now theirs.
    await expect.poll(() => f.page.evaluate(id => window.electronAPI.panelAttribution(window.__cateE2E!.selectedWorkspaceId(), id).then(r => r.ok), panelId)).toBe(true)
    const humanName = (await f.page.evaluate(() => window.electronAPI.actorList())).find(actor => actor.isSelf)!.displayName
    await expect(dot).toHaveAttribute('aria-label', `Owner: ${humanName}`)
    await dot.click()
    const card = f.page.getByRole('dialog', { name: 'Owner card' })
    await expect(card).toBeVisible()
    await expect.poll(async () => (await nativeView(f, url))?.visible).toBe(false)
    const snapshot = panel.locator('[data-browser-native-view] img')
    await expect(snapshot).toBeVisible()
    const frozen = await snapshot.getAttribute('src')
    const hiddenCounter = await guestCount(f, url, 'ticks')
    await expect.poll(() => guestCount(f, url, 'ticks')).toBeGreaterThan(hiddenCounter)
    await expect(snapshot).toHaveAttribute('src', frozen!)
    await f.page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    await expect.poll(async () => (await nativeView(f, url))?.visible).toBe(true)
  })
})

test('T-E-048 a Browser the person opened and clicked into shows no owner dot', async () => {
  const f = fixture = await launchContextFixture()
  // Arrange: the person opens a local page in a new Browser.
  const url = `file://${f.file('mine.html', pageHtml('My page'))}`
  const panelId = await f.page.evaluate(({ at, target }) => window.__cateE2E!.createBrowser(at, target), { at: { x: 300, y: 100 }, target: url })
  await bringNodeIntoView(f.page, await nodeIdOf(f.page, panelId), { x: 300, y: 100 })
  const header = f.page.locator(`[data-window-title="${panelId}"]`)
  await expect(header).toBeVisible()
  await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: true })
  // Act: they click into the page; the page counts the press.
  expect(await clickIntoGuest(f.app, url)).toBe(true)
  await expect.poll(() => guestCount(f, url, 'clicks')).toBe(1)
  // Assert: main has its record of the panel, and the header shows no owner dot.
  await expect.poll(() => f.page.evaluate(id => window.electronAPI.panelAttribution(window.__cateE2E!.selectedWorkspaceId(), id).then(r => r.ok), panelId)).toBe(true)
  await expect(header.locator('[data-owner-dot]')).toHaveCount(0)
})

for (const theme of designThemes) {
  test(`AUX-15c.01 with the Browser's settings sheet open, the sheet title, the Back, Forward and Reload buttons and the window’s New Browser button match the redline in ${theme}`, async () => {
    const f = fixture = await launchContextFixture()
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const { url, panel, panelId } = await openAgentBrowser(f)
    await panel.locator('[data-browser-toolbar]').getByRole('button', { name: 'Browser settings', exact: true }).click()
    const sheet = panel.locator('[data-settings-sheet]')
    await expect(sheet).toBeVisible()
    // DGAP-039: the sheet title is --text-primary. The title row has no role or label; it is the sheet's first child.
    const titleColor = await sheet.locator(':scope > div').first().evaluate(el => getComputedStyle(el).color)
    expect(titleColor).toBe(await tokenColor(panel, '--text-primary'))
    // DGAP-040: Back, Forward and Reload are --text-muted.
    const muted = await tokenColor(panel, '--text-muted')
    for (const label of ['Back', 'Forward', 'Reload']) await expect(panel.getByRole('button', { name: label, exact: true })).toHaveCSS('color', muted)
    // The compact strip owns the New Browser button (Window Top Declutter C-6).
    const addTab = windowStack(f.page, panelId).getByRole('button', { name: 'New Browser', exact: true })
    await expect(addTab).toHaveCSS('height', '22px')
    await expect(addTab).toHaveCSS('width', '22px')
    writeFileSync(test.info().outputPath(`browser-sheet.${theme}.json`), JSON.stringify({ theme, titleColor, native: await nativeView(f, url), sheet: await sheet.boundingBox(), toolbar: await panel.locator('[data-browser-toolbar]').boundingBox() }, null, 2))
    await panel.screenshot({ path: test.info().outputPath(`Browser-sheet.${theme}.png`) })
  })

  test(`AUX-15c.02 the Browser owner card covers the page and the agent's question keeps the title outline in ${theme}`, async () => {
    const f = fixture = await launchContextFixture()
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const { panelId, panel, header } = await openAgentBrowser(f)
    const dot = header.locator('[data-owner-dot]')

    await test.step('the owner card is captured over the page', async () => {
      await dot.click()
      await expect(f.page.getByRole('dialog', { name: 'Owner card' })).toBeVisible()
      await expect(panel.locator('[data-browser-native-view] img')).toBeVisible()
      const values = await panel.evaluate(el => Object.fromEntries(['[data-browser-toolbar]', '[data-browser-address]', '[data-browser-jar]'].map(selector => { const node = el.querySelector(selector)!; const s = getComputedStyle(node); return [selector, { height: s.height, width: s.width, background: s.backgroundColor, fontSize: s.fontSize, radius: s.borderRadius }] })))
      writeFileSync(test.info().outputPath(`browser-owner.${theme}.json`), JSON.stringify({ theme, values }, null, 2))
      await panel.screenshot({ path: test.info().outputPath(`Browser-owner.${theme}.png`) })
      await f.page.keyboard.press('Escape')
      await expect(f.page.getByRole('dialog', { name: 'Owner card' })).toHaveCount(0)
    })

    const asking = runInCateTerminal(f.page, f.terminal, cate('ask', 'Review browser results', '--panel', panelId), 100000)
    void asking.catch(() => undefined)
    await expect.poll(async () => (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.some(item => item.surfaceId === panelId)).toBe(true)
    await expect(header).toHaveCSS('box-shadow', /inset/)
    await expect(header.locator('[data-panel-needs-input]')).toHaveCount(0)
    const state = await f.page.evaluate(() => window.electronAPI.interruptState())
    const question = state.pending.find(item => item.surfaceId === panelId)!
    await f.page.evaluate(id => window.electronAPI.interruptClear({ id }), question.id)
    await asking
  })
}
