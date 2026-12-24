// NO-TRACE: repro for the 30% canvas limit hiding distant windows on laptop screens.
import { expect, test } from '@playwright/test'
import { closeApp, launchApp, seedTerminal } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'

test('AUX-canvas-zoom a laptop user can zoom out to 10% to see distant windows and zoom back in', async () => {
  const { electronApp, mainWindow: page } = await launchApp()
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    const near = await seedTerminal(page)
    const far = await seedTerminal(page, { x: 850, y: 200 })
    await settleCamera(page)
    await page.evaluate(({ near, far }) => {
      const api = window.__cateE2E!
      api.moveNode(far, { x: 3500, y: 0 })
      api.moveNode(near, { x: 0, y: 0 })
      api.setZoom(0.3)
      const { width, height } = api.viewport().containerSize
      api.setViewport({ x: width / 2, y: height / 2 })
    }, { near, far })

    const level = page.locator('[data-toolbar-zoom-level]')
    const zoomOut = page.getByRole('button', { name: /^Zoom Out/ })
    const nearby = page.locator(`[data-node-id="${near}"]`)
    const distant = page.locator(`[data-node-id="${far}"]`)
    await expect(level).toHaveText('30%')
    await expect(nearby).toBeInViewport()
    await expect(distant).not.toBeInViewport()

    await test.step('Bring both windows into view', async () => {
      await zoomOut.click()
      await settleCamera(page)
      await expect(level).toHaveText('20%')
      await zoomOut.click()
      await settleCamera(page)
      await expect(level).toHaveText('10%')
      await expect(nearby).toBeInViewport({ ratio: 1 })
      await expect(distant).toBeInViewport({ ratio: 1 })
    })

    await test.step('Stop at 10% and zoom back in', async () => {
      await zoomOut.click()
      await settleCamera(page)
      await expect(level).toHaveText('10%')
      await page.getByRole('button', { name: /^Zoom In/ }).click()
      await settleCamera(page)
      await expect(level).toHaveText('20%')
    })
  } finally {
    await closeApp(electronApp)
  }
})
