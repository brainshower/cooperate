// PDF Thumbnails — the docked thumbnails strip in a PDF panel — Phase A, a smaller feature (REQ-001–REQ-005, REQ-007, REQ-008)
// Test Plan: pdf-thumbnails §4.1
// The PDFs are made in the test with `cooperate pptx pdf`: a 120-page one from long.pptx (made once
// per run and copied, as it takes a while), and 3- and 4-page ones from colors.pptx for the
// reload case. A fresh profile has no last choice, so a new PDF opens with the strip shown at
// 168 px (REQ-008 AC4). One app per test; the restart case quits and relaunches the same app.
import { settleCamera } from './fixtures/camera'
import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { cleanupPptxApps, launchPptxApp, pptxJson, restartPptxApp, type PptxApp } from './fixtures/pptx-app'
import { makeTestTemp } from '../src/test/testTempFolder'

test.afterEach(async () => {
  await cleanupPptxApps()
})

let longPdfCache: string | null = null

test.afterAll(async () => {
  if (longPdfCache) await fs.rm(path.dirname(longPdfCache), { recursive: true, force: true })
  longPdfCache = null
})

/** The 120-page PDF in this app's workspace, made from long.pptx once per run. */
async function longPdf(app: PptxApp, name = 'long.pdf'): Promise<string> {
  const target = path.join(app.workspace, 'decks', name)
  if (!longPdfCache) {
    await fs.copyFile(path.resolve(__dirname, 'fixtures', 'pptx', 'long.pptx'), path.join(app.workspace, 'decks', 'long.pptx'))
    await pptxJson(app, 'pdf', 'decks/long.pptx', '--out', `decks/${name}`, '--no-open')
    longPdfCache = path.join(makeTestTemp('long-pdf-'), 'long.pdf')
    await fs.copyFile(target, longPdfCache)
  } else {
    await fs.copyFile(longPdfCache, target)
  }
  return target
}

async function open(page: Page, file: string, point = { x: 200, y: 160 }): Promise<string> {
  const panelId = await page.evaluate(({ target, at }) => window.__cateE2E!.openFile(target, at), { target: file, at: point })
  await expect(pagesLabel(page, panelId)).toContainText('1 / ')
  return panelId
}

const panel = (page: Page, panelId: string) => page.locator(`[data-panel-host="${panelId}"]`)
const pagesLabel = (page: Page, panelId: string) => panel(page, panelId).locator('[data-pdf-controls]').getByLabel('PDF pages')
const strip = (page: Page, panelId: string) => panel(page, panelId).getByRole('listbox', { name: 'Page thumbnails' })
const thumb = (page: Page, panelId: string, n: number) => strip(page, panelId).getByRole('option', { name: `Page ${n}`, exact: true })
// The thumbnails button (the group also holds the pop-out button): its documented contract attribute, Build Spec C-1.
const toggle = (page: Page, panelId: string) => panel(page, panelId).locator('[data-pdf-controls] [data-pdf-thumbnails-toggle]')
// The strip's width: a documented contract attribute on the strip's column (Build Spec C-3).
const revealPdfControls = (page: Page, panelId: string) => panel(page, panelId).locator('[data-pdf-controls-trigger]').hover()
const stripColumn = (page: Page, panelId: string) => panel(page, panelId).locator('[data-pdf-strip]')
const cardWidth = async (item: Locator) => (await item.locator('span').first().boundingBox())!.width

