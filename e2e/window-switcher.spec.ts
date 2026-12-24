// Canvas Keyboard Navigation — the Ctrl+Tab switcher, including clicks on a plain window title — Phase 13 (REQ-008, REQ-009, REQ-015–REQ-022)
// Test Plan: canvas-keyboard-navigation §4
// The overlay is checked in the app alongside its settled panel and viewport state.
import { test, expect } from '@playwright/test'
import { settleCamera } from './fixtures/camera'
import { getNodeRect } from './fixtures/electron-app'
import { guestEval, sendGuestKeys } from './fixtures/context'
import { focusGuest, launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'
import { focusFraming } from '../src/renderer/stores/canvas/focusFraming'

// eslint-disable-next-line playwright/no-skipped-test -- the switcher plan drives the native macOS keymap.
test.skip(process.platform !== 'darwin', 'macOS-only verification (Requirements §2)')

let f: SwitcherFixture

test.beforeEach(async () => { f = await launchSwitcherFixture() })

test.afterEach(async () => { if (f) await f.close() })

const switcher = () => f.page.evaluate(() => window.__cateE2E!.switcher())
const activePanel = () => f.page.evaluate(() => window.__cateE2E!.activePanelId())
const viewport = () => f.page.evaluate(() => window.__cateE2E!.viewport())
const nodes = () => f.page.evaluate(() => window.__cateE2E!.nodes())
const nodeInfo = async (id: string) => (await nodes()).find((n) => n.id === id)!

const settle = () => settleCamera(f.page)

/** Click a window's body to activate it (a plain click, no zoom), and make
 *  sure it took: a press that lands off-screen or on another window is a
 *  silent no-op that would corrupt the MRU the test relies on. */
async function clickNode(nodeId: string): Promise<void> {
  const rect = (await getNodeRect(f.page, nodeId))!
  await f.page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await expect.poll(async () => (await nodeInfo(nodeId)).active, { timeout: 5_000 }).toBe(true)
  await expect(f.page.locator(`[data-node-id="${nodeId}"]`)).toHaveAttribute('data-node-active', 'true')
}

/** Size every window so none overlaps or runs off-screen, at zoom 1. */
async function tidy(ids: string[]): Promise<void> {
  await f.page.evaluate((ids) => {
    const h = window.__cateE2E!
    for (const id of ids) h.resizeNode(id, { width: 420, height: 300 })
    h.setZoom(1); h.resetViewport()
  }, ids)
  await settle()
}

/** Three editor windows, visited A → B → C (C current). */
async function threeVisited(): Promise<{ a: { panelId: string; nodeId: string }; b: { panelId: string; nodeId: string }; c: { panelId: string; nodeId: string } }> {
  const a = await f.editor({ x: 40, y: 80 })
  const b = await f.editor({ x: 560, y: 80 })
  const c = await f.editor({ x: 1080, y: 80 })
  await tidy([a.nodeId, b.nodeId, c.nodeId])
  for (const n of [a, b, c]) await clickNode(n.nodeId)
  await expect.poll(activePanel).toBe(c.panelId)
  return { a, b, c }
}

async function holdOpen({ overlay = true } = {}): Promise<void> {
  await f.page.keyboard.down('Control')
  await f.page.keyboard.press('Tab')
  if (overlay) {
    await expect(f.page.locator('[data-testid="window-switcher"]')).toBeVisible()
  } else {
    // A single-item or empty canvas never opens the overlay. Observe past its delayed-open threshold.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- an overlay that must not appear supplies no signal.
    await f.page.waitForTimeout(300)
  }
}

test('T-E-012 click windows A, B, C in turn: the switcher lists C, B, A first, then unvisited items, with the highlight on B', async () => {
  const { a, b, c } = await threeVisited()
  // Adding a tab in an inactive window does not visit that item.
  const unvisited = await f.page.evaluate((id) => window.__cateE2E!.addEditorTab(id), a.nodeId)
  await clickNode(c.nodeId)
  expect(await f.page.evaluate(() => window.__cateE2E!.mru())).toEqual([`p:${c.panelId}`, `p:${b.panelId}`, `p:${a.panelId}`])
  await holdOpen()
  const state = (await switcher())!
  expect(state.open).toBe(true)
  expect(state.items.map((item) => item.panelId)).toEqual([c.panelId, b.panelId, a.panelId, unvisited])
  expect(state.highlight).toBe(1)
  await f.page.keyboard.press('Escape')
  await f.page.keyboard.up('Control')
})

test('T-E-013 hold Ctrl, Tab, wait: the switcher is shown with the highlight on row 2; Tab, Tab, Shift+Tab move it; releasing Ctrl commits', async () => {
  const { a, b, c } = await threeVisited()
  await holdOpen()
  let state = (await switcher())!
  expect(state.overlayShown).toBe(true)
  expect(state.highlight).toBe(1)
  expect(state.items[1].panelId).toBe(b.panelId)
  // The overlay is drawn inside the canvas area with the highlight on row 2 (stage 13e).
  const overlay = f.page.locator('[data-testid="window-switcher"]')
  await expect(overlay).toBeVisible()
  expect(await overlay.evaluate((el) => !!el.closest('[data-canvas-area]'))).toBe(true)
  await expect(f.page.locator('[role="listbox"][aria-label="Switch to"] [role="option"]').nth(1)).toHaveAttribute('aria-selected', 'true')
  await f.page.keyboard.press('Tab')
  await f.page.keyboard.press('Tab')
  expect((await switcher())!.highlight).toBe(0)
  await f.page.keyboard.press('Shift+Tab')
  state = (await switcher())!
  expect(state.highlight).toBe(2)
  expect(state.items[2].panelId).toBe(a.panelId)
  await f.page.keyboard.up('Control')
  await expect.poll(switcher).toBeNull()
  await expect.poll(activePanel).toBe(a.panelId)
  expect((await nodeInfo(a.nodeId)).active).toBe(true)
  expect(await f.page.evaluate(() => window.__cateE2E!.mru())).toEqual([`p:${a.panelId}`, `p:${c.panelId}`, `p:${b.panelId}`])
})

test('T-E-014 a quick tap switches to the previous item with no overlay ever attached; a second tap returns', async () => {
  const { b, c } = await threeVisited()
  await f.page.evaluate(() => {
    const w = window as unknown as { __overlaySeen: number }
    w.__overlaySeen = 0
    new MutationObserver(() => { if (document.querySelector('[data-testid="window-switcher"]')) w.__overlaySeen += 1 })
      .observe(document.body, { childList: true, subtree: true })
  })
  await f.page.keyboard.press('Meta+Escape')
  await f.page.keyboard.down('Control')
  await f.page.keyboard.press('Tab')
  await f.page.keyboard.up('Control')
  await expect.poll(activePanel).toBe(b.panelId)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- wait past the delayed-open threshold to observe a forbidden overlay.
  await f.page.waitForTimeout(400)
  expect(await f.page.evaluate(() => (window as unknown as { __overlaySeen: number }).__overlaySeen)).toBe(0)
  await expect(f.page.locator('[data-testid="window-switcher"]')).toHaveCount(0)
  await f.page.keyboard.down('Control')
  await f.page.keyboard.press('Tab')
  await f.page.keyboard.up('Control')
  await expect.poll(activePanel).toBe(c.panelId)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- wait past the delayed-open threshold to observe a forbidden overlay.
  await f.page.waitForTimeout(400)
  expect(await f.page.evaluate(() => (window as unknown as { __overlaySeen: number }).__overlaySeen)).toBe(0)
})

test('T-E-015 open, Tab, Escape: no change to the active panel, the selection or the viewport', async () => {
  const { c } = await threeVisited()
  const before = { active: await activePanel(), nodes: await nodes(), viewport: await viewport() }
  await holdOpen()
  await f.page.keyboard.press('Tab')
  await f.page.keyboard.press('Escape')
  await expect.poll(switcher).toBeNull()
  await f.page.keyboard.up('Control')
  await settle()
  expect(await activePanel()).toBe(before.active)
  expect(await activePanel()).toBe(c.panelId)
  expect((await nodes()).map((n) => [n.id, n.selected, n.active])).toEqual(before.nodes.map((n) => [n.id, n.selected, n.active]))
  expect(await viewport()).toEqual(before.viewport)
})

test('T-E-016 a commit to a background browser tab leaves that tab active, the window active and the viewport framed', async () => {
  const left = await f.editor({ x: 40, y: 80 })
  const browser = await f.browser(f.pageUrl('one'), { x: 700, y: 120 })
  await tidy([left.nodeId, browser.nodeId])
  const second = await f.page.evaluate(({ id, url }) => window.__cateE2E!.browserNewTab(id, url), { id: browser.panelId, url: f.pageUrl('two') })
  const third = await f.page.evaluate(({ id, url }) => window.__cateE2E!.browserNewTab(id, url), { id: browser.panelId, url: f.pageUrl('three') })
  expect(second && third).toBeTruthy()
  const node = f.page.locator(`[data-node-id="${browser.nodeId}"]`)
  await expect(node.locator('[data-tab-panel-id]')).toHaveCount(3)
  // Make the third tab the visible one, so the second is in the background; then work in the editor.
  expect(await f.page.evaluate(({ id, tab }) => window.__cateE2E!.browserSelectTab(id, tab), { id: browser.panelId, tab: third! })).toBe(true)
  await expect(node.locator('[data-browser-toolbar]').getByRole('textbox')).toHaveValue(f.pageUrl('three'))
  await clickNode(browser.nodeId)
  await clickNode(left.nodeId)
  await f.page.evaluate(() => { window.__cateE2E!.setZoom(0.6); window.__cateE2E!.resetViewport() })
  await settle()

  await holdOpen()
  const state = (await switcher())!
  const target = state.items.findIndex((item) => item.key === `p:${second}`)
  expect(target).toBeGreaterThan(-1)
  let steps = (target - state.highlight + state.items.length) % state.items.length
  while (steps-- > 0) await f.page.keyboard.press('Tab')
  expect((await switcher())!.highlight).toBe(target)
  await f.page.keyboard.up('Control')
  await expect.poll(switcher).toBeNull()
  await expect(node.locator('[data-browser-toolbar]').getByRole('textbox')).toHaveValue(f.pageUrl('two'))
  await expect.poll(activePanel).toBe(second)
  expect((await nodeInfo(browser.nodeId)).active).toBe(true)
  const settled = await settle()
  const info = await nodeInfo(browser.nodeId)
  const expected = focusFraming({ origin: info.origin, size: info.size }, settled.containerSize)
  expect(Math.abs(settled.zoom - expected.zoom)).toBeLessThan(0.001)
  expect(Math.abs(settled.offset.x - expected.offset.x)).toBeLessThan(0.5)
  expect(Math.abs(settled.offset.y - expected.offset.y)).toBeLessThan(0.5)
  expect(await f.page.evaluate(() => window.__cateE2E!.mru())).toContain(`p:${second}`)
  expect((await f.page.evaluate(() => window.__cateE2E!.mru()))[0]).toBe(`p:${second}`)
})

test('T-E-017 a commit to a background editor dock tab makes it the visible tab with focus in it', async () => {
  const other = await f.editor({ x: 40, y: 80 })
  const stacked = await f.editor({ x: 700, y: 80 })
  const tab2 = await f.page.evaluate((id) => window.__cateE2E!.addEditorTab(id), stacked.nodeId)
  const tab3 = await f.page.evaluate((id) => window.__cateE2E!.addEditorTab(id), stacked.nodeId)
  await tidy([other.nodeId, stacked.nodeId])
  // The last added tab is visible; tab2 is in the background. Work elsewhere first.
  await clickNode(stacked.nodeId)
  await clickNode(other.nodeId)
  await f.page.evaluate((id) => window.__cateE2E!.moveNode(id, { x: 6000, y: 80 }), stacked.nodeId)
  await f.page.keyboard.press('Meta+2')
  await settle()
  await expect(f.page.locator(`[data-node-id="${stacked.nodeId}"]`)).toHaveCount(0)
  await holdOpen()
  const state = (await switcher())!
  const target = state.items.findIndex((item) => item.key === `p:${tab2}`)
  expect(target).toBeGreaterThan(-1)
  let steps = (target - state.highlight + state.items.length) % state.items.length
  while (steps-- > 0) await f.page.keyboard.press('Tab')
  await f.page.keyboard.up('Control')
  await expect.poll(switcher).toBeNull()
  await expect.poll(activePanel, { timeout: 5_000 }).toBe(tab2)
  // The visible dock tab is tab2 and keyboard focus is inside the window.
  await expect(f.page.locator(`[data-tab-panel-id="${tab2}"]`)).toBeVisible()
  await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.nodes().find((n) => n.id === id)?.panelId, stacked.nodeId), { timeout: 5_000 }).toBe(tab2)
  await expect.poll(() => f.page.evaluate((id) => !!document.activeElement?.closest(`[data-node-id="${id}"]`), stacked.nodeId), { timeout: 5_000 }).toBe(true)
  expect((await nodeInfo(stacked.nodeId)).active).toBe(true)
  void tab3
})

