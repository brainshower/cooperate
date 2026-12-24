// NO-TRACE: regression coverage for the approved hold-Space canvas panning plan.
import { expect, test } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { settleCamera } from './fixtures/camera'
import { closeApp, launchApp, seedTerminal } from './fixtures/electron-app'

let app: ElectronApplication | undefined

test.afterEach(async () => {
  if (app) await closeApp(app)
  app = undefined
})

test('AUX-canvas-space-pan Space temporarily pans over a panel and selection resumes on release', {
  annotation: [
    { type: 'requirement', description: 'REQ-012: While Space is held, the canvas shall pan on a primary mouse drag.' },
    { type: 'requirement', description: 'REQ-012: When Space is released, the canvas shall resume the selected tool for the next press.' },
  ],
}, async () => {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  const id = await seedTerminal(page)
  await settleCamera(page)
  await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
  const node = page.getByTestId(`canvas-node-${id}`)
  await expect(node).toBeVisible()
  const box = (await node.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const cursor = () => page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y)
    return element && getComputedStyle(element).cursor
  }, point)
  const canvasState = () => page.evaluate(nodeId => {
    const app = window.__cateE2E!
    const panel = app.nodes().find(node => node.id === nodeId)
    return { offset: app.viewport().offset, origin: panel?.origin, active: panel?.active }
  }, id)
  const before = await canvasState()
  await expect(node).toHaveAttribute('data-node-active', 'false')

  await page.keyboard.down('Space')
  await expect.poll(cursor).toBe('grab')
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 24, point.y + 16)
  await expect.poll(cursor).toBe('grabbing')
  await page.keyboard.up('Space')
  await page.mouse.move(point.x + 48, point.y + 32)
  await page.mouse.up()

  await expect.poll(canvasState).toStrictEqual({
    offset: { x: before.offset.x + 48, y: before.offset.y + 32 },
    origin: before.origin,
    active: false,
  })
  await expect.poll(cursor).not.toBe('grab')
  await page.mouse.click(point.x + 48, point.y + 32)
  await expect(node).toHaveAttribute('data-node-active', 'true')
})

test('AUX-canvas-tool-toggle one toolbar button clicks between Select and Hand', {
  annotation: {
    type: 'requirement',
    description: 'REQ-012: The canvas toolbar shall offer a single button for switching between Select and Hand.',
  },
}, async () => {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  const toggle = page.getByTestId('canvas-tool-toggle').filter({ visible: true })

  await test.step('Switch tools using the single toolbar button', async () => {
    await expect(toggle).toHaveCount(1)
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })

  await test.step('Hold Space to pan after a mouse click', async () => {
    await page.keyboard.down('Space')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.up('Space')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })

  await test.step('Use Space to activate the keyboard-focused button', async () => {
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Space')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  })
})