test('T-E-001 the strip shows beside the page, and clicking a thumbnail shows that page', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))

  await expect(toggle(app.page, panelId)).toHaveAttribute('aria-pressed', 'true')
  await expect(strip(app.page, panelId)).toBeVisible()
  await thumb(app.page, panelId, 4).click()

  await expect(pagesLabel(app.page, panelId)).toContainText('4 / 120')
  await expect(thumb(app.page, panelId, 4)).toHaveAttribute('aria-current', 'page')
  await expect(strip(app.page, panelId).locator('[aria-current="page"]')).toHaveCount(1)

  await test.step('after a mouse click on the button, holding Space temporarily activates the canvas hand tool (Pi Agent Panel GAP-054)', async () => {
    await revealPdfControls(app.page, panelId)
    await toggle(app.page, panelId).click()
    await expect(strip(app.page, panelId)).toHaveCount(0)
    await app.page.keyboard.down('Space')
    const handToolIsActive = () => app.page.evaluate(() => document.body.classList.contains('canvas-tool-hand'))
    await expect.poll(handToolIsActive).toBe(true)
    await expect(strip(app.page, panelId)).toHaveCount(0)
    await expect(toggle(app.page, panelId)).toHaveAttribute('aria-pressed', 'false')
    await app.page.keyboard.up('Space')
    await expect.poll(handToolIsActive).toBe(false)
    await revealPdfControls(app.page, panelId)
    await toggle(app.page, panelId).click()
    await expect(strip(app.page, panelId)).toBeVisible()
  })

  await test.step('with keyboard focus, Space on the button hides the strip, and Enter shows it again (REQ-001 AC5)', async () => {
    // Keyboard focus: Shift+Tab from the pop-out button, the control just after the toggle.
    await panel(app.page, panelId).getByRole('button', { name: 'Pop out page thumbnails' }).focus()
    await app.page.keyboard.press('Shift+Tab')
    await expect(toggle(app.page, panelId)).toBeFocused()
    await app.page.keyboard.press('Space')
    await expect(strip(app.page, panelId)).toHaveCount(0)
    await expect(toggle(app.page, panelId)).toHaveAttribute('aria-label', 'Show page thumbnails')
    await app.page.keyboard.press('Enter')
    await expect(strip(app.page, panelId)).toBeVisible()
  })
})

test('T-E-002 arrow keys in the strip immediately show each page', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  await thumb(app.page, panelId, 3).click()
  await expect(pagesLabel(app.page, panelId)).toContainText('3 / 120')

  await app.page.keyboard.press('ArrowDown')
  await expect(pagesLabel(app.page, panelId)).toContainText('4 / 120')
  await app.page.keyboard.press('ArrowDown')
  await expect(thumb(app.page, panelId, 5)).toHaveAttribute('aria-selected', 'true')
  await expect(pagesLabel(app.page, panelId)).toContainText('5 / 120')
  await expect(thumb(app.page, panelId, 5)).toHaveAttribute('aria-current', 'page')
})

test('T-E-003 dragging the divider wider grows the thumbnails, and the width survives a restart', async () => {
  let app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  await settleCamera(app.page)
  const before = await cardWidth(thumb(app.page, panelId, 1))

  await test.step('drag the divider 100 px to the right', async () => {
    const divider = panel(app.page, panelId).getByRole('separator', { name: 'Resize page thumbnails' })
    const box = (await divider.boundingBox())!
    await app.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await app.page.mouse.down()
    await app.page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2, { steps: 5 })
    await app.page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 5 })
    await app.page.mouse.up()
  })

  await expect.poll(() => cardWidth(thumb(app.page, panelId, 1))).toBeGreaterThan(before + 80)
  const width = await stripColumn(app.page, panelId).evaluate(el => el.style.width)
  expect(parseInt(width, 10)).toBeGreaterThan(168 + 80)

  app = await restartPptxApp(app)
  await expect(app.page.locator('[data-pdf-strip]')).toHaveCount(1, { timeout: 30_000 })
  await expect(app.page.locator('[data-pdf-strip]')).toHaveAttribute('style', new RegExp(`width: ${width}`))
})

