// NO-TRACE: repro for saved browser panels stuck on a transient network failure after restart.
// Each test restarts its own hidden app and interrupts a loopback page until recovery is allowed.
import { expect } from '@playwright/test'
import { test } from './fixtures/browser-recovery'

test('AUX-browser-recover a restored browser page recovers automatically after a connection reset', async ({ browserRestore: page }) => {
  await expect(page.retrying).toBeVisible()
  page.recover()
  await expect(page.title).toContainText('Recovered document')
  await expect.poll(page.heading).toBe('Recovered document')
  await expect(page.retry).toBeHidden()
})

test('AUX-browser-exhaust a persistent failure leaves the restored page with Try Again', async ({ browserRestore: page }) => {
  await expect(page.retrying).toBeVisible()
  await expect(page.lastRetry).toBeVisible()
  await expect(page.error).toBeVisible({ timeout: 10000 })
  await expect(page.reset).toBeVisible()
  await expect(page.retry).toBeVisible()
})

test('AUX-browser-manual Try Again loads the restored page after automatic attempts run out', async ({ browserRestore: page }) => {
  await expect(page.lastRetry).toBeVisible()
  await expect(page.error).toBeVisible({ timeout: 10000 })
  page.recover()

  await test.step('Retry the failed page manually', () => page.retry.click())

  await expect(page.title).toContainText('Recovered document')
})

test('AUX-browser-navigate navigating during recovery keeps the newly selected document', async ({ browserRestore: page }) => {
  await expect(page.retrying).toBeVisible()

  await test.step('Open a different document', async () => {
    await page.address.fill(page.other)
    await page.address.press('Enter')
  })

  await expect(page.title).toContainText('Different document')
  await expect(page.address).toHaveValue(page.other)
})
