// Canvas Window Drag — the dock-split drop indicator stays inside the canvas, never over the left sidebar — Phase: none, a smaller feature (REQ-002)
// Test Plan: canvas-window-drag §4.1
// Regression test for the indicator painting over the sidebar; last repaired in Window Relations GAP-031.
// A real mouse drag (page.mouse) on the built app, one app per test, closed in afterEach. The indicator
// is drawn from the target stack's rect and clamped to its canvas container (src/renderer/drag/Overlay.tsx:246,
// clampToClip :268, lookupStackRect :291). The drop target kind is read from the harness's dragSnapshot.
import { test, expect } from '@playwright/test'
import {
  launchApp,
  closeApp,
  seedTerminal,
  resetViewport,
  titleBarCentre,
  getNodeRect,
} from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
  // The docked left sidebar ([data-app-sidebar="left"], App.tsx:415) is a real flex
  // item, so the canvas container starts at its right edge; the sidebar is the region
  // the drop indicator must not paint over. Make sure it is shown (Files open).
  await page.evaluate(() => window.__cateE2E!.setActiveLeftSidebarView('explorer'))
  await expect.poll(() => page.evaluate(() => document.querySelector('[data-app-sidebar="left"]')!.getBoundingClientRect().width), {
    message: 'the sidebar has a real width the indicator could cover',
  }).toBeGreaterThan(16)
  await resetViewport(page)
})

test.afterEach(async () => closeApp(app))

// The split/zone drop indicator is drawn from the target stack's
// getBoundingClientRect, which ignores the canvas's `overflow-clip`. So a node
// sitting past the canvas's left edge (its left clipped under the sidebar) yields
// an indicator rect that extends under the sidebar, and it's portaled to
// document.body at z-index 10000 with no clipping. The fix clamps the indicator
// to the stack's canvas container, so it can never paint over the sidebar.
test('T-E-013 the dock-split indicator is clamped to the canvas, never over the sidebar', async () => {
  // Target node whose origin is LEFT of the canvas edge (negative canvas-x): its
  // DOM rect — and its mini-dock drop-zone rect — extend under the sidebar. Its
  // left edge sits 4 px inside the window, so the press point (+12) is on the
  // sidebar, not off-screen, whatever the sidebar's width.
  const sidebarRight = await page.evaluate(() => document.querySelector('[data-app-sidebar="left"]')!.getBoundingClientRect().right)
  const canvasLeft = (await page.locator('[data-canvas-container]').first().boundingBox())!.x
  const target = await seedTerminal(page, { x: 4 - canvasLeft, y: 420 })
  const source = await seedTerminal(page, { x: 700, y: 420 })
  // Re-pin the camera once the seeding's auto-focus pans have finished.
  await settleCamera(page)
  await resetViewport(page)

  const tRect = await getNodeRect(page, target)
  expect(tRect!.x + 12, 'the press point is over the sidebar').toBeLessThan(sidebarRight)
  expect(tRect!.x + 12).toBeGreaterThanOrEqual(0)
  const grab = await titleBarCentre(page, source)
  // Aim at the target's real left edge (+12px) → dock-split-left of its mini-dock.
  // That x is under the sidebar, but resolveDockHit uses registered zone rects,
  // not elementFromPoint, so the drop still resolves there.
  await page.mouse.move(grab!.x, grab!.y)
  await page.mouse.down()
  await page.mouse.move(tRect!.x + 12, tRect!.y + tRect!.height / 2, { steps: 25 })
  // The left-split indicator is up: the drop resolved to the target's left edge. The window has
  // one drag overlay, so there is exactly one ghost and one indicator.
  const indicator = page.locator('[data-drag-indicator]')
  await expect(indicator).toHaveAttribute('data-drag-indicator', 'split-left', { timeout: 2000 })
  await expect(indicator).toHaveCount(1)
  await expect(page.locator('[data-drag-overlay-ghost="true"]')).toHaveCount(1)
  expect(await page.evaluate(() => window.__cateE2E!.dragSnapshot().targetKind)).toBe('dock-split')

  const indicatorLeft = (await indicator.boundingBox())!.x
  await page.mouse.up()

  // The indicator's left edge is clamped to the canvas edge (= the sidebar's right
  // edge), so it never paints over the sidebar.
  expect(indicatorLeft).toBeGreaterThanOrEqual(sidebarRight - 1)
})