test('T-E-004 new PDFs open with the strip as it was last left, and each panel keeps its own', async () => {
  const app = await launchPptxApp(['colors.pptx'])

  const files = await test.step('make three PDFs', async () => {
    await pptxJson(app, 'pdf', 'decks/colors.pptx', '--out', 'decks/one.pdf', '--no-open')
    await fs.copyFile(path.join(app.workspace, 'decks', 'one.pdf'), path.join(app.workspace, 'decks', 'two.pdf'))
    await fs.copyFile(path.join(app.workspace, 'decks', 'one.pdf'), path.join(app.workspace, 'decks', 'three.pdf'))
    return ['one', 'two', 'three'].map(name => path.join(app.workspace, 'decks', `${name}.pdf`))
  })

  // Arrange: PDF 1 becomes a tab first, so closing the canvas leaves the window tabs-only.
  const one = await open(app.page, files[0])

  await test.step('PDF 1 moves to a tab and the canvas closes: the window is tabs-only', async () => {
    expect(await app.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), one)).toBe(true)
    await app.electronApp.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
    for (const canvas of await app.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await app.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    await expect.poll(() => app.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
  })

  await expect(strip(app.page, one)).toBeVisible()
  await revealPdfControls(app.page, one)
  await toggle(app.page, one).click()
  await expect(strip(app.page, one)).toHaveCount(0)

  const two = await open(app.page, files[1])
  await expect(toggle(app.page, two)).toHaveAttribute('aria-pressed', 'false')
  await expect(strip(app.page, two)).toHaveCount(0)
  await revealPdfControls(app.page, two)
  await toggle(app.page, two).click()

  await test.step('widen the strip to 232 px with the keyboard (4 steps of 16)', async () => {
    await panel(app.page, two).getByRole('separator', { name: 'Resize page thumbnails' }).focus()
    for (let i = 0; i < 4; i++) await app.page.keyboard.press('ArrowRight')
  })

  await expect(stripColumn(app.page, two)).toHaveAttribute('style', /width: 232px/)

  const three = await open(app.page, files[2])
  await expect(strip(app.page, three)).toBeVisible()
  await expect(stripColumn(app.page, three)).toHaveAttribute('style', /width: 232px/)

  await test.step('PDF 1 is still hidden', async () => {
    // The dock tab's contract attribute (DockTabBar), as the tab has no role of its own.
    await app.page.locator(`[data-tab-panel-id="${one}"]`).click()
    await expect(toggle(app.page, one)).toHaveAttribute('aria-pressed', 'false')
  })
})

test('T-E-005 reloading keeps the strip at its width and the kept page current, with the new page count', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  await pptxJson(app, 'pdf', 'decks/colors.pptx', '--out', 'decks/three.pdf', '--no-open')
  await pptxJson(app, 'pdf', 'decks/colors.pptx', '--out', 'decks/four.pdf', '--hidden', '--no-open')
  const three = path.join(app.workspace, 'decks', 'three.pdf')
  const panelId = await open(app.page, three)
  const divider = panel(app.page, panelId).getByRole('separator', { name: 'Resize page thumbnails' })
  await divider.focus()
  await app.page.keyboard.press('ArrowRight')
  await expect(stripColumn(app.page, panelId)).toHaveAttribute('style', /width: 184px/)
  await thumb(app.page, panelId, 2).click()
  await expect(pagesLabel(app.page, panelId)).toContainText('2 / 3')

  await fs.copyFile(path.join(app.workspace, 'decks', 'four.pdf'), three)
  await revealPdfControls(app.page, panelId)
  await panel(app.page, panelId).locator('[data-document-reload]').click()

  await expect(pagesLabel(app.page, panelId)).toContainText('2 / 4')
  await expect(strip(app.page, panelId).getByRole('option')).toHaveCount(4)
  await expect(stripColumn(app.page, panelId)).toHaveAttribute('style', /width: 184px/)
  await expect(thumb(app.page, panelId, 2)).toHaveAttribute('aria-current', 'page')

  await test.step('in a long PDF scrolled away from the page on show, a reload brings that page back into view', async () => {
    const long = await open(app.page, await longPdf(app), { x: 900, y: 160 })
    await thumb(app.page, long, 2).click()
    await strip(app.page, long).hover()
    for (let i = 0; i < 20; i++) await app.page.mouse.wheel(0, 2000)
    await expect(thumb(app.page, long, 2)).not.toBeInViewport()
    await revealPdfControls(app.page, long)
    await panel(app.page, long).locator('[data-document-reload]').click()
    await expect(thumb(app.page, long, 2)).toBeInViewport()
    await expect(pagesLabel(app.page, long)).toContainText('2 / 120')
  })
})

