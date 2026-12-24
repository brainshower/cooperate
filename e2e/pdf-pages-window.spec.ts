// PDF Thumbnails — the page window: a PDF panel's thumbnails popped out into their own window — Phase B, a smaller feature (REQ-009–REQ-014)
// Test Plan: pdf-thumbnails §4.2
// The PDF is made in the test from long.pptx with `cooperate pptx pdf` (120 pages; made once per run
// and copied). The page window is the panel window's same-origin child, found as the window
// whose name starts `cate-pdf-pages:`. One app per test; the restart case quits and relaunches it.
import { test, expect, type Page } from '@playwright/test'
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

/** The 120-page PDF in this app's workspace under `name`, made from long.pptx once per run. */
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
// The pop-out button, by the documented contract attribute (Build Spec C-1).
const revealPdfControls = (page: Page, panelId: string) => panel(page, panelId).locator('[data-pdf-controls-trigger]').hover()
const popOutButton = (page: Page, panelId: string) => panel(page, panelId).locator('[data-pdf-pages-popout]')
const thumbnailsGroup = (page: Page, panelId: string) => panel(page, panelId).locator('[data-pdf-controls]').getByRole('group', { name: 'Page thumbnails' })
const pageWindows = (app: PptxApp) => app.electronApp.windows().filter(w => !w.isClosed() && w.url() === 'about:blank')
const option = (win: Page, n: number) => win.getByRole('option', { name: `Page ${n}`, exact: true })

/** Close the page window as its close button does (the native window closes), and wait for it to go. */
async function closePageWindow(app: PptxApp, win: Page): Promise<void> {
  await test.step('close the page window', async () => {
    const closed = win.waitForEvent('close')
    await app.electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank')?.close()
    })
    await closed
  }, { box: true })
}

/** Pop the panel's thumbnails out and return the page window it opened. */
async function popOut(app: PptxApp, panelId: string): Promise<Page> {
  return test.step('pop the thumbnails out', async () => {
    const opened = app.electronApp.waitForEvent('window')
    await revealPdfControls(app.page, panelId)
    await popOutButton(app.page, panelId).click()
    const win = await opened
    expect(await win.evaluate(() => window.name)).toBe(`cate-pdf-pages:${panelId}`)
    await expect(win.getByRole('listbox', { name: 'Page thumbnails' })).toBeVisible()
    return win
  }, { box: true })
}

test('T-E-007 popping out opens the page window, empties the panel\'s side and hides the thumbnails buttons; closing the window brings the strip and the buttons back', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  await expect(panel(app.page, panelId).getByRole('listbox', { name: 'Page thumbnails' })).toBeVisible()

  const win = await popOut(app, panelId)
  await expect(win).toHaveTitle('long.pdf · Pages')
  await expect(panel(app.page, panelId).getByRole('listbox', { name: 'Page thumbnails' })).toHaveCount(0)
  // No strip to show or hide here, and closing the window docks back: the thumbnails buttons are gone.
  await expect(thumbnailsGroup(app.page, panelId)).toHaveCount(0)
  await expect(pagesLabel(app.page, panelId)).toBeVisible()
  // The window has no Dock back button either: closing it is the way back.
  await expect(win.getByRole('button', { name: 'Dock back' })).toHaveCount(0)

  await closePageWindow(app, win)
  await expect(panel(app.page, panelId).getByRole('listbox', { name: 'Page thumbnails' })).toBeVisible()
  await expect(thumbnailsGroup(app.page, panelId)).toBeVisible()
  await expect(popOutButton(app.page, panelId)).toBeVisible()
})

test('T-E-008 clicking a page in the window shows it in the panel, and the panel\'s window is not focused', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  const win = await popOut(app, panelId)
  const mainId = await app.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.getParentWindow() && w.webContents.getURL().startsWith('file:'))?.id ?? -1)

  await option(win, 6).click()

  await expect(pagesLabel(app.page, panelId)).toContainText('6 / 120')
  await expect(option(win, 6)).toHaveAttribute('aria-current', 'page')
  expect(await app.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id ?? null)).not.toBe(mainId)
})

test('T-E-009 turning the page in the panel moves the highlight in the window', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  const win = await popOut(app, panelId)
  await option(win, 6).click()
  await expect(pagesLabel(app.page, panelId)).toContainText('6 / 120')
  // Back in the main window the panel is focused first (a click on an unfocused node focuses it).
  await app.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)

  await revealPdfControls(app.page, panelId)
  await panel(app.page, panelId).getByRole('button', { name: 'Next page' }).click()

  await expect(pagesLabel(app.page, panelId)).toContainText('7 / 120')
  await expect(option(win, 7)).toHaveAttribute('aria-current', 'page')
  await expect(option(win, 7)).toBeInViewport()
})