test('T-E-018 Ctrl+Tab on an empty canvas does nothing; with one single-tab window zoomed out it frames the window with no overlay', async () => {
  await f.page.evaluate(() => window.__cateE2E!.clearCanvas())
  await expect(f.page.locator('[data-node-id]')).toHaveCount(0)
  const before = await viewport()
  await holdOpen({ overlay: false })
  expect(await switcher()).toBeNull()
  await expect(f.page.locator('[data-testid="window-switcher"]')).toHaveCount(0)
  await f.page.keyboard.up('Control')
  await settle()
  // What Ctrl+Tab could change is where the canvas looks and how far in: the pan and the zoom.
  // The canvas's own width can still settle by a fraction of a pixel after clearCanvas, so it isn't compared.
  const { containerSize: _beforeSize, ...beforeView } = before
  const { containerSize: _afterSize, ...afterView } = await viewport()
  expect(afterView).toEqual(beforeView)

  const only = await f.editor({ x: 300, y: 200 })
  await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
  await f.page.evaluate(() => { window.__cateE2E!.setZoom(0.4); window.__cateE2E!.resetViewport() })
  await settle()
  await holdOpen({ overlay: false })
  expect(await switcher()).toBeNull()
  await expect(f.page.locator('[data-testid="window-switcher"]')).toHaveCount(0)
  await f.page.keyboard.up('Control')
  const settled = await settle()
  expect(settled.zoom).toBeGreaterThan(0.4)
  expect((await nodeInfo(only.nodeId)).active).toBe(true)
  const info = await nodeInfo(only.nodeId)
  const expected = focusFraming({ origin: info.origin, size: info.size }, settled.containerSize)
  expect(Math.abs(settled.zoom - expected.zoom)).toBeLessThan(0.001)
})

