// PPTX presentations — a deck as a PDF in the PDF viewer, kept up to date — Phase: none, a smaller feature (REQ-002, REQ-009, REQ-010, REQ-016)
// Test Plan: pptx-presentations §4.2.6, §4.2.7
// Each test launches its own app on a workspace holding colors.pptx (four solid-colour slides
// titled "Red slide" … "Yellow slide", slide 3 hidden) and runs the real `cooperate pptx` CLI in a
// real terminal, which reaches the same methods the agent's tools use. The PDF's text is read
// with pdf.js in the test process. T-E-005 compares the open viewer's painted pixels before and
// after a deck edit; T-E-006 copies a captured page reference and pastes it into a new chat with
// Pi intercepted in main (as e2e/context-pi.spec.ts does). T-E-013 runs the CLI in a terminal of a
// remote workspace (openRemoteDecks). One app per test, closed in afterEach.
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { cleanupPptxApps, launchPptxApp, openRemoteDecks, pptxJson, writeScript, type PptxApp } from './fixtures/pptx-app'
import { focusPanel, nodeIdOf, openPiGate, pressAndCapture } from './fixtures/context-app'
import { clipboardFlavors, copyChord, pasteFromClipboard } from './fixtures/context'
import { bringNodeIntoView, waitForFirstPaint } from './fixtures/electron-app'

test.afterEach(async () => {
  await cleanupPptxApps()
})

/** Each page's text, read from the PDF file. */
async function pdfPages(file: string): Promise<string[]> {
  const pdf = await getDocument({ data: new Uint8Array(await fs.readFile(file)), useSystemFonts: true }).promise
  const pages: string[] = []
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent()
    pages.push(content.items.map(item => ('str' in item ? item.str : '')).join(' '))
  }
  return pages
}

/** The open PDF panel's page label ("2 / 3"). */
function pageLabel(page: import('playwright').Page, panelId: string) {
  return page.locator(`[data-panel-host="${panelId}"] [data-pdf-controls]`).getByLabel('PDF pages')
}

/** The viewer's painted page: a data URL plus the centre pixel's alpha, so a
 *  blank canvas (nothing painted yet, or mid-redraw) is distinguishable from
 *  a painted page. */
async function viewerPage(page: import('playwright').Page, panelId: string): Promise<{ key: string; alpha: number }> {
  return page.locator(`[data-panel-host="${panelId}"] [data-pdf-viewer] canvas`).evaluate((el: HTMLCanvasElement) => {
    const ctx = el.getContext('2d')
    const alpha = ctx && el.width > 0 && el.height > 0
      ? ctx.getImageData(Math.floor(el.width / 2), Math.floor(el.height / 2), 1, 1).data[3]
      : 0
    return { key: el.toDataURL(), alpha }
  })
}

/** Wait until the viewer's pixels stop changing and a page is painted, and
 *  return the settled page. pdf.js exposes no render-completion signal, so
 *  stability across consecutive reads is the only observable "done" — the
 *  same shape as the fixtures' settled helpers. */
async function settledViewerPage(page: import('playwright').Page, panelId: string): Promise<{ key: string; alpha: number }> {
  let last = ''
  await expect.poll(async () => {
    const now = await viewerPage(page, panelId)
    const settled = now.alpha > 0 && now.key === last
    last = now.key
    return settled
  }, { message: 'the viewer paints a settled page', intervals: [250], timeout: 15_000 }).toBe(true)
  return viewerPage(page, panelId)
}

/** Wait until the viewer repaints with pixels that differ from `before` and
 *  settle there: a painted, stable page that is not the old rendering. A
 *  viewer that kept the old bytes never leaves `before`, so this fails when
 *  the reload does not repaint. Returns the settled page, as the next
 *  comparison's baseline. */
async function repaintedViewerPage(page: import('playwright').Page, panelId: string, before: { key: string; alpha: number }): Promise<{ key: string; alpha: number }> {
  let last = ''
  await expect.poll(async () => {
    const now = await viewerPage(page, panelId)
    const stable = now.key === last && last !== ''
    last = now.key
    return stable && now.key !== before.key && now.alpha > 0
  }, { message: 'the viewer repaints with new, settled pixels', intervals: [250], timeout: 20_000 }).toBe(true)
  return viewerPage(page, panelId)
}

