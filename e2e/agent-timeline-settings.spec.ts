// Agent timeline — model choice in AI Settings — Phase 26a (REQ-022)
// Test Plan: agent-ui-redesign §4.6.1
// A fresh hidden app with a local model list. The settings store and picker are real.
import { test, expect, type ElectronApplication } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'

let app: ElectronApplication

test.afterEach(async () => { if (app) await closeApp(app) })

test('T-E-26.1.16 turning Timeline off dims the picker and a model chosen after turning it back on survives reopening Settings', async () => {
  // Arrange a catalog without any provider credentials.
  const { electronApp, mainWindow: page } = await launchApp({ env: { PI_OFFLINE: '1' } })
  app = electronApp
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('coding:listModels')
    ipcMain.handle('coding:listModels', () => ['Large', 'Small'].map(id => ({
      id, label: id, provider: 'fixture', method: 'api_key', contextWindow: 8000, reasoning: false,
    })))
  })
  const open = () => page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'ai' }))
  const timeline = page.getByRole('switch', { name: 'Timeline' })
  const model = page.locator('[data-anchor="timeline-model"]').getByRole('button')
  await open()

  // Act through the switch and picker.
  await test.step('turn Timeline off', async () => {
    await expect(timeline).toBeChecked()
    await timeline.click()
    await expect(model).toBeDisabled()
    await expect(model).toHaveCSS('opacity', '0.4')
  })

  await test.step('turn Timeline on and choose Small', async () => {
    await timeline.click()
    await model.click()
    await page.locator('[data-model-picker]').getByRole('textbox').fill('Small')
    await page.locator('[data-model-picker]').getByRole('button', { name: /^Small/ }).click()
    await expect(model).toHaveText(/^Small/)
  })

  // Assert the explicit choice after a fresh mount.
  await test.step('close and reopen Settings', async () => {
    await page.keyboard.press('Escape')
    await expect(timeline).toBeHidden()
    await open()
    await expect(model).toHaveText(/^Small/)
  })
})