test('T-E-004 from a focused browser page, one guest Ctrl+Tab tap runs exactly once: three items visited A → B → C land on B, not A (INV-04)', async () => {
  const a = await f.editor({ x: 40, y: 80 })
  const b = await f.editor({ x: 560, y: 80 })
  const url = f.pageUrl('C')
  const c = await f.browser(url, { x: 1080, y: 80 })
  await tidy([a.nodeId, b.nodeId, c.nodeId])
  await clickNode(a.nodeId)
  await clickNode(b.nodeId)
  await focusGuest(f, url, c.panelId)
  expect(await f.page.evaluate(() => window.__cateE2E!.mru())).toEqual([`p:${c.panelId}`, `p:${b.panelId}`, `p:${a.panelId}`])
  expect(await sendGuestKeys(f.app, url, [
    { type: 'keyDown', key: 'Control' },
    { type: 'keyDown', key: 'Tab', modifiers: ['control'] },
    { type: 'keyUp', key: 'Tab', modifiers: ['control'] },
  ])).toBe(true)
  await expect.poll(async () => (await switcher())?.open ?? false, { timeout: 5_000 }).toBe(true)
  const mid = (await switcher())!
  expect(mid.items.map((item) => item.panelId)).toEqual([c.panelId, b.panelId, a.panelId])
  // One dispatch: the highlight is on B. A second (menu or duplicate) dispatch would have stepped it to A.
  expect(mid.highlight).toBe(1)
  // Main handed keyboard focus to the host with the chord ([ASSUMPTION-01]
  // finding), so the user's Control release now arrives at the host.
  await f.page.keyboard.up('Control')
  await expect.poll(activePanel, { timeout: 5_000 }).toBe(b.panelId)
  await settle()
  expect(await activePanel()).toBe(b.panelId)
  expect(await switcher()).toBeNull()
})

