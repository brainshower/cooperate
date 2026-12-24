// Canvas Window Drag — a window dragged out of the main window detaches into its own window — Phase: none, a smaller feature (REQ-003)
// Test Plan: canvas-window-drag §4.1
// Real mouse drags (page.mouse) on the built app, one app per test, closed in afterEach. A release
// outside the window resolves to a detach target (src/renderer/drag/resolve.ts) and main opens a
// dock window for the panel (src/main/ipc/dragHandlers.ts:69, DRAG_DETACH). The refusal while the
// main window is in fullscreen is unit-tested (src/renderer/drag/commit.test.ts, "detach refused").
import { test, expect } from '@playwright/test'
import {
  launchApp,
  closeApp,
  seedTerminal,
  resetViewport,
  titleBarCentre,
  getNodeOrigin,
} from './fixtures/electron-app'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
  await resetViewport(page)
})

test.afterEach(async () => closeApp(app))

test('T-E-014 a window dragged past the main window\'s edge detaches into a new panel window', async () => {
  // Precondition: detach is refused while the main window is fullscreen (unit-tested), and the
  // e2e windows are never fullscreen.
  expect(await page.evaluate(() => window.electronAPI?.isMainWindowFullscreen?.() ?? false), 'the main window is not fullscreen').toBe(false)

  const nodeId = await seedTerminal(page, { x: 300, y: 200 })
  const panelId = await page.evaluate((id) => window.__cateE2E!.nodes().find((n) => n.id === id)!.panelId, nodeId)
  const grab = await titleBarCentre(page, nodeId)
  expect(grab).not.toBeNull()

  const initialWindowCount = app.windows().length
  const innerSize = await page.evaluate(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }))

  // Drag PAST the right edge so the controller flips into cross-window mode,
  // then release outside the window to trigger detach. Detach only fires if the
  // LAST move the renderer processes is outside the window. Interpolated steps
  // across the edge get coalesced/dropped under CI load, so the final registered
  // position can land back inside and no detach happens. Instead arm with a small
  // move, then jump to firmly outside in a SINGLE discrete event — that one move
  // crosses the boundary and is the last thing resolved before release.
  await page.mouse.move(grab!.x, grab!.y)
  await page.mouse.down()
  await page.mouse.move(grab!.x + 100, grab!.y, { steps: 10 })
  await page.mouse.move(innerSize.w + 120, grab!.y)
  // Hold outside before releasing. Kept from the test's history: a loaded runner
  // needed more than a couple of frames here. The renderer flushes the last move on
  // mouseup (useDragOp.ts settlePendingMove), so no app signal marks "outside" sooner.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- hold outside the window before release; no signal (see above)
  await page.waitForTimeout(300)
  await page.mouse.up()

  // A new window should appear. Detach is async (IPC roundtrip + native window
  // creation), and that chain can take well over a second on a busy runner, so
  // poll for the window instead of racing a fixed sleep.
  await expect
    .poll(() => app.windows().length, { timeout: 12000 })
    .toBeGreaterThan(initialWindowCount)
  // The new window is a panel (dock) window, and it holds the dragged terminal.
  await expect.poll(() => app.windows().some((w) => w.url().includes('type=dock'))).toBe(true)
  const detached = app.windows().find((w) => w.url().includes('type=dock'))!
  await expect(detached.locator(`[data-dock-panel-id="${panelId}"]`)).toBeVisible({ timeout: 10_000 })

  // The source canvas-node is removed on a successful detach.
  await expect(page.locator(`[data-node-id="${nodeId}"]`)).toHaveCount(0, { timeout: 4000 })
})

test('T-E-015 a drag released inside the main window does not detach', async () => {
  const initialCount = app.windows().length
  const nodeId = await seedTerminal(page, { x: 300, y: 200 })
  const before = await getNodeOrigin(page, nodeId)
  const grab = await titleBarCentre(page, nodeId)
  // Stay safely inside the window during the whole drag.
  await page.mouse.move(grab!.x, grab!.y)
  await page.mouse.down()
  await page.mouse.move(grab!.x + 200, grab!.y + 150, { steps: 12 })
  await page.mouse.up()
  // The drop committed as a move on the canvas (the node is where it was released),
  // which is the commit a detach would have replaced, so no window can still be coming.
  await expect.poll(async () => (await getNodeOrigin(page, nodeId))!.x - before!.x).toBeCloseTo(200, -1)
  await expect(page.locator(`[data-node-id="${nodeId}"]`)).toHaveCount(1)
  expect(app.windows()).toHaveLength(initialCount)
})
