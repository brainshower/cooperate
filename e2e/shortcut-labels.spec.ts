// Canvas keyboard navigation — palette and native menu labels — Phase 13 (REQ-005, REQ-007)
// Test Plan: canvas-keyboard-navigation §4.1
// One hidden app per test. Search the palette and read the View and Go menu labels in main.
import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => { ({ electronApp: app, mainWindow: page } = await launchApp()) })

test.afterEach(async () => { if (app) await closeApp(app) })

// Each row's title; the shortcut keys beside it are left out.
const paletteRows = () => page.getByTestId('palette-command').evaluateAll((rows) => rows.map((row) => {
  const title = row.cloneNode(true) as HTMLElement
  title.querySelectorAll('[data-palette-keys]').forEach((keys) => keys.remove())
  return title.textContent?.trim() ?? ''
}))
async function searchPalette(query: string): Promise<void> {
  await page.getByTestId('palette-input').fill(query)
}

test('T-E-001 Cmd+K then "zoom" lists the six zoom commands in order; "release" finds Back to the Canvas', { annotation: { type: 'requirement', description: 'REQ-017: When zoom is entered, the palette shall list six commands in the design order.' } }, async () => {
  await page.evaluate(() => window.__cateE2E!.showCanvas())
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await expect(page.getByTestId('palette-input')).toBeVisible()
  await test.step('Check direct matches for zoom, release and tab', async () => {
    await searchPalette('zoom')
    await expect.poll(paletteRows).toEqual(['Zoom In', 'Zoom Out', 'Zoom to 100%', 'Zoom to Fit All Windows', 'Zoom to Focused Window', 'Zoom Toward Pointer'])
    await searchPalette('release')
    await expect.poll(paletteRows).toEqual(['Back to the Canvas'])
    await searchPalette('tab')
    await expect.poll(paletteRows).toEqual(expect.arrayContaining(['Next Tab', 'Previous Tab']))
  })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('palette-input')).toBeHidden()
})

test('T-E-002 the native View and Go menus carry the current labels in Phase 13 order', async () => {
  const menus = await app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()
    const labels = (name: string) => menu?.items.find((item) => item.label === name)?.submenu?.items
      .filter((item) => item.visible && item.type !== 'separator').map((item) => item.label) ?? []
    return { view: labels('View'), go: labels('Go') }
  })
  const zoomStart = menus.view.indexOf('Zoom In')
  expect(zoomStart).toBeGreaterThan(-1)
  expect(menus.view.slice(zoomStart, zoomStart + 8)).toEqual([
    'Zoom In', 'Zoom Out', 'Zoom to 100%', 'Bigger Interface', 'Smaller Interface', 'Interface Size 100%',
    'Zoom to Fit All Windows', 'Zoom to Focused Window',
  ])
  expect(menus.go).toEqual([
    'Next Window', 'Previous Window', 'Next Tab', 'Previous Tab', 'Back to the Canvas',
    'Previous Workspace in This Window', 'Next Workspace in This Window',
  ])
})