test('T-E-005 the switcher over a focused terminal: Tab ×3 then Ctrl released commits, and the terminal receives no Tab (INV-05)', async () => {
  const editor = await f.editor({ x: 40, y: 80 })
  const terminal = await f.terminal({ x: 560, y: 80 })
  await tidy([editor.nodeId, terminal.nodeId])
  await clickNode(editor.nodeId)
  const screen = (await f.page.locator(`[data-node-id="${terminal.nodeId}"] .xterm-screen`).boundingBox())!
  await f.page.mouse.click(screen.x + screen.width / 2, screen.y + screen.height / 2)
  await expect.poll(activePanel).toBe(terminal.panelId)
  const screenText = () => f.page.evaluate((id) => window.__cateE2E!.terminalText(id), terminal.nodeId)
  await f.page.evaluate((id) => {
    const w = window as unknown as { __tabsSeen: number }
    w.__tabsSeen = 0
    const textarea = document.querySelector(`[data-node-id="${id}"] .xterm-helper-textarea`)!
    textarea.addEventListener('keydown', (event) => { if ((event as KeyboardEvent).key === 'Tab') w.__tabsSeen += 1 })
  }, terminal.nodeId)
  const textBefore = await screenText()
  await f.page.keyboard.down('Control')
  await f.page.keyboard.press('Tab')
  await expect.poll(async () => (await switcher())?.open).toBe(true)
  await f.page.keyboard.press('Tab')
  await f.page.keyboard.press('Tab')
  await f.page.keyboard.up('Control')
  await expect.poll(switcher).toBeNull()
  // A commit happened (two items: the editor is the other one), and no Tab reached the terminal.
  await expect.poll(activePanel, { timeout: 5_000 }).toBe(editor.panelId)
  expect(await f.page.evaluate(() => (window as unknown as { __tabsSeen: number }).__tabsSeen)).toBe(0)
  await settle()
  expect(await screenText()).toBe(textBefore)
})