test('T-E-004 a deck saved as a PDF opens in the PDF viewer, one page per visible slide, with selectable text', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  const saved = await pptxJson<{ pdf: string; pages: Array<{ page: number; slide: number }>; opened: boolean }>(app, 'pdf', 'decks/colors.pptx')
  expect(saved).toMatchObject({ pdf: 'decks/colors.pdf', opened: true, pages: [{ page: 1, slide: 1 }, { page: 2, slide: 2 }, { page: 3, slide: 4 }] })
  const file = path.join(app.workspace, 'decks', 'colors.pdf')
  expect(await pdfPages(file)).toEqual([expect.stringContaining('Red slide'), expect.stringContaining('Green slide'), expect.stringContaining('Yellow slide')])
  const vp = (await (await getDocument({ data: new Uint8Array(await fs.readFile(file)) }).promise).getPage(1)).getViewport({ scale: 1 })
  expect(vp.width / vp.height).toBeCloseTo(16 / 9, 2)

  await expect.poll(() => app.page.evaluate(target => window.__cateE2E!.panelForFile(target), file)).not.toBeNull()
  const panelId = (await app.page.evaluate(target => window.__cateE2E!.panelForFile(target), file))!
  await expect(pageLabel(app.page, panelId)).toContainText('1 / 3')

  await test.step('saving again reloads the open panel instead of opening a second one', async () => {
    const again = await pptxJson<{ opened: boolean; reloadedPanels: number }>(app, 'pdf', 'decks/colors.pptx')
    expect(again).toMatchObject({ opened: false, reloadedPanels: 1 })
    expect(await app.page.evaluate(() => window.__cateE2E!.panelIdsOfType('document').length)).toBe(1)
  })
})

test('T-E-005 an edit to the deck refreshes its PDF, and the open panel reloads on the same page', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  await pptxJson(app, 'pdf', 'decks/colors.pptx')
  const file = path.join(app.workspace, 'decks', 'colors.pdf')
  await expect.poll(() => app.page.evaluate(target => window.__cateE2E!.panelForFile(target), file)).not.toBeNull()
  const panelId = (await app.page.evaluate(target => window.__cateE2E!.panelForFile(target), file))!
  // Go to page 2 in the viewer.
  await expect(pageLabel(app.page, panelId)).toContainText('1 / 3')
  const pageOne = await settledViewerPage(app.page, panelId)
  await app.page.locator(`[data-panel-host="${panelId}"] [data-pdf-viewer]`).press('ArrowRight')
  await expect(pageLabel(app.page, panelId)).toContainText('2 / 3')
  // The baseline is page 2's own rendering: it must differ from page 1's, so
  // a stale page-1 canvas can never stand in for it.
  const before = await repaintedViewerPage(app.page, panelId, pageOne)

  await writeScript(app, 'retitle.ts', 'export default ({ deck }) => { deck.slides[1].shapes.find(s => s.text === "Green slide").text = "Vert" }')
  const ran = await pptxJson<{ pdfs: Array<{ pdf: string; refreshed: boolean }> }>(app, 'run', 'decks/colors.pptx', 'retitle.ts')
  expect(ran.pdfs).toEqual([{ pdf: 'decks/colors.pdf', refreshed: true }])
  expect((await pdfPages(file))[1]).toContain('Vert')
  await expect(pageLabel(app.page, panelId)).toContainText('2 / 3')
  // The open viewer paints the new bytes on the same page: its pixels leave
  // the pre-edit rendering and settle on a painted page. A viewer that kept
  // the old bytes never leaves `before`, so this fails when the reload does
  // not repaint — the page label alone would pass on a stale viewer.
  await repaintedViewerPage(app.page, panelId, before)
})

interface RecordedPrompt { panelId: string; text: string; images: number }

/** Stand in for Pi in main (as e2e/context-pi.spec.ts does): a new chat's
 *  composer works and the sent prompt is recorded instead of run. */
async function interceptPi(app: PptxApp): Promise<void> {
  await openPiGate(app.electronApp)
  await app.electronApp.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __cateE2EPrompts: RecordedPrompt[] }
    g.__cateE2EPrompts = []
    const replace = (channel: string, handler: (...args: unknown[]) => unknown): void => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (_event, ...args) => handler(...args))
    }
    replace('coding:create', () => ({ ok: true }))
    replace('coding:prompt', (panelId, text, images) => { g.__cateE2EPrompts.push({ panelId: panelId as string, text: text as string, images: Array.isArray(images) ? images.length : 0 }) })
    replace('coding:setAutoCompaction', () => undefined)
    replace('coding:setThinkingLevel', () => undefined)
    replace('coding:getCommands', () => [])
    replace('coding:getState', () => ({}))
    replace('coding:getSessionStats', () => null)
    replace('coding:stop', () => ({ steering: [], followUp: [] }))
    replace('coding:dispose', () => undefined)
    replace('coding:listModels', () => [])
  })
}

async function recordedPrompts(app: PptxApp): Promise<RecordedPrompt[]> {
  return app.electronApp.evaluate(() => (globalThis as unknown as { __cateE2EPrompts: RecordedPrompt[] }).__cateE2EPrompts)
}

async function openChatPanel(app: PptxApp): Promise<{ panelId: string; nodeId: string }> {
  const panelId = await app.page.evaluate((point) => window.__cateE2E!.createCateAgent(point), { x: 700, y: 620 })
  const nodeId = await nodeIdOf(app.page, panelId)
  await bringNodeIntoView(app.page, nodeId, { x: 360, y: 150 })
  await waitForFirstPaint(app.page, `[data-panel-host="${panelId}"] textarea`)
  return { panelId, nodeId }
}

// The message box, not a suggested-reply field above it (as e2e/context-pi.spec.ts).
const chatComposer = (page: import('playwright').Page, panelId: string) =>
  page.locator(`[data-panel-host="${panelId}"] textarea:not([aria-label^="Reply "])`).first()
