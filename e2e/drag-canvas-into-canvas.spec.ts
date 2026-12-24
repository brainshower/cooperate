// Canvas Window Drag — a canvas panel is refused by a window's mini-dock and stays in the workspace dock — Phase: none, a smaller feature (REQ-002)
// Test Plan: canvas-window-drag §4.1
// Real mouse drags (page.mouse) on the built app, one app per test, closed in afterEach. Nodes are
// seeded and placed through the harness (__cateE2E); the drop is resolved by the app's own hit test
// (src/renderer/drag/resolve.ts): a mini-dock excludes canvas panels (CanvasNode.tsx:500,
// CANVAS_EXCLUDED_TYPES) and commit.ts:70 refuses a canvas-on-canvas add. One drag overlay per window
// (WindowChrome), so the ghost is one element.
// The terminal that does dock the same way is T-E-008 in drag-split.spec.ts.
import { test, expect } from '@playwright/test'
import {
  launchApp,
  closeApp,
  seedTerminal,
  resetViewport,
  getNodeRect,
} from './fixtures/electron-app'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
  // Collapse the left sidebar. It's a real flex item that PUSHES the canvas now
  // (#295), stealing ~260px of width — enough that a node seeded at canvas x=700
  // has its centre fall off the right window edge, so a drop aimed there misses
  // the mini-dock. Collapsing restores the wide canvas these geometry tests need.
  await page.evaluate(() => window.__cateE2E!.setActiveLeftSidebarView(null))
  await resetViewport(page)
})

test.afterEach(async () => closeApp(app))

test('T-E-012 a canvas tab dropped on a window\'s tab bar is refused and stays in the workspace dock', async () => {
  // Canvas panels live in the workspace dock, never inside canvas nodes. The positive control
  // (a terminal docks the same way) is drag-split.spec.ts T-E-008.
  // Drag a real workspace canvas tab over a terminal's mini-dock.
  const target = await seedTerminal(page, { x: 700, y: 200 })
  const original = await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
  // A window with one canvas shows no tab bar (DockTabStack hideCanvasTabBar), so the second canvas
  // is arranged through the harness; with two canvases the dock's tab bar is back.
  await page.evaluate(() => void window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).not.toBe(original)
  const source = await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
  await page.locator(`[data-tab-panel-id="${original}"]`).click()
  const sourceTab = page.locator(`[data-tab-panel-id="${source}"]`)
  const sourceBox = (await sourceTab.boundingBox())!
  const grab = { x: sourceBox.x + sourceBox.width / 2, y: sourceBox.y + sourceBox.height / 2 }
  const tRect = await getNodeRect(page, target)
  // Aim at the target's tab-bar (would be 'tab' drop for a non-canvas source).
  const dropPoint = { x: tRect!.x + tRect!.width / 2, y: tRect!.y + 10 }
  const ghost = page.locator('[data-drag-overlay-ghost="true"]')
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  await page.mouse.move(dropPoint.x, dropPoint.y, { steps: 20 })
  // The drag is live over the target (its ghost follows the pointer), so the refusal below is
  // the app's answer, not a press that never started a drag. The window draws exactly one ghost.
  await expect(ghost).toHaveCount(1)
  await page.mouse.up()
  await expect(ghost).toHaveCount(0)

  await expect(sourceTab).toBeVisible()
  await expect(page.locator(`[data-node-id="${target}"] [data-tab-panel-id="${source}"]`)).toHaveCount(0)
  await sourceTab.click()
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).toBe(source)
})