test('T-E-006 the switcher driven from a focused browser guest: Control down, Tab, Tab, ArrowDown, Control up commits to the expected item and the page saw no Tab or ArrowDown ([ASSUMPTION-01])', async () => {
  const a = await f.editor({ x: 40, y: 80 })
  const b = await f.editor({ x: 560, y: 80 })
  const url = f.pageUrl('Guest')
  const c = await f.browser(url, { x: 1080, y: 80 })
  const d = await f.editor({ x: 40, y: 500 })
  const e = await f.editor({ x: 560, y: 500 })
  await tidy([a.nodeId, b.nodeId, c.nodeId, d.nodeId, e.nodeId])
  // Place the resized windows together. Opening at their original sizes can push later windows off-screen.
  await f.page.evaluate(ids => {
    ids.forEach((id, index) => window.__cateE2E!.moveNode(id, {
      x: 40 + (index % 3) * 520,
      y: 80 + Math.floor(index / 3) * 420,
    }))
  }, [a.nodeId, b.nodeId, c.nodeId, d.nodeId, e.nodeId])
  await clickNode(a.nodeId)
  await clickNode(b.nodeId)
  await clickNode(d.nodeId)
  await focusGuest(f, url, c.panelId)
  expect(await sendGuestKeys(f.app, url, [
    { type: 'keyDown', key: 'Control' },
    { type: 'keyDown', key: 'Tab', modifiers: ['control'] },
    { type: 'keyUp', key: 'Tab', modifiers: ['control'] },
    { type: 'keyDown', key: 'Tab', modifiers: ['control'] },
    { type: 'keyUp', key: 'Tab', modifiers: ['control'] },
    { type: 'keyDown', key: 'Down', modifiers: ['control'] },
    { type: 'keyUp', key: 'Down', modifiers: ['control'] },
  ])).toBe(true)
  await expect.poll(async () => (await switcher())?.open ?? false, { timeout: 5_000 }).toBe(true)
  const state = (await switcher())!
  // The first Tab opened on row 2 (d); the second Tab → b; Down → a.
  expect(state.items.length).toBeGreaterThanOrEqual(5)
  expect(state.items.slice(0, 4).map((item) => item.panelId)).toEqual([c.panelId, d.panelId, b.panelId, a.panelId])
  expect(state.items.map((item) => item.panelId)).toContain(e.panelId)
  expect(state.highlight).toBe(3)
  const expected = state.items[state.highlight]
  // After the hand-off the modifier release reaches the host ([ASSUMPTION-01] finding).
  await f.page.keyboard.up('Control')
  await expect.poll(switcher).toBeNull()
  await expect.poll(activePanel, { timeout: 5_000 }).toBe(expected.panelId)
  const keys = await guestEval<string>(f.app, url, 'JSON.stringify(window.__keys)')
  const seen = JSON.parse(keys ?? '[]') as string[]
  expect(seen).not.toContain('Tab')
  expect(seen).not.toContain('ArrowDown')
})

