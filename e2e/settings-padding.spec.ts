// NO-TRACE: repro for canvas section styles removing Voice padding and preventing scrolling.
// Measure the rendered Speech services row inside the scrollport, excluding any scrollbar.
import { test, expect, type ElectronApplication } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'

let app: ElectronApplication

test.afterEach(async () => closeApp(app))

for (const [size, width, inset] of [['normal', 1150, 44], ['compact', 850, 28]] as const) {
  test(`AUX-settings-padding-${size} Voice keeps equal side margins in the ${size} dialog`, async () => {
    // Arrange a hidden window on the desired side of the dialog breakpoint.
    const { electronApp, mainWindow: page } = await launchApp({ env: { PI_OFFLINE: '1' } })
    app = electronApp
    const native = await app.browserWindow(page)
    await native.evaluate((win, width) => win.setBounds({ width, height: 800 }), width)
    await native.dispose()
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'general' }))
    const dialog = page.getByRole('dialog')

    // Act through settings navigation.
    await dialog.getByRole('button', { name: 'Voice', exact: true }).click()

    // Assert actual geometry. The panel's computed padding was correct even in the broken layout.
    const row = dialog.locator('[data-anchor="speech-services"]')
    await expect(row).toBeVisible()
    await expect.poll(() => row.evaluate(el => {
      const panel = el.closest('main')!
      const left = panel.getBoundingClientRect().left + panel.clientLeft
      const rect = el.getBoundingClientRect()
      return [Math.round(rect.left - left), Math.round(left + panel.clientWidth - rect.right)]
    })).toEqual([inset, inset])
  })
}

test('AUX-settings-voice-scroll the mouse wheel reaches Dictation and returns to the Voice heading', async () => {
  // Arrange a long settings page above the workspace canvas.
  const { electronApp, mainWindow: page } = await launchApp({ env: { PI_OFFLINE: '1' } })
  app = electronApp
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'voice' }))
  const panel = page.getByRole('dialog').getByRole('main')
  const heading = panel.getByRole('heading', { name: 'Voice', exact: true })
  const dictation = panel.getByText('Dictation', { exact: true })
  await expect(heading).toBeInViewport()
  await expect(dictation).toBeVisible()
  await expect(dictation).not.toBeInViewport()

  // Act and assert on the visible content at each end of the scrollport.
  await test.step('Wheel down to the last shortcut', async () => {
    await panel.hover()
    await page.mouse.wheel(0, 5000)
    await expect(dictation).toBeInViewport()
    await expect(heading).not.toBeInViewport()
  })

  await test.step('Wheel back to the top', async () => {
    await page.mouse.wheel(0, -5000)
    await expect(heading).toBeInViewport()
    await expect(dictation).not.toBeInViewport()
  })
})