test('T-E-006 a 120-page PDF draws only the thumbnails near view, and scrolling to the end draws the last', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  await expect(panel(app.page, panelId).locator('[data-pdf-viewer] canvas')).toBeVisible()
  await expect(thumb(app.page, panelId, 1)).toHaveAttribute('data-state', 'drawn')

  // A drawn thumbnail is the one with a canvas in its card (Build Spec C-4). Count once the strip has
  // nothing left to draw (its data-idle contract attribute), so a strip that drew everything would show it.
  const drawn = strip(app.page, panelId).locator('canvas')
  await expect(strip(app.page, panelId)).toHaveAttribute('data-idle', 'true')
  expect(await drawn.count()).toBeGreaterThan(0)
  expect(await drawn.count()).toBeLessThan(20)
  await expect(thumb(app.page, panelId, 120)).toHaveAttribute('data-state', 'pending')

  await strip(app.page, panelId).hover()
  for (let i = 0; i < 40; i++) await app.page.mouse.wheel(0, 2000)
  await expect(thumb(app.page, panelId, 120)).toHaveAttribute('data-state', 'drawn')
  expect(await drawn.count()).toBeLessThan(120)
})

test('T-E-016 the page stays centred on the theme surface and scrolls to its top after zooming in', async () => {
  const app = await launchPptxApp([])
  await app.page.evaluate(() => window.electronAPI.settingsSet('activeThemeId', 'cooperate-dark'))
  const panelId = await open(app.page, await longPdf(app))
  const viewer = panel(app.page, panelId).locator('[data-pdf-viewer]')
  const page = viewer.locator('canvas')
  await expect(page).toHaveAttribute('style', /width: \d+(\.\d+)?px/)
  await expect(viewer).toHaveCSS('background-color', 'rgb(20, 29, 49)')
  /** How far the page's centre is from the page area's centre, across and down. */
  const offCentre = async () => {
    const area = (await viewer.boundingBox())!
    const card = (await page.boundingBox())!
    return { x: Math.abs(card.x + card.width / 2 - (area.x + area.width / 2)), y: Math.abs(card.y + card.height / 2 - (area.y + area.height / 2)) }
  }
  const divider = panel(app.page, panelId).getByRole('separator')
  await app.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)

  await test.step('the widest strip: the page fills the width, with room above and below it, and sits in the middle', async () => {
    await divider.focus()
    await app.page.keyboard.press('End')
    await expect.poll(async () => (await viewer.boundingBox())!.height - (await page.boundingBox())!.height).toBeGreaterThan(60)
    await expect.poll(offCentre).toEqual({ x: expect.closeTo(0, 0), y: expect.closeTo(0, 0) })
  })

  await test.step('the narrowest strip: still in the middle', async () => {
    await divider.focus()
    await app.page.keyboard.press('Home')
    await expect(stripColumn(app.page, panelId)).toHaveAttribute('style', /width: 96px/)
    await expect.poll(offCentre).toEqual({ x: expect.closeTo(0, 0), y: expect.closeTo(0, 0) })
  })

  await test.step('zoomed in past the area: the page area scrolls to the page\'s top edge', async () => {
    await revealPdfControls(app.page, panelId)
    for (let i = 0; i < 3; i++) await panel(app.page, panelId).getByRole('button', { name: 'Zoom in' }).click()
    await expect.poll(() => viewer.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await viewer.evaluate(el => { el.scrollTop = 0 })
    const area = (await viewer.boundingBox())!
    // The page's top is at the area's 16 px padding, not cut off above it.
    expect((await page.boundingBox())!.y - area.y).toBeCloseTo(16, 0)
  })
})

