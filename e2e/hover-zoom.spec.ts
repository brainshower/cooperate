// Hover-targeted zoom — Phase 13 (REQ-026, added after the phase)
// Test Plan: canvas-keyboard-navigation §4.10
// Fit (⌘1), point at a window, zoom (⌘2): the window becomes active and takes keyboard
// input without a click — editors, terminals, browsers, split windows, the front of
// overlapping windows. Each way the mark is removed is its own test. Marking rules that
// need no running app (stale marks, overlays, nested canvases) are unit-tested
// (T-U-082 … T-U-088).
// T-E-025 and T-E-030 assert which page the OS hands keys to, which is real OS focus:
// they are in the @focus tier (npm run test:e2e:focus) and fail if another app takes
// focus during that run (environment, not a bug — check BrowserWindow.getFocusedWindow()).
// The rest run with the window hidden and its focus simulated.

import { test, expect } from '@playwright/test'
import { launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'
import { focusHiddenWindow, getNodeRect, takeRealFocus } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
let f: SwitcherFixture

test.beforeEach(async () => {
  f = await launchSwitcherFixture()
  await focusHiddenWindow(f.app, f.page)
})

test.afterEach(async () => { if (f) await f.close() })

async function fit() {
  await f.page.keyboard.press(`${MOD}+1`)
  await settleCamera(f.page)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId() === window.__cateE2E!.activeCanvasPanelId())).toBe(true)
}
async function hover(id: string, header = false) {
  const rect = (await getNodeRect(f.page, id))!
  await f.page.mouse.move(rect.x + rect.width / 2 - 2, rect.y + (header ? 10 : rect.height / 2))
  await f.page.mouse.move(rect.x + rect.width / 2, rect.y + (header ? 10 : rect.height / 2))
  await expect(f.page.locator(`[data-node-id="${id}"]`)).toHaveAttribute('data-zoom-hover-target', '')
}
async function zoom(id: string, panelId: string) {
  await f.page.keyboard.press(`${MOD}+2`)
  await settleCamera(f.page)
  await expect(f.page.locator(`[data-node-id="${id}"]`)).toHaveAttribute('data-node-active', 'true')
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(panelId)
  await expect(f.page.locator('[data-zoom-hover-target]')).toHaveCount(0)
}

const noMark = () => f.page.locator('[data-zoom-hover-target]')

test('T-E-024 hovering marks an editor or terminal and zoom gives it keyboard input without a click, also with the Hand tool', async () => {
  const editor = await f.editor({ x: 50, y: 100 })
  const terminal = await f.terminal({ x: 950, y: 100 })

  await test.step('an editor: marked without any change, then active and typing', async () => {
    await fit()
    const before = await f.page.evaluate(() => window.__cateE2E!.nodes())
    await hover(editor.nodeId)
    await expect(f.page.locator(`[data-node-id="${editor.nodeId}"]`)).toHaveCSS('outline-style', 'dashed')
    await expect(f.page.locator(`[data-node-id="${editor.nodeId}"]`)).toHaveCSS('outline-offset', '2px')
    expect(await f.page.evaluate(() => window.__cateE2E!.nodes())).toEqual(before)
    await zoom(editor.nodeId, editor.panelId)
    await expect.poll(() => f.page.evaluate(() => document.activeElement?.className ?? '')).toContain('inputarea')
    await f.page.keyboard.type('hover editor')
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), editor.panelId)).toContain('hover editor')
  })

  await test.step('a terminal, pointed at by its header', async () => {
    await fit()
    await hover(terminal.nodeId, true)
    await zoom(terminal.nodeId, terminal.panelId)
    await expect.poll(() => f.page.evaluate(() => document.activeElement?.className ?? '')).toContain('xterm-helper-textarea')
    await f.page.keyboard.type('hover_terminal')
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.terminalTextForPanel(id), terminal.panelId)).toContain('hover_terminal')
  })

  await test.step('an editor with the Hand tool', async () => {
    await fit()
    await f.page.evaluate(() => window.__cateE2E!.setCanvasTool('hand'))
    await hover(editor.nodeId)
    await zoom(editor.nodeId, editor.panelId)
    await expect.poll(() => f.page.evaluate(() => document.activeElement?.className ?? '')).toContain('inputarea')
  })
})