test('T-E-010 the window switches layouts, the grid keys show pages immediately, and ⌘+ resizes the grid without zooming the main window', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  const win = await popOut(app, panelId)
  const list = win.getByRole('listbox', { name: 'Page thumbnails' })
  const columns = () => list.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)

  await test.step('vertical, then horizontal, then grid', async () => {
    await win.getByRole('button', { name: 'Vertical' }).click()
    await expect(list).toHaveAttribute('data-layout', 'vertical')
    await expect(win.getByLabel('Thumbnail size')).toHaveCount(0)
    await win.getByRole('button', { name: 'Horizontal' }).click()
    await expect(list).toHaveAttribute('data-layout', 'horizontal')
    // The vertical wheel scrolls the row sideways (REQ-011 AC3).
    await list.hover()
    await win.mouse.wheel(0, 800)
    await expect.poll(() => list.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
    await win.getByRole('button', { name: 'Grid' }).click()
    await expect(list).toHaveAttribute('data-layout', 'grid')
    await expect(win.getByLabel('Thumbnail size')).toBeVisible()
  })

  await test.step('in the grid, each → immediately shows the next page', async () => {
    await list.focus()
    await win.keyboard.press('ArrowRight')
    await expect(pagesLabel(app.page, panelId)).toContainText('2 / 120')
    await win.keyboard.press('ArrowRight')
    await expect(pagesLabel(app.page, panelId)).toContainText('3 / 120')
  })

  await test.step('⌘+ in the window: one column fewer; the canvas zoom and the panel zoom are unchanged', async () => {
    const zoomBefore = await app.page.evaluate(() => window.__cateE2E!.zoom())
    const pdfZoom = panel(app.page, panelId).locator('[data-pdf-controls]').getByLabel('PDF zoom')
    const pdfZoomBefore = await pdfZoom.textContent()
    const panelZoomBefore = await app.page.evaluate(id => window.__cateE2E!.panelRecord(id)?.zoom ?? null, panelId)
    const before = await columns()
    await win.keyboard.press('Meta+Equal')
    await expect.poll(columns).toBe(before - 1)
    expect(await app.page.evaluate(() => window.__cateE2E!.zoom())).toBe(zoomBefore)
    await expect(pdfZoom).toHaveText(pdfZoomBefore ?? '')
    expect(await app.page.evaluate(id => window.__cateE2E!.panelRecord(id)?.zoom ?? null, panelId)).toBe(panelZoomBefore)
  })
})

test('T-E-011 closing the PDF panel while popped out closes its page window', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  const win = await popOut(app, panelId)
  const closed = win.waitForEvent('close')

  await app.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)

  await closed
  expect(pageWindows(app)).toHaveLength(0)
})

test('T-E-012 a page window moved and set to a grid size reopens there, at that size, after a restart', async () => {
  let app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  const win = await popOut(app, panelId)
  await win.keyboard.press('Meta+Equal')
  const bounds = { x: 120, y: 90, width: 820, height: 560 }
  await app.electronApp.evaluate(({ BrowserWindow }, b) => {
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank')?.setBounds(b)
  }, bounds)
  // Saved after the window has been still for 300 ms: wait for the panel record to carry it.
  await expect.poll(() => app.page.evaluate(id => (window.__cateE2E!.panelRecord(id)?.pdfPagesWindow as { bounds?: unknown } | undefined)?.bounds ?? null, panelId)).toEqual(bounds)

  app = await restartPptxApp(app)

  await expect.poll(() => pageWindows(app).length, { timeout: 30_000 }).toBe(1)
  const reopened = pageWindows(app)[0]
  await expect(reopened.getByRole('listbox', { name: 'Page thumbnails' })).toHaveAttribute('data-layout', 'grid')
  await expect(reopened.getByLabel('Thumbnail size')).toHaveValue('240')
  const now = await app.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank')?.getBounds())
  expect(now).toEqual(bounds)
})

test('T-E-013 two PDFs popped out give two windows, and a page chosen in one changes only its PDF', async () => {
  const app = await launchPptxApp([])
  const one = await open(app.page, await longPdf(app, 'one.pdf'))
  const winOne = await popOut(app, one)
  // PDF 2 opens over PDF 1, whose pages are now in their own window.
  const two = await open(app.page, await longPdf(app, 'two.pdf'))
  await popOut(app, two)
  expect(pageWindows(app)).toHaveLength(2)

  await option(winOne, 5).click()

  await expect(pagesLabel(app.page, one)).toContainText('5 / 120')
  await expect(pagesLabel(app.page, two)).toContainText('1 / 120')
})

