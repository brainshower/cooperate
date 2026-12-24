// Canvas Window Drag — dropping a window on another window's mini-dock: tab, split left, split top, or (body centre) no dock — Phase: none, a smaller feature (REQ-002)
// Test Plan: canvas-window-drag §4.1
// Real mouse drags (page.mouse) on the built app, one app per test, closed in afterEach. Two terminals
// are seeded, placed and sized through the harness. The drop band is the app's own
// (src/renderer/drag/registry.ts:54 resolveDropEdge: the top 38 px tab-bar band tabs; edge strips
// of 12% of the side, at most 60 px, split; the rest falls through to a canvas move, resolve.ts:201).
// The bands themselves are unit-tested in src/renderer/drag/resolve.test.ts.
import { test, expect } from '@playwright/test'
import {
  launchApp,
  closeApp,
  seedTerminal,
  resetViewport,
  setZoom,
  titleBarCentre,
  getNodeRect,
  dragMouse,
  getNodeOrigin,
} from './fixtures/electron-app'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
  // Collapse the left sidebar. It's now a real flex item that PUSHES the canvas
  // (it used to overlay it), stealing ~260px of canvas width. With it open, a
  // node seeded at canvas x=1000 renders off the right window edge, so edge-drops
  // onto it miss. Collapsing restores the wide canvas these geometry tests assume.
  await page.evaluate(() => window.__cateE2E!.setActiveLeftSidebarView(null))
  await resetViewport(page)
})

test.afterEach(async () => closeApp(app))

/** The tab-bar rects of a node's leaf stacks, and the tab panel ids inside it.
 *  `.dock-tab-bar` is the class every leaf stack's tab bar carries (DockTabStack.tsx:286);
 *  one bar per leaf stack, in layout order. */
async function nodeStacks(p: Page, nodeId: string) {
  return p.evaluate((id) => {
    const el = document.querySelector(`[data-node-id="${id}"]`)
    const bars = [...(el?.querySelectorAll('.dock-tab-bar') ?? [])].map((bar) => { const r = bar.getBoundingClientRect(); return { x: r.x, y: r.y } })
    const tabs = [...(el?.querySelectorAll('[data-dock-panel-id]') ?? [])].map((t) => t.getAttribute('data-dock-panel-id'))
    return { bars, tabs }
  }, nodeId)
}
const panelOf = (p: Page, nodeId: string) => p.evaluate((id) => window.__cateE2E!.nodes().find((n) => n.id === id)!.panelId, nodeId)

async function seedTwoTerminals(p: Page): Promise<{ a: string; b: string }> {
  // Two side-by-side nodes that fit inside the 1200px e2e window, so every drop
  // point lands on the target rather than off-window (which would detach).
  const a = await seedTerminal(p, { x: 40, y: 100 })
  const b = await seedTerminal(p, { x: 600, y: 100 })
  await p.evaluate(({ a, b }) => {
    const h = window.__cateE2E!
    h.moveNode(a, { x: 40, y: 100 }); h.resizeNode(a, { width: 460, height: 400 })
    h.moveNode(b, { x: 600, y: 100 }); h.resizeNode(b, { width: 460, height: 400 })
    h.resetViewport()
  }, { a, b })
  // eslint-disable-next-line playwright/no-wait-for-timeout -- the store moves and resizes the nodes at once; this lets their DOM rects follow. No signal marks that render, and each test's expectOverNode check fails loudly if it hadn't happened
  await p.waitForTimeout(200)
  return { a, b }
}

/** Fail loudly if a drop point is not over the target node. */
async function expectOverNode(p: Page, point: { x: number; y: number }, nodeId: string) {
  expect(await p.evaluate(({ point, nodeId }) => !!document.elementFromPoint(point.x, point.y)?.closest(`[data-node-id="${nodeId}"]`), { point, nodeId }), 'drop point is over the target').toBe(true)
}

test('T-E-008 a window dropped on another\'s tab-bar band becomes a tab in its one stack', async () => {
  const { a, b } = await seedTwoTerminals(page)
  const aGrab = await titleBarCentre(page, a)
  const bRect = await getNodeRect(page, b)
  // Aim at top 20px of target = tab-bar zone (resolveDropEdge returns 'center').
  const dropPoint = { x: bRect!.x + bRect!.width / 2, y: bRect!.y + 10 }
  const aPanel = await panelOf(page, a)
  await expectOverNode(page, dropPoint, b)
  await dragMouse(page, aGrab!, dropPoint, { steps: 25, pauseAtEnd: 50 })
  // Source canvas-node a should be removed (it became a tab inside b's stack).
  await expect(page.locator(`[data-node-id="${a}"]`)).toHaveCount(0)
  const stacks = await nodeStacks(page, b)
  expect(stacks.tabs).toContain(aPanel)
  expect(stacks.bars, 'one stack, not a split').toHaveLength(1)
})