test('T-E-025 zoom on a hovered browser hands keyboard input to its page', { tag: '@focus' }, async () => {
  await takeRealFocus(f.app, f.page)
  const url = f.pageUrl('HoverBrowser')
  const browser = await f.browser(url, { x: 50, y: 100 })
  await f.editor({ x: 1100, y: 100 })
  // Deliberately no wait for the page to load: zooming into a browser whose page is
  // still loading must still hand it keyboard input once it is ready.
  await fit()
  await hover(browser.nodeId)
  await zoom(browser.nodeId, browser.panelId)
  await expect.poll(() => f.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? '')).toContain(url)
  await f.app.evaluate(({ webContents }) => {
    const focused = webContents.getFocusedWebContents()!
    focused.sendInputEvent({ type: 'keyDown', keyCode: 'x' })
    focused.sendInputEvent({ type: 'keyUp', keyCode: 'x' })
  })
  await expect.poll(() => f.app.evaluate(async ({ webContents }, url) => {
    const guest = webContents.getAllWebContents().find(w => w.getURL().startsWith(url))!
    return guest.executeJavaScript('window.__keys.includes("x")') as Promise<boolean>
  }, url)).toBe(true)
})

test('T-E-026 keyboard navigation removes the mark, and zoom then activates no window', async () => {
  const left = await f.editor({ x: 50, y: 100 })
  await f.editor({ x: 950, y: 100 })
  await fit()
  await hover(left.nodeId)
  await f.page.keyboard.press(`${MOD}+ArrowRight`)
  await settleCamera(f.page)
  await expect(noMark()).toHaveCount(0)
  await f.page.keyboard.press(`${MOD}+2`)
  await settleCamera(f.page)
  expect((await f.page.evaluate(() => window.__cateE2E!.nodes())).every(n => !n.active)).toBe(true)
})

test('T-E-027 the pointer leaving the canvas removes the mark', async () => {
  const left = await f.editor({ x: 50, y: 100 })
  await f.editor({ x: 950, y: 100 })
  await fit()
  await hover(left.nodeId)
  await f.page.mouse.move(2, 2)
  await expect(noMark()).toHaveCount(0)
})

test('T-E-028 a zoom change removes the mark', async () => {
  const left = await f.editor({ x: 50, y: 100 })
  await f.editor({ x: 950, y: 100 })
  await fit()
  await hover(left.nodeId)
  await f.page.evaluate(() => window.__cateE2E!.setZoom(0.8))
  await expect(noMark()).toHaveCount(0)
})

test('T-E-029 with two windows selected nothing is marked, and zoom keeps the selection', async () => {
  const left = await f.editor({ x: 50, y: 100 })
  const right = await f.editor({ x: 950, y: 100 })
  await fit()
  await f.page.evaluate(ids => window.__cateE2E!.selectRelationWindows(ids), [left.nodeId, right.nodeId])
  const rect = (await getNodeRect(f.page, right.nodeId))!
  await f.page.mouse.move(rect.x + 20, rect.y + 20)
  // This check passes before a mark could appear, so on its own it proves little.
  // The assertion that matters is the next one: zoom leaves both windows selected
  // instead of activating the one under the pointer.
  await expect(noMark()).toHaveCount(0)
  await f.page.keyboard.press(`${MOD}+2`)
  await settleCamera(f.page)
  expect((await f.page.evaluate(() => window.__cateE2E!.nodes())).filter(n => n.selected).map(n => n.id).sort()).toEqual([left.nodeId, right.nodeId].sort())
})

test('T-E-030 zoom on a split window restores the pane used last', { tag: '@focus' }, async () => {
  await takeRealFocus(f.app, f.page)
  const split = await f.editor({ x: 50, y: 100 })
  const url = f.pageUrl('SplitHover')
  const browserId = await f.page.evaluate(({ id, url }) => window.__cateE2E!.splitNodeWithBrowser(id, url), { id: split.nodeId, url })
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), browserId), { timeout: 30_000 }).toBe(true)
  await f.page.locator(`[data-node-id="${split.nodeId}"] input[placeholder="Enter a URL"]`).click()
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(browserId)
  await fit()
  await hover(split.nodeId, true)
  await zoom(split.nodeId, browserId)
  await expect.poll(() => f.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? '')).toContain(url)
})

test('T-E-031 with overlapping windows the visible front window is the one zoomed', async () => {
  const back = await f.editor({ x: 50, y: 100 })
  const front = await f.editor({ x: 950, y: 100 })
  await f.page.evaluate(({ back, front }) => {
    const h = window.__cateE2E!
    h.moveNode(back, { x: 50, y: 100 }); h.moveNode(front, { x: 50, y: 100 })
    h.resizeNode(back, { width: 600, height: 400 }); h.resizeNode(front, { width: 600, height: 400 })
  }, { back: back.nodeId, front: front.nodeId })
  await fit()
  await hover(front.nodeId)
  await zoom(front.nodeId, front.panelId)
  await expect(f.page.locator(`[data-node-id="${front.nodeId}"]`)).toHaveAttribute('data-node-active', 'true')
  await expect(f.page.locator(`[data-node-id="${back.nodeId}"]`)).not.toHaveAttribute('data-node-active', 'true')
})