test('T-E-014 a grid shorter than the window keeps its rows packed at the top: one row follows the next by the grid gap', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  // colors.pptx: four 16:9 slides, one hidden, so its PDF is short.
  await pptxJson(app, 'pdf', 'decks/colors.pptx', '--out', 'decks/colors.pdf', '--no-open')
  const panelId = await open(app.page, path.join(app.workspace, 'decks', 'colors.pdf'))
  const win = await popOut(app, panelId)
  const list = win.getByRole('listbox', { name: 'Page thumbnails' })
  await expect(list).toHaveAttribute('data-layout', 'grid')
  // Two columns, so the pages make two rows, with spare height below them.
  await app.electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank')?.setSize(520, 700)
  })
  await expect.poll(() => list.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2)
  await expect(option(win, 3).locator('canvas')).toBeVisible()
  const first = (await option(win, 1).boundingBox())!
  const third = (await option(win, 3).boundingBox())!
  expect((await list.boundingBox())!.height).toBeGreaterThan(third.y + third.height - first.y + 100)

  // The grid's gap is 10 px; a stretched row would push the second row down by its share of the spare height.
  expect(third.y - (first.y + first.height)).toBeCloseTo(10, 0)
})

test('T-E-017 each step of the grid size slider grows the thumbnails by that step, also where the column count holds', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  const win = await popOut(app, panelId)
  const list = win.getByRole('listbox', { name: 'Page thumbnails' })
  await expect(list).toHaveAttribute('data-layout', 'grid')
  // 1000 px wide: sizes 200, 210 and 220 all give 4 columns (Matt saw no change over such steps).
  await app.electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank')?.setSize(1000, 700)
  })
  const columns = () => list.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  const width = async () => (await option(win, 1).boundingBox())!.width
  const slider = win.getByLabel('Thumbnail size')
  await expect(slider).toHaveValue('200')
  await expect.poll(columns).toBe(4)
  const before = await width()

  await slider.focus()
  await win.keyboard.press('ArrowRight')
  await expect(slider).toHaveValue('210')
  await expect.poll(width).toBeCloseTo(before + 10, 0)
  await win.keyboard.press('ArrowRight')
  await expect(slider).toHaveValue('220')
  await expect.poll(width).toBeCloseTo(before + 20, 0)
  expect(await columns()).toBe(4)
})

test('T-E-018 Fit all pages keeps every page in view as the window is resized, and ⌘+ turns it off', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  // colors.pptx: three pages in its PDF.
  await pptxJson(app, 'pdf', 'decks/colors.pptx', '--out', 'decks/colors.pdf', '--no-open')
  const panelId = await open(app.page, path.join(app.workspace, 'decks', 'colors.pdf'))
  const win = await popOut(app, panelId)
  const list = win.getByRole('listbox', { name: 'Page thumbnails' })
  const fitAll = win.getByRole('button', { name: 'Fit all pages' })
  const resize = (width: number, height: number) => app.electronApp.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank')?.setSize(size.width, size.height)
  }, { width, height })
  /** Every page shows: the list doesn't scroll, and the last card ends inside it. */
  const allInView = () => list.evaluate(el => {
    const last = el.querySelector('[data-page="3"]')!.getBoundingClientRect()
    return el.scrollHeight <= el.clientHeight && last.bottom <= el.getBoundingClientRect().bottom
  })
  const cardWidth = async () => (await option(win, 1).boundingBox())!.width

  await expect(fitAll).toHaveAttribute('aria-pressed', 'false')
  await fitAll.click()
  await expect(fitAll).toHaveAttribute('aria-pressed', 'true')

  await test.step('a short window: the cards shrink until all three pages show', async () => {
    await resize(430, 300)
    await expect.poll(allInView).toBe(true)
  })

  const small = await cardWidth()

  await test.step('a bigger window: the cards grow, and all three pages still show', async () => {
    await resize(900, 700)
    await expect.poll(cardWidth).toBeGreaterThan(small + 50)
    await expect.poll(allInView).toBe(true)
  })

  await test.step('⌘+ turns Fit all pages off', async () => {
    await list.focus()
    await win.keyboard.press('Meta+Equal')
    await expect(fitAll).toHaveAttribute('aria-pressed', 'false')
  })
})

test('T-E-015 after clicks in the page window and closing it, moving the mouse over the canvas selects nothing: the canvas is not left holding a press', async () => {
  const app = await launchPptxApp([])
  const panelId = await open(app.page, await longPdf(app))
  const win = await popOut(app, panelId)
  const selectionBefore = await app.page.evaluate(() => window.__cateE2E!.perfState().selection)

  await option(win, 4).click()
  await expect(pagesLabel(app.page, panelId)).toContainText('4 / 120')
  await closePageWindow(app, win)

  // No button is down: a move across the canvas must not drag a selection box. A canvas drag
  // (the marquee, among others) marks the body `canvas-interacting` while it runs.
  const { width, height } = await app.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  await app.page.mouse.move(width - 320, height - 260)
  await app.page.mouse.move(width - 120, height - 90, { steps: 8 })
  // Read once, right after the move: a stuck press shows then (it would clear later, so no retrying wait).
  expect(await app.page.evaluate(() => document.body.classList.contains('canvas-interacting'))).toBe(false)
  expect(await app.page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual(selectionBefore)
})

