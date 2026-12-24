// Welcome dialog — the reduced first-run welcome, then the onboarding tour — Phase 20 (REQ-022)
// Test Plan: cooperate-rename §4.3.5
// One app per test, launched by electron-app.ts on a fresh profile. Under e2e, main marks the
// welcome and the tour as already seen at startup (src/main/index.ts, IS_E2E) so other specs start
// on a clean canvas; this spec puts both settings back to a first launch's values through the real
// settings IPC and reloads the window, so the renderer starts as it does on a first launch.
import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { mkdtempSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp, removeTempFolders, waitForFirstPaint } from './fixtures/electron-app'
import { BRAND } from '../src/shared/brand'
import { ONBOARDING_STEPS } from '../src/renderer/onboarding/steps'
import dialogsText from '../src/shared/i18n/locales/en/dialogs.json'
import commonText from '../src/shared/i18n/locales/en/common.json'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let page: Page
let profile = ''

const title = dialogsText.welcome.title.replace('{{appName}}', BRAND.name)
/** The tour's first card title (`common:onboarding.<step>.title`). */
const firstTourTitle = ONBOARDING_STEPS[0].title.replace(/^common:/, '').split('.')
  .reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], commonText) as string

test.beforeEach(async () => {
  profile = makeTestTemp('welcome-profile-')
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: profile }))
  // A first launch: the welcome not acknowledged, the tour not completed.
  await page.evaluate(async () => {
    await window.electronAPI.settingsSet('telemetryNoticeAcknowledgedVersion', 0)
    await window.electronAPI.settingsSet('onboardingCompleted', false)
  })
  await page.reload()
  await waitForFirstPaint(page, '[data-canvas-panel-id]')
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  removeTempFolders(profile)
})

test('T-E-20.1.07 a first launch shows the welcome with its title, tagline and Continue only; Continue closes it and the tour starts', async () => {
  const welcome = page.getByRole('dialog', { name: title, exact: true })

  await test.step('the welcome shows the title, the tagline and Continue, and nothing else', async () => {
    await expect(welcome).toBeVisible({ timeout: 15_000 })
    await expect(welcome.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(welcome.getByText(dialogsText.welcome.tagline, { exact: true })).toBeVisible()
    await expect(welcome.getByRole('button')).toHaveText([dialogsText.welcome.continue])
    await expect(welcome.getByRole('link')).toHaveCount(0)
    // No Star on GitHub, Newsletter, telemetry sentence or Privacy Policy: the dialog's whole text
    // is its title, tagline and button.
    expect((await welcome.innerText()).split('\n').map(line => line.trim()).filter(Boolean))
      .toEqual([title, dialogsText.welcome.tagline, dialogsText.welcome.continue])
  })

  await test.step('Continue closes it and the onboarding tour starts', async () => {
    // The tour waits for the welcome; it is not there yet.
    await expect(page.getByRole('heading', { name: firstTourTitle, exact: true })).toHaveCount(0)
    await welcome.getByRole('button', { name: dialogsText.welcome.continue, exact: true }).click()
    await expect(welcome).toHaveCount(0)
    await expect(page.getByRole('heading', { name: firstTourTitle, exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: commonText.onboarding.skip, exact: true })).toBeVisible()
    // The acknowledgement was recorded, so the welcome does not come back.
    await expect.poll(() => page.evaluate(() => window.electronAPI.settingsGet('telemetryNoticeAcknowledgedVersion'))).toBeGreaterThan(0)
  })
})