// ---------------------------------------------------------------------------
// Stage 13e — clicks behind the card, placement and the browser occluder
// ---------------------------------------------------------------------------

/** Open the switcher and return the card's box; the windows beside it are hit targets. */
async function openWithCard(): Promise<{ x: number; y: number; width: number; height: number }> {
  await holdOpen()
  await expect(f.page.locator('[data-testid="window-switcher"]')).toBeVisible()
  return (await f.page.locator('[data-switcher-card]').boundingBox())!
}

/** A point inside `nodeId`'s window that is not covered by the card, or null. */
async function pointBesideCard(nodeId: string, card: { x: number; y: number; width: number; height: number }): Promise<{ x: number; y: number } | null> {
  const rect = (await getNodeRect(f.page, nodeId))!
  const candidates = [
    { x: rect.x + 30, y: rect.y + rect.height - 30 },
    { x: rect.x + rect.width - 30, y: rect.y + rect.height - 30 },
    { x: rect.x + 30, y: rect.y + 30 },
    { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
  ]
  return candidates.find((p) => p.x < card.x || p.x > card.x + card.width || p.y < card.y || p.y > card.y + card.height) ?? null
}

test('T-E-019 clicking a plain window title beside the switcher commits to that window and frames it', async () => {
  const { a, b, c } = await threeVisited()
  // Park the camera so A sits in the bottom-left corner, clear of the centred card.
  await f.page.evaluate(() => { window.__cateE2E!.setZoom(0.8); window.__cateE2E!.setViewport({ x: 20, y: 380 }) })
  await settle()
  const card = await openWithCard()
  const title = f.page.locator(`[data-window-title="${a.panelId}"]`)
  await expect(title).toBeVisible()
  const bounds = (await title.boundingBox())!
  const x = bounds.x + 14
  expect(x).toBeLessThan(card.x)
  await f.page.mouse.click(x, bounds.y + bounds.height / 2)
  await expect.poll(switcher).toBeNull()
  await f.page.keyboard.up('Control')
  await expect.poll(activePanel, { timeout: 5_000 }).toBe(a.panelId)
  const settled = await settle()
  const info = await nodeInfo(a.nodeId)
  const expected = focusFraming({ origin: info.origin, size: info.size }, settled.containerSize)
  expect(Math.abs(settled.zoom - expected.zoom)).toBeLessThan(0.001)
  expect(Math.abs(settled.offset.x - expected.offset.x)).toBeLessThan(0.5)
  void b; void c
})

test('T-E-020 with the switcher open, clicking a context readout window beside the card closes the switcher, activates the readout and leaves the zoom unchanged', async () => {
  const { c } = await threeVisited()
  // A readout has no switcher item (REQ-015.3).
  const readoutPanel = await f.page.evaluate(() => window.__cateE2E!.createReadoutWindow({ x: 40, y: 500 }))
  expect(readoutPanel).toBeTruthy()
  const readoutNode = await f.page.waitForFunction((id) => window.__cateE2E!.nodes().find((n) => n.panelId === id)?.id ?? null, readoutPanel, { timeout: 10_000 })
    .then((h) => h.jsonValue() as Promise<string>)
  await tidy([c.nodeId, readoutNode])
  await clickNode(c.nodeId)
  // Placement can move the readout clear of an editor. Frame its actual
  // position beside the card before measuring the click target.
  await f.page.evaluate(id => {
    const h = window.__cateE2E!
    const { x, y } = h.nodes().find(node => node.id === id)!.origin
    h.setZoom(0.8, true)
    h.setViewport({ x: 60 - x * 0.8, y: 540 - y * 0.8 })
  }, readoutNode)
  await settle()
  await expect(f.page.locator(`[data-node-id="${readoutNode}"]`)).toBeInViewport({ ratio: 0.95 })
  const before = await viewport()
  const card = await openWithCard()
  expect((await switcher())!.items.some((item) => item.nodeId === readoutNode)).toBe(false)
  const point = await pointBesideCard(readoutNode, card)
  expect(point, 'the readout window must have a visible corner beside the card').not.toBeNull()
  await f.page.mouse.click(point!.x, point!.y)
  await expect.poll(switcher).toBeNull()
  await f.page.keyboard.up('Control')
  await expect.poll(async () => (await nodeInfo(readoutNode)).active).toBe(true)
  await settle()
  const after = await viewport()
  expect(after.zoom).toBe(before.zoom)
  expect(after.offset).toEqual(before.offset)
})

test('T-E-021 with the sidebar open the card is centred in the canvas container, not the window; a browser under the card has its live view hidden while the overlay is shown', async () => {
  const left = await f.editor({ x: 40, y: 80 })
  const url = f.pageUrl('under')
  const browser = await f.browser(url, { x: 500, y: 300 })
  await tidy([left.nodeId, browser.nodeId])
  // Under the centred card, but clear of the canvas toolbar and the corner map
  // (both occluders in their own right).
  await f.page.evaluate((id) => { const h = window.__cateE2E!; h.moveNode(id, { x: 450, y: 320 }); h.resizeNode(id, { width: 600, height: 360 }) }, browser.nodeId)
  // The browser must be the focused window: a canvas browser's live view only
  // shows while its window is focused, so that is the state the occluder changes.
  await clickNode(left.nodeId)
  await clickNode(browser.nodeId)
  // Only the left sidebar open, so the canvas area is inset unevenly.
  await f.page.evaluate(() => { const h = window.__cateE2E!; h.setSidebarHidden('left', false); h.setSidebarHidden('right', true) })
  await settle()
  const sidebar = await f.page.evaluate(() => window.__cateE2E!.sidebarState())
  expect(sidebar.leftHidden).toBe(false)
  expect(sidebar.rightHidden).toBe(true)
  const viewVisible = () => f.app.evaluate(({ BrowserWindow }, prefix) => {
    for (const win of BrowserWindow.getAllWindows()) {
      for (const child of win.contentView.children) {
        const view = child as unknown as { webContents?: Electron.WebContents; getVisible?: () => boolean }
        if (view.webContents && !view.webContents.isDestroyed() && view.webContents.getURL().startsWith(prefix)) return view.getVisible?.() ?? null
      }
    }
    return null
  }, url)
  await expect.poll(viewVisible, { timeout: 10_000 }).toBe(true)
  const card = await openWithCard()
  const area = (await f.page.locator('[data-canvas-area]').first().boundingBox())!
  const windowBox = await f.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  const cardCentre = { x: card.x + card.width / 2, y: card.y + card.height / 2 }
  // Centred in the canvas area (its containing block), not in the window.
  expect(Math.abs(cardCentre.x - (area.x + area.width / 2))).toBeLessThanOrEqual(2)
  expect(Math.abs(cardCentre.y - (area.y + area.height / 2))).toBeLessThanOrEqual(2)
  // The sidebar insets the canvas area unevenly, so the window centre is elsewhere.
  const leftInset = area.x
  const rightInset = windowBox.width - (area.x + area.width)
  expect(leftInset - rightInset).toBeGreaterThan(4)
  expect(Math.abs(cardCentre.x - windowBox.width / 2)).toBeGreaterThan(2)
  // The browser's live view (a WebContentsView in main) is hidden while the
  // occluder overlay is shown, and comes back once it closes.
  await expect.poll(viewVisible, { timeout: 5_000 }).toBe(false)
  await f.page.keyboard.press('Escape')
  await f.page.keyboard.up('Control')
  await expect.poll(switcher).toBeNull()
  await expect.poll(viewVisible, { timeout: 5_000 }).toBe(true)
})

for (const [width, height] of [[1200, 760], [2300, 1300]]) {
  test(`AUX-switcher-scroll the scrolled switcher list keeps whole rows and its bottom padding at ${width}x${height}`, async () => {
    const native = await f.app.browserWindow(f.page)
    await native.evaluate((win, size) => win.setBounds(size), { width, height })
    await expect.poll(() => native.evaluate(win => {
      const bounds = win.getBounds()
      return { width: bounds.width, height: bounds.height }
    })).toEqual({ width, height })
    await native.dispose()
    const editor = await f.editor({ x: 40, y: 80 })
    await f.page.evaluate((id) => {
      for (let i = 0; i < 25; i++) window.__cateE2E!.addEditorTab(id)
    }, editor.nodeId)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.switcherItemCount())).toBe(26)
    await holdOpen()
    for (let i = 0; i < 14; i++) await f.page.keyboard.press('Tab')
    await expect.poll(async () => (await switcher())?.highlight).toBe(15)
    const geometry = () => f.page.locator('[data-switcher-list]').evaluate(el => {
      const selected = el.querySelector('[aria-selected="true"]')!.getBoundingClientRect()
      const list = el.getBoundingClientRect()
      return { scroll: el.scrollTop, row: selected.height, bottom: list.bottom - selected.bottom }
    })
    await expect.poll(async () => {
      const { scroll, row, bottom } = await geometry()
      return row > 0 && scroll > 0
        && Math.abs(scroll / row - Math.round(scroll / row)) < 0.02
        && Math.abs(bottom - row / 4) < 0.5
    }, { message: 'scrolled highlight must align to whole rows with bottom padding' }).toBe(true)
    await f.page.keyboard.press('Escape')
    await f.page.keyboard.up('Control')
  })
}
