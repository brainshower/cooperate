// Narrow Panels, Browser — the two-row toolbar, and settings that cover a live page and give it back — Smaller feature, Phase B (REQ-002, REQ-008, REQ-009)
// Test Plan: narrow-panels §4.3
// The context fixture (fixtures/context-app.ts): a real native Browser view opened by the fixture's
// agent terminal on a local page whose counter ticks every 100ms, so "kept running" and "not
// reloaded" are read from the page itself. Sized with the harness, which can go below a minimum;
// box sizes are compared because the layout is the objective. Closed in afterEach.
import { expect, test } from '@playwright/test'
import { launchContextFixture, focusPanel, type ContextFixture } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'
import { runCate } from './fixtures/workspace-cli-terminal'

let fixture: ContextFixture | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

const counterPage = '<html><title>Counter</title><body><output id="ticks">0</output><script>setInterval(()=>{const o=document.getElementById("ticks");o.textContent=String(Number(o.textContent)+1)},100)</script></body></html>'

/** The native view showing `target`, or null when no view shows it. */
const nativeView = (f: ContextFixture, target: string) => f.app.evaluate(({ BrowserWindow }, url) => {
  for (const win of BrowserWindow.getAllWindows()) for (const child of win.contentView.children) {
    const view = child as import('electron').WebContentsView
    if (view.webContents?.getURL() === url) return { bounds: view.getBounds(), visible: view.getVisible() }
  }
  return null
}, target)
const ticks = (f: ContextFixture, target: string) => f.app.evaluate(async ({ webContents }, url) => {
  const guest = webContents.getAllWebContents().find(item => item.getURL() === url)
  return guest ? Number(await guest.executeJavaScript('document.getElementById("ticks").textContent')) : -1
}, target)

test('T-E-003 a 360 px Browser has a two-row toolbar, and its settings cover the page, which keeps running and comes back', async () => {
  const f = fixture = await launchContextFixture()
  const url = `file://${f.file('counter.html', counterPage)}`
  const { panelId } = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', url, '--json')) as { panelId: string }
  const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  const size = (width: number) => f.page.evaluate(input => window.__cateE2E!.resizeNode(input.nodeId, { width: input.width, height: 600 }), { nodeId, width })
  await size(360)
  // A newly opened Browser can zoom the canvas to fit. Measure its layout at 100%.
  await f.page.evaluate(() => window.__cateE2E!.setZoom(1))
  await bringNodeIntoView(f.page, nodeId, { x: 300, y: 100 })
  await focusPanel(f.page, panelId)
  const panel = f.page.locator(`[data-panel-host="${panelId}"]`)
  const toolbar = panel.locator('[data-browser-toolbar]')
  const sheet = panel.locator('[data-settings-sheet]')
  const gear = panel.getByRole('button', { name: 'Browser settings', exact: true })
  const width = (target = panel) => target.evaluate(element => (element as HTMLElement).clientWidth)

  await test.step('the toolbar is 81 high, with the address across the second row', async () => {
    await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: true, bounds: { width: 358 } })
    await expect(toolbar).toHaveCSS('height', '81px')
    const [address, button] = [await toolbar.getByRole('textbox').boundingBox(), await gear.boundingBox()]
    expect(address!.width).toBeCloseTo(338, 0)
    expect(address!.y).toBeGreaterThan(button!.y + button!.height)
  })

  await test.step('settings cover everything under the title and hide the page, which keeps running', async () => {
    await gear.click()
    await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: false })
    expect(await sheet.boundingBox()).toEqual(await panel.boundingBox())
    const covered = await ticks(f, url)
    await expect.poll(() => ticks(f, url)).toBeGreaterThan(covered + 2)
  })

  await test.step('Escape gives the same page back at full width, and the gear has focus', async () => {
    const before = await ticks(f, url)
    await f.page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(gear).toBeFocused()
    await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: true, bounds: { width: 358 } })
    // A reload would start the counter again.
    expect(await ticks(f, url)).toBeGreaterThanOrEqual(before)
  })

  await test.step('widened with settings open, the page is live beside them, 330 narrower, under a one-row toolbar', async () => {
    // Escape closed the settings only: the panel still has the canvas's focus, so its gear takes a click.
    await gear.click()
    await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: false })
    const before = await ticks(f, url)
    for (const wide of [800, 1000]) {
      await size(wide)
      await bringNodeIntoView(f.page, nodeId, { x: 300, y: 100 })
      await expect.poll(() => nativeView(f, url)).toMatchObject({ visible: true, bounds: { width: wide - 2 - 330 } })
      expect(await width(sheet)).toBe(329)
      await expect(toolbar).toHaveCSS('height', '36px')
    }
    expect(await ticks(f, url)).toBeGreaterThan(before)
  })
})