test('T-E-009 a window dropped on another\'s left edge splits it side by side, the dragged panel on the left', async () => {
  const { a, b } = await seedTwoTerminals(page)
  const aGrab = await titleBarCentre(page, a)
  const bRect = await getNodeRect(page, b)
  // Left ~12% strip — below the tab-bar height.
  const dropPoint = { x: bRect!.x + 12, y: bRect!.y + bRect!.height / 2 }
  const aPanel = await panelOf(page, a)
  await expectOverNode(page, dropPoint, b)
  await dragMouse(page, aGrab!, dropPoint, { steps: 25, pauseAtEnd: 50 })
  await expect(page.locator(`[data-node-id="${a}"]`)).toHaveCount(0)
  // b's mini-dock now has two leaf stacks side by side, the source on the left.
  const { bars, tabs } = await nodeStacks(page, b)
  expect(tabs).toContain(aPanel)
  expect(bars).toHaveLength(2)
  expect(Math.abs(bars[0].y - bars[1].y), 'side by side').toBeLessThan(2)
  expect(Math.abs(bars[0].x - bars[1].x)).toBeGreaterThan(20)
  expect(tabs[0], 'the source is the left stack').toBe(aPanel)
})

test('T-E-010 a window dropped on another\'s top edge splits it one above the other, the dragged panel on top', async () => {
  const { a, b } = await seedTwoTerminals(page)
  const aGrab = await titleBarCentre(page, a)
  const bRect = await getNodeRect(page, b)
  // Top edge zone — but resolveDropEdge: y<38 returns 'center' (tab-bar).
  // To hit 'top' split we need y > 38 and inside the top ~12% strip — for a
  // typical 400px tall node, the top strip is ~48px. So aim at y=44ish (just
  // past the tab bar but still in the top split zone).
  const dropPoint = { x: bRect!.x + bRect!.width / 2, y: bRect!.y + 44 }
  const aPanel = await panelOf(page, a)
  await expectOverNode(page, dropPoint, b)
  await dragMouse(page, aGrab!, dropPoint, { steps: 25, pauseAtEnd: 50 })
  await expect(page.locator(`[data-node-id="${a}"]`)).toHaveCount(0)
  // b's mini-dock now has two leaf stacks one above the other, the source on top.
  const { bars, tabs } = await nodeStacks(page, b)
  expect(bars).toHaveLength(2)
  expect(Math.abs(bars[0].x - bars[1].x), 'stacked').toBeLessThan(2)
  expect(Math.abs(bars[0].y - bars[1].y)).toBeGreaterThan(20)
  expect(tabs[0], 'the source is the top stack').toBe(aPanel)
})

test('T-E-011 a window dropped on another\'s body centre moves on the canvas and docks nothing', async () => {
  const { a, b } = await seedTwoTerminals(page)
  // Zoom out (and re-zero the offset) so B sits well inside the window with its
  // vertical centre far below the 38px tab-bar drop band.
  await setZoom(page, 0.6)
  await resetViewport(page)
  const aGrab = await titleBarCentre(page, a)
  const bRect = await getNodeRect(page, b)
  // Mid-body — outside the 12% edge strips AND below the tab-bar.
  const dropPoint = { x: bRect!.x + bRect!.width / 2, y: bRect!.y + bRect!.height / 2 }
  await expectOverNode(page, dropPoint, b)
  const before = await getNodeOrigin(page, a)
  await dragMouse(page, aGrab!, dropPoint, { steps: 25, pauseAtEnd: 50 })
  // The drop committed as a canvas move: A is now where it was released...
  await expect.poll(async () => (await getNodeOrigin(page, a))!.x - before!.x).toBeGreaterThan(100)
  // ...and is still its own window, not docked into B.
  await expect(page.locator(`[data-node-id="${a}"]`)).toHaveCount(1)
  expect((await nodeStacks(page, b)).bars).toHaveLength(1)
})
