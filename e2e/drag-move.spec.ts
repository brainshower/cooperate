// Canvas Window Drag — moving a window on the canvas: zoom-aware distance, ghost, hidden source, dead zone, undo — Phase: none, a smaller feature (REQ-001)
// Test Plan: canvas-window-drag §4.1
// Real mouse drags (page.mouse) on the built app, one app per test, closed in afterEach. Positions are
// read as canvas-space origins from the harness (__cateE2E.nodes()), which is invariant under sidebar
// width and camera offset; `before` is read just before the press, after any focus pan. The drag
// pipeline is src/renderer/drag/useDragOp.ts (4 px dead zone :34, :475; history pushed at drag start,
// runtime.ts:48); the same math is unit-tested in src/renderer/drag/__tests__/scenarios.test.tsx and
// geometry.test.ts. The harness turns CSS transitions off, so opacity and rects are final at once.
import { test, expect } from '@playwright/test'
import {
  launchApp,
  closeApp,
  seedTerminal,
  setZoom,
  titleBarCentre,
  getNodeRect,
  getNodeOrigin,
  waitForGhost,
  dragMouse,
  bringNodeIntoView,
  tabGrabPoint,
} from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
})

test.afterEach(async () => closeApp(app))

test('T-E-001 a window dragged by its tab at zoom 1 moves by the pointer distance', async () => {
  const nodeId = await seedTerminal(page, { x: 400, y: 300 })
  const before = await getNodeOrigin(page, nodeId)
  const grab = await titleBarCentre(page, nodeId)
  await dragMouse(page, grab!, { x: grab!.x + 200, y: grab!.y + 150 })
  await expect.poll(async () => (await getNodeOrigin(page, nodeId))!.x - before!.x).toBeCloseTo(200, -1)
  const after = await getNodeOrigin(page, nodeId)
  expect(after!.y - before!.y).toBeCloseTo(150, -1)
})

test('T-E-002 at zoom 0.5 a dragged window moves by the pointer distance ÷ zoom', async () => {
  const nodeId = await seedTerminal(page, { x: 400, y: 300 })
  await setZoom(page, 0.5)
  expect((await settleCamera(page)).zoom).toBe(0.5)
  // At zoom 0.5 a node seeded near the canvas origin renders behind the app's
  // top chrome, so the press landed on a toolbar icon and the drag never
  // started. Park it somewhere reachable and take the grab point from the tab's
  // own rect, both of which hold at any zoom.
  await bringNodeIntoView(page, nodeId)
  const grab = await tabGrabPoint(page, nodeId)
  const before = await getNodeOrigin(page, nodeId)
  await dragMouse(page, grab, { x: grab.x + 100, y: grab.y + 60 })
  await expect.poll(async () => (await getNodeOrigin(page, nodeId))!.x - before!.x).toBeCloseTo(200, -1)
  const after = await getNodeOrigin(page, nodeId)
  expect(after!.y - before!.y).toBeCloseTo(120, -1)
})

test('T-E-003 at zoom 2 a dragged window moves by the pointer distance ÷ zoom', async () => {
  const nodeId = await seedTerminal(page, { x: 400, y: 300 })
  await setZoom(page, 2)
  expect((await settleCamera(page)).zoom).toBe(2)
  // Same treatment as zoom 0.5. This one happened to engage with the old fixed
  // grab offset, but only by luck of where a doubled node lands.
  await bringNodeIntoView(page, nodeId)
  const grab = await tabGrabPoint(page, nodeId)
  const before = await getNodeOrigin(page, nodeId)
  await dragMouse(page, grab, { x: grab.x + 200, y: grab.y + 100 })
  await expect.poll(async () => (await getNodeOrigin(page, nodeId))!.x - before!.x).toBeCloseTo(100, -1)
  const after = await getNodeOrigin(page, nodeId)
  expect(after!.y - before!.y).toBeCloseTo(50, -1)
})

test('T-E-004 the drag ghost follows the pointer, keeping the grab offset', async () => {
  const nodeId = await seedTerminal(page, { x: 400, y: 300 })
  const rect = await getNodeRect(page, nodeId)
  expect(rect).not.toBeNull()
  const grabOffset = { x: 50, y: 6 }
  const grabPoint = { x: rect!.x + grabOffset.x, y: rect!.y + grabOffset.y }
  await page.mouse.move(grabPoint.x, grabPoint.y)
  await page.mouse.down()
  await page.mouse.move(grabPoint.x + 250, grabPoint.y + 180, { steps: 15 })
  const ghost = await waitForGhost(page)
  expect(ghost).not.toBeNull()
  const cursorNow = { x: grabPoint.x + 250, y: grabPoint.y + 180 }
  // Ghost top-left = cursor - grabOffset (at zoom 1). Allow 2px slop for the
  // overlay's borders/padding rounding.
  expect(Math.abs(ghost!.x - (cursorNow.x - grabOffset.x))).toBeLessThan(3)
  expect(Math.abs(ghost!.y - (cursorNow.y - grabOffset.y))).toBeLessThan(3)
  await page.mouse.up()
})

test('T-E-005 the dragged window is hidden while the drag is live', async () => {
  const nodeId = await seedTerminal(page, { x: 400, y: 300 })
  const grab = await titleBarCentre(page, nodeId)
  await page.mouse.move(grab!.x, grab!.y)
  await page.mouse.down()
  await page.mouse.move(grab!.x + 100, grab!.y + 80, { steps: 10 })
  await expect(page.locator(`[data-node-id="${nodeId}"]`)).toHaveCSS('opacity', '0')
  await page.mouse.up()
})

test('T-E-006 a press that moves less than the 4 px dead zone does not move the window', async () => {
  const nodeId = await seedTerminal(page, { x: 400, y: 300 })
  const before = await getNodeOrigin(page, nodeId)
  const grab = await titleBarCentre(page, nodeId)
  await dragMouse(page, grab!, { x: grab!.x + 2, y: grab!.y + 1 })
  // A drag that armed would have moved the node synchronously on mouseup (commit.ts,
  // canvas-reposition), so there is nothing to wait for; this margin is the only guard.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- "nothing happened" has no signal; see above
  await page.waitForTimeout(80)
  const after = await getNodeOrigin(page, nodeId)
  expect(after!.x).toBeCloseTo(before!.x, 1)
  expect(after!.y).toBeCloseTo(before!.y, 1)
})

test('T-E-007 undo puts a dragged window back where it was', {
  annotation: { type: 'requirement', description: 'REQ-001: When the user undoes a window drag on the canvas, the window shall return to its starting position.' },
}, async () => {
  const nodeId = await seedTerminal(page, { x: 400, y: 300 })
  const before = await getNodeOrigin(page, nodeId)
  const grab = await titleBarCentre(page, nodeId)
  await dragMouse(page, grab!, { x: grab!.x + 200, y: grab!.y + 150 })
  await expect.poll(async () => (await getNodeOrigin(page, nodeId))!.x - before!.x).toBeCloseTo(200, -1)
  // The dragged terminal has focus and owns Ctrl+Z on Linux.
  await page.keyboard.press('ControlOrMeta+Escape')
  await page.keyboard.press('ControlOrMeta+Z')
  await expect.poll(async () => (await getNodeOrigin(page, nodeId))!.x).toBeCloseTo(before!.x, 0)
  const restored = await getNodeOrigin(page, nodeId)
  expect(restored!.x).toBeCloseTo(before!.x, 0)
  expect(restored!.y).toBeCloseTo(before!.y, 0)
})
