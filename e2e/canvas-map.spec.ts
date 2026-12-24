// Canvas map — toolbar navigation and window identification — Phase: none (smaller feature) (REQ-002, REQ-003)
// Test Plan: canvas-map
import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { chooseNativeMenu } from './fixtures/board-test'
import { settleCamera } from './fixtures/camera'

let app: ElectronApplication
let page: Page
let canvas: Locator
let map: Locator
let id: string

test.beforeEach(async () => {
  const copy = await launchApp()
  app = copy.electronApp
  page = copy.mainWindow
  // The container is the actual drawing area, excluding sidebar and window chrome.
  canvas = page.locator('[data-canvas-container]').first()
  map = page.getByTestId('minimap-toggle')
  await page.evaluate(() => window.__cateE2E!.createEditor({ x: 120, y: 220 }))
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.nodes().length)).toBe(1)
  id = await page.evaluate(async () => {
    const api = window.__cateE2E!
    const node = api.nodes()[0]
    await api.renamePanel(node.panelId, 'Outline draft')
    api.resizeNode(node.id, { width: 420, height: 270 })
    api.resetViewport()
    api.setZoom(0.8, true)
    api.selectRelationWindows([node.id])
    return node.id
  })
})

test.afterEach(async () => { await closeApp(app) })

// Measure visible geometry independently of the app's framing helper.
async function geometry(target: Locator) {
  const c = (await canvas.boundingBox())!
  const r = (await target.boundingBox())!
  return {
    error: Math.max(Math.abs(r.x + r.width / 2 - c.x - c.width / 2), Math.abs(r.y + r.height / 2 - c.y - c.height / 2)),
    fill: Math.max(r.width / c.width, r.height / c.height),
  }
}

test('T-E-1.1.01 click a map window to center at the same zoom and double-click to frame it', async () => {
  // Match the same window in the miniature and full-size canvas by their shared node id.
  const mini = map.locator(`[data-minimap-node="${id}"]`)
  const target = canvas.locator(`[data-node-id="${id}"]`)
  await map.getByRole('button', { name: 'Show or Hide Minimap', exact: true }).click()

  await test.step('Center the window', async () => {
    await mini.click()
    expect((await settleCamera(page)).zoom).toBeCloseTo(0.8)
    await expect.poll(async () => (await geometry(target)).error).toBeLessThan(2)
  })

  await test.step('Frame the window with the same margin as Command 2', async () => {
    await mini.dblclick()
    await settleCamera(page)
    await expect.poll(async () => (await geometry(target)).fill).toBeCloseTo(0.9, 2)
    expect((await geometry(target)).error).toBeLessThan(2)
  })
})

test('T-E-1.1.02 click an overlay to center its section and double-click to frame the whole section', async () => {
  await test.step('Group the editor in a named section', async () => {
    await chooseNativeMenu({ app }, 'Create Section…')
    await canvas.click({ button: 'right', position: { x: 50, y: 95 } })
    await page.getByRole('textbox', { name: 'Create Section' }).fill('Research')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(canvas.getByRole('button', { name: 'Research', exact: true })).toBeVisible()
  })

  // The boundary, including padding, is the target. The title alone has a different box.
  const target = canvas.locator('[data-section-id]')
  const label = map.getByRole('button', { name: 'Research', exact: true })
  await map.getByRole('button', { name: 'Show or Hide Minimap', exact: true }).click()

  await test.step('Center without changing scale', async () => {
    await expect(label).toBeVisible()
    await label.click()
    expect((await settleCamera(page)).zoom).toBeCloseTo(0.8)
    await expect.poll(async () => (await geometry(target)).error).toBeLessThan(2)
  })

  await test.step('Frame the full boundary', async () => {
    await label.dblclick()
    await settleCamera(page)
    await expect.poll(async () => (await geometry(target)).fill).toBeCloseTo(0.9, 2)
    expect((await geometry(target)).error).toBeLessThan(2)
  })
})

test('T-E-1.1.03 hover a map window to read its type and title, then move away to dismiss', async () => {
  await map.getByRole('button', { name: 'Show or Hide Minimap', exact: true }).click()
  // The miniature is selected by node id so this also tests identifiers on small windows.
  await map.locator(`[data-minimap-node="${id}"]`).hover()
  const tooltip = page.getByRole('tooltip').filter({ hasText: 'Editor · Outline draft' })
  await expect(tooltip).toBeVisible()
  await canvas.hover({ position: { x: 50, y: 95 } })
  await expect(tooltip).toBeHidden()
})