const chatChips = (page: import('playwright').Page, panelId: string) =>
  page.locator(`[data-panel-host="${panelId}"] [data-testid="context-chip"]`)

test('T-E-006 a PDF page captured with the context keys leads, in any chat, to the slide it shows', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  await pptxJson(app, 'pdf', 'decks/colors.pptx')
  const file = path.join(app.workspace, 'decks', 'colors.pdf')
  await expect.poll(() => app.page.evaluate(target => window.__cateE2E!.panelForFile(target), file)).not.toBeNull()
  const panelId = (await app.page.evaluate(target => window.__cateE2E!.panelForFile(target), file))!
  // The capture reads the focused panel: make it the PDF panel, as a click on it does
  // (the canvas toolbar sits over the middle of the panel where it opened).
  await expect(pageLabel(app.page, panelId)).toContainText('1 / 3')
  await app.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
  const viewer = app.page.locator(`[data-panel-host="${panelId}"] [data-pdf-viewer]`)
  await viewer.press('ArrowRight')
  await expect(pageLabel(app.page, panelId)).toContainText('2 / 3')
  await viewer.press('ArrowRight')
  await expect(pageLabel(app.page, panelId)).toContainText('3 / 3')

  const capture = await pressAndCapture(app.page)
  const levels = capture.envelope.path
  expect(levels.at(-1)).toMatchObject({ kind: 'page', label: 'p. 3' })
  const fileLevel = levels.find(level => level.kind === 'file')
  expect(fileLevel?.id, 'the capture names the PDF file').toBeTruthy()

  await test.step('the captured page is copied and pasted into a new chat as its reference', async () => {
    // The copy chord captures the focused panel again and writes its token to
    // the clipboard (§7.4). The readout may have taken focus, so make the PDF
    // panel the focused one first, as a click on it does.
    await focusPanel(app.page, panelId)
    const copied = await pressAndCapture(app.page, copyChord())
    await expect.poll(async () => (await clipboardFlavors(app.electronApp)).text).toBe('@context[page "colors.pdf p. 3"]')

    await interceptPi(app)
    const pi = await openChatPanel(app)
    await focusPanel(app.page, pi.panelId)
    const box = chatComposer(app.page, pi.panelId)
    await box.fill('What slide is this?')
    await pasteFromClipboard(app.electronApp, app.page)
    await expect(chatChips(app.page, pi.panelId)).toHaveCount(1)
    const chip = chatChips(app.page, pi.panelId).first()
    await expect(chip).toHaveAttribute('data-attached', 'true')
    await expect(chip.locator('.ctx-kind')).toHaveText('page')
    await expect(chip.locator('.ctx-label')).toHaveText('colors.pdf p. 3')
    await box.press('Enter')
    await expect.poll(async () => (await recordedPrompts(app)).length, { timeout: 10_000 }).toBe(1)
    const [prompt] = await recordedPrompts(app)
    expect(prompt.text.startsWith('What slide is this? @context[page "colors.pdf p. 3"]')).toBe(true)
    // The sent block carries the pasted capture's own payload.
    const lines = prompt.text.split('\n')
    expect(JSON.parse(lines[lines.length - 2])).toEqual(copied.envelope)
  })

  // What an agent in a new chat does with that reference: outline the PDF the
  // capture names — not a separately typed path — to find its deck and slide.
  const outline = await pptxJson<{ deck: string; pdf: { pages: Array<{ page: number; slide: number }> } }>(app, 'outline', fileLevel!.id!)
  expect(outline.deck).toBe('decks/colors.pptx')
  expect(outline.pdf.pages.find(entry => entry.page === 3)?.slide).toBe(4)
})

test('T-E-013 in a remote workspace a deck saved as a PDF is written on the remote side and opens in the PDF viewer', async () => {
  const app = await launchPptxApp([], { terminal: false })
  const remote = await openRemoteDecks(app, ['colors.pptx'])

  const saved = await pptxJson<{ pdf: string; opened: boolean }>(remote, 'pdf', 'decks/colors.pptx')
  expect(saved).toMatchObject({ pdf: 'decks/colors.pdf', opened: true })
  const file = path.join(remote.host, 'decks', 'colors.pdf')
  expect(await pdfPages(file)).toEqual([expect.stringContaining('Red slide'), expect.stringContaining('Green slide'), expect.stringContaining('Yellow slide')])
  expect(await fs.stat(path.join(app.workspace, 'decks', 'colors.pdf')).then(() => true, () => false), 'nothing is written locally').toBe(false)

  // The panel holds the PDF by its remote locator.
  const locator = `${remote.rootPath}/decks/colors.pdf`
  await expect.poll(() => app.page.evaluate(target => window.__cateE2E!.panelForFile(target), locator)).not.toBeNull()
  const panelId = (await app.page.evaluate(target => window.__cateE2E!.panelForFile(target), locator))!
  await expect(pageLabel(app.page, panelId)).toContainText('1 / 3')
})
