// Gesture lock recovery — a stranded `canvas-interacting` lock heals via the watchdog — Phase: none, a smaller feature
// NO-TRACE: no numbered Test Plan case; the watchdog is discussed in the Phase 10 tech-debt docs but
// not as a case. A stranded lock used to wedge canvas input for the rest of the session — panels
// stopped scrolling, the canvas stopped panning, click-to-focus stopped, while edge/dock resize kept
// working — until an app restart cleared it, because a refcounted lock can only be released by the
// owner that took it and that owner's release closure was gone. The watchdog is the recovery net;
// this drives the real app: strand the lock, confirm drags are refused while held, then confirm the
// app heals itself and drags work again — no restart.

import { test, expect } from '@playwright/test'
import { launchApp, closeApp, seedTerminal, getNodeRect } from './fixtures/electron-app'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
})

test.afterEach(async () => closeApp(app))

const lockHeld = (p: Page) =>
  p.evaluate(() => document.body.classList.contains('canvas-interacting'))

/** Drag the node by its grab strip; returns how far it actually moved. */
async function dragNode(p: Page, nodeId: string, dx: number): Promise<number> {
  const before = await getNodeRect(p, nodeId)
  if (!before) throw new Error('node has no rect')
  await p.mouse.move(before.x + before.width / 2, before.y + 6)
  await p.mouse.down()
  await p.mouse.move(before.x + before.width / 2 + dx, before.y + 6, { steps: 10 })
  await p.mouse.up()
  await p.waitForTimeout(250)
  const after = await getNodeRect(p, nodeId)
  return after ? after.x - before.x : 0
}

test('AUX-gesture-lock-recovery a stranded gesture lock recovers without restarting the app', async () => {
  const nodeId = await seedTerminal(page, { x: 200, y: 200 })
  expect(await lockHeld(page)).toBe(false)
  expect(await dragNode(page, nodeId, 100)).toBeGreaterThan(50)

  // Strand the lock the way a leaked gesture owner does.
  await page.evaluate(() => document.body.classList.add('canvas-interacting'))
  expect(await lockHeld(page)).toBe(true)

  // While held, useDragOp refuses to start a drag — this is the wedged state.
  // (Checked immediately, before the watchdog's idle grace elapses.)
  const wedgedBefore = await getNodeRect(page, nodeId)
  await page.mouse.move(wedgedBefore!.x + wedgedBefore!.width / 2, wedgedBefore!.y + 6)
  await page.mouse.down()
  await page.mouse.move(wedgedBefore!.x + wedgedBefore!.width / 2 + 100, wedgedBefore!.y + 6, { steps: 4 })
  // A drag leaves the node's origin alone until the drop, so read the drag state itself.
  expect((await page.evaluate(() => window.__cateE2E!.dragSnapshot())).isDragging, 'no drag starts while the lock is held').toBe(false)
  await page.mouse.up()

  // The watchdog notices the pointer is idle while the lock is still held.
  await expect.poll(() => lockHeld(page), { timeout: 6000 }).toBe(false)

  // Input is live again — no restart involved.
  expect(await dragNode(page, nodeId, 100)).toBeGreaterThan(50)
})
