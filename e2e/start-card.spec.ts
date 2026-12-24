// Start card — first document, empty tabs and board creation — Phase 27D (REQ-029, REQ-030)
// Test Plan: hotkey-review §4.6
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { closeApp, launchApp } from './fixtures/electron-app'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
})

test.afterEach(async () => { if (app) await closeApp(app) })

test('T-E-27D.8.01 the start card disappears for the first document and returns on close', {
  annotation: { type: 'requirement', description: 'REQ-029: The start card shall appear on a new canvas, disappear when New document opens a document and return when it closes.' },
}, async () => {
  const card = page.getByTestId('start-card')
  const document = page.getByTestId('editor-source')

  await test.step('Open the first document from the empty workspace', async () => {
    await expect(card).toBeVisible()
    await card.getByTestId('start-card-action').filter({ hasText: 'New document' }).click()
    await expect(document).toBeVisible()
    await expect(card).toBeHidden()
  })

  await test.step('Close the only document', async () => {
    await page.keyboard.press('ControlOrMeta+w')
    await expect(document).toBeHidden()
    await expect(card).toBeVisible()
  })
})

test('T-E-27D.8.02 the empty tabs-only workspace shows the start card in its tab area', {
  annotation: { type: 'requirement', description: 'REQ-029: When a tabs-only workspace has no windows, the empty tab area shall show the start card.' },
}, async () => {
  await test.step('Close the only canvas in the fresh workspace', async () => {
    await page.evaluate(() => {
      const h = window.__cateE2E!
      h.closePanel(h.panelIdsOfType('canvas')[0])
    })
  })

  await test.step('Check the empty centre dock without a canvas', async () => {
    const dock = page.getByTestId('dock-zone-center')
    await expect(dock).toBeVisible()
    await expect(page.getByTestId('canvas-container')).toHaveCount(0)
    await expect(dock.getByTestId('start-card')).toBeVisible()
  })
})

test('T-E-27D.9.01 the empty canvas omits the board and map buttons but right-click still creates a board', {
  annotation: { type: 'requirement', description: 'REQ-030: The empty canvas shall omit the board and map row while supporting board creation from its context menu.' },
}, async () => {
  const canvas = page.getByTestId('canvas-container')
  const board = page.getByTestId('board-panel')

  await test.step('Check the empty area including overlays beside the canvas', async () => {
    await expect(canvas).toBeVisible()
    await expect(board).toHaveCount(0)
    await expect(page.getByTestId('dock-zone-center')).not.toContainText(/New (board|map)…/i)
  })

  await test.step('Choose New Board from the canvas context menu', async () => {
    await answerNativeMenus(app)
    await pickNextMenuItem(app, 'tool:board:new')
    await canvas.click({ button: 'right', position: { x: 50, y: 95 } })
    await expect.poll(async () => (await menusShown(app))[0]).toContainEqual(
      expect.objectContaining({ id: 'tool:board:new', label: 'New Board…' }),
    )
    await expect(page.getByTestId('board-starting-columns')).toBeVisible()
  })

  await test.step('Name the board in the autofocus field and submit', async () => {
    await page.keyboard.type('Release ideas')
    await page.keyboard.press('Enter')
    await expect(board).toBeVisible()
    await expect(page.getByTestId(/^canvas-node-/)).toContainText('Release ideas')
  })
})
