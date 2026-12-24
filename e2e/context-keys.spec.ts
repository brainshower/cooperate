// Context Service — the key catchers: per-platform defaults, exactly one capture per press on every renderer surface, browser guest and extension guest, the copy action on the same catchers, Escape in a guest with the readout open, and rebinding without restart — Phase 7.1, 7.2 (REQ-022, REQ-023, REQ-025, REQ-032; INV-07, INV-09)
// Test Plan: context-service §4.1.22, §4.1.23, §4.1.25, §4.2.1
// One app per test, closed in afterEach: the context fixture for every test but
// the two in "extension guest", which launch the extension fixture instead.
// Renderer presses use page.keyboard (the renderer listener path); guest
// presses are injected into the guest WebContents with sendInputEvent so
// main's before-input-event hook runs (Test Plan §2.3). "Exactly once" is read from the capture sequence number and
// the window's dispatch count (both through window.__cateE2E). Runs on macOS
// and, under xvfb-run, on Linux ([ASSUMPTION-02]).
import { test, expect } from '@playwright/test'
import http from 'node:http'
import path from 'node:path'
import { copyFileSync } from 'node:fs'
import type { Page } from 'playwright'
import { runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { bringNodeIntoView } from './fixtures/electron-app'
import { copyChord, foreignReadoutChord, lastCapture, pressChord, pressInGuest, readoutChord, type Chord } from './fixtures/context'
import {
  activePanelId, clickIntoGuest, detachToWindow, editorSelect, focusPanel, guestPageHtml, launchContextFixture, launchExtensionFixture,
  openFile, openPiGate, panelIdOfNode, pressExactlyOnce, type ContextFixture, type ExtensionFixture, waitForCaptureAfter,
} from './fixtures/context-app'

const IS_LINUX = process.platform === 'linux'
/** The other platform's default copy chord: not a binding on this one. */
const FOREIGN_COPY_CHORD: Chord = IS_LINUX ? { key: 'c', modifiers: ['meta', 'control'] } : { key: 'c', modifiers: ['control', 'alt'] }
/** The chord T-E-024 rebinds the readout action to. */
// Rebind to an unused chord. K with these modifiers is Quick Chat's default.
const REBOUND_READOUT_CHORD: Chord = process.platform === 'darwin' ? { key: 'j', modifiers: ['meta', 'control'] } : { key: 'j', modifiers: ['control', 'alt'] }
const KEY_NAME = { meta: 'Meta', control: 'Control', alt: 'Alt', shift: 'Shift' } as const

async function seqOf(page: Page): Promise<number> {
  return (await lastCapture(page))?.seq ?? 0
}

async function dispatchesOf(page: Page): Promise<number> {
  return page.evaluate(() => window.__cateE2E!.contextActionDispatches())
}

/** Press the copy chord and assert exactly ONE capture, one dispatch, and no
 *  floating readout opened (T-E-049). */
async function copyExactlyOnce(page: Page): Promise<void> {
  const before = await seqOf(page)
  const dispatchesBefore = await dispatchesOf(page)
  const readouts = await page.getByTestId('context-readout').count()
  await pressChord(page, copyChord())
  await expect.poll(() => seqOf(page), { timeout: 6_000 }).toBe(before + 1)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- "exactly once": a second, late capture has no signal of its own; 400 ms is the window it would land in
  await page.waitForTimeout(400)
  expect(await seqOf(page)).toBe(before + 1)
  expect(await dispatchesOf(page)).toBe(dispatchesBefore + 1)
  expect((await lastCapture(page))?.source).toBe('copy')
  await expect(page.getByTestId('context-readout')).toHaveCount(readouts)
}

test.describe('context fixture', () => {
  let f: ContextFixture

  test.beforeEach(async () => { f = await launchContextFixture() })

  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
  test.afterEach(async ({}, info) => {
    if (f && info.status !== info.expectedStatus && !f.page.isClosed()) {
      await f.page.screenshot({ path: info.outputPath('keys-failure.png') })
        .then(() => info.attach('keys-failure', { path: info.outputPath('keys-failure.png'), contentType: 'image/png' }))
        .catch(() => undefined)
    }
    if (f) await f.close()
  })

  test('T-E-020 the host platform\'s default readout chord fires once and the other platform\'s does nothing', async () => {
    const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
    await focusPanel(f.page, terminalPanelId)
    const before = await seqOf(f.page)
    const dispatchesBefore = await dispatchesOf(f.page)
    await pressChord(f.page, foreignReadoutChord())
    // keyboard.press resolves once the page has handled the keydown, and the key
    // handler counts a matched action in that same task (runContextAction), so
    // an unchanged count here means the foreign chord ran nothing.
    expect(await dispatchesOf(f.page)).toBe(dispatchesBefore)
    // The host chord then captures exactly once, numbered from before the
    // foreign chord: a late capture from it would show here as a skipped number.
    expect((await pressExactlyOnce(f.page, readoutChord())).seq).toBe(before + 1)
    expect(await dispatchesOf(f.page)).toBe(dispatchesBefore + 1)
  })

  // T-E-047, the Linux leg of T-E-020 (INV-09; [ASSUMPTION-02]). Its own test, so
  // a macOS run REPORTS it skipped instead of passing with the leg silently absent.
  // Run it with `xvfb-run -a npx playwright test e2e/context-keys.spec.ts --retries=0`.
  test('T-E-047 on Linux, Ctrl+C still copies in the editor and still interrupts a running terminal command', async () => {
    // eslint-disable-next-line playwright/no-skipped-test -- a platform gate (standard §6): this leg is Linux-only and must report skipped elsewhere
    test.skip(!IS_LINUX, 'Linux-only: INV-09 (the Linux defaults use Alt, so plain Ctrl+C is untouched)')
    const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
    await focusPanel(f.page, terminalPanelId)
    const before = await seqOf(f.page)

    await test.step('Ctrl+C in the editor copies the selection', async () => {
      const filePath = f.file('copy.txt', 'copy this text\n')
      const editor = await openFile(f.page, filePath, { x: 700, y: 120 })
      await focusPanel(f.page, editor.panelId)
      await editorSelect(f.page, editor.panelId, { startLine: 1, startColumn: 1, endLine: 1, endColumn: 15 })
      await f.app.evaluate(({ clipboard }) => clipboard.writeText('stale'))
      await f.page.keyboard.press('Control+c')
      await expect.poll(() => f.app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 5_000 }).toBe('copy this text')
      expect(await seqOf(f.page)).toBe(before)
    })

    await test.step('Ctrl+C in the terminal interrupts a running command', async () => {
      await focusPanel(f.page, terminalPanelId)
      await f.page.locator(`[data-node-id="${f.terminal}"] .xterm-helper-textarea`).focus()
      expect(await f.page.evaluate(({ id, data }) => window.__cateE2E!.writeTerminal(id, data), { id: f.terminal, data: 'sleep 30\r' })).toBe(true)
      // eslint-disable-next-line playwright/no-wait-for-timeout -- lets the shell start `sleep 30`; a running command shows nothing on screen to wait on, and a Ctrl+C before it starts would interrupt nothing
      await f.page.waitForTimeout(500)
      await f.page.keyboard.press('Control+c')
      const echo = await runInCateTerminal(f.page, f.terminal, 'echo interrupted-ok', 10_000)
      expect(echo.output).toContain('interrupted-ok')
      expect(await seqOf(f.page)).toBe(before)
    })
  })

  test('T-E-021 exactly one capture per press on every renderer surface, in the main window and in a dock window', async () => {
    const { boardPanel, editor, doc, pi, map, terminalPanelId, canvasId } = await test.step('open a board, an editor, a PDF, an agent chat and a map', async () => {
      const created = await f.create('Plan')
      await f.add(created.id, 'Once card')
      const boardPanel = await f.showPanel()
      const md = f.file('once.md', '# Once\n\ntyping here\n')
      const editor = await openFile(f.page, md, { x: 700, y: 120 })
      // Document (PDF viewer) — the T-E-014 fixture.
      const pdf = path.join(f.workspace, 'once.pdf')
      copyFileSync(path.resolve(__dirname, '../src/runtime/extract/fixtures/workspace-two-pages.pdf'), pdf)
      const doc = await openFile(f.page, pdf, { x: 1150, y: 120 })
      await expect(f.page.locator(`[data-node-id="${doc.nodeId}"]`).getByText('1 / 2', { exact: true })).toBeVisible({ timeout: 20_000 })
      await openPiGate(f.app)
      const pi = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 700, y: 620 }, [
        { type: 'user', id: 'm-1', text: 'hello', createdAt: Date.now() },
      ] as never))
      const map = await f.showMap([{ id: 'nod_000001', title: 'Alpha' }])
      const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
      const canvasId = (await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()))!
      return { boardPanel, editor, doc, pi, map, terminalPanelId, canvasId }
    })

    await test.step('canvas, nothing focused on it', async () => {
      await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
      await f.page.evaluate((id) => window.__cateE2E!.focusPanel(id), canvasId)
      expect((await pressExactlyOnce(f.page)).envelope.rendering.panel?.type).toBe('canvas')
    })

    await test.step('kanban, a card selected', async () => {
      await bringNodeIntoView(f.page, boardPanel.nodeId, { x: 360, y: 150 })
      await focusPanel(f.page, boardPanel.panelId)
      await f.boardPanel().getByRole('button', { name: 'Once card', exact: true }).click()
      expect((await pressExactlyOnce(f.page)).envelope.rendering.panel?.type).toBe('kanban')
    })

    await test.step('map', async () => {
      await focusPanel(f.page, map.panelId)
      expect((await pressExactlyOnce(f.page)).envelope.rendering.panel?.type).toBe('map')
    })

    await test.step('Monaco, while typing', async () => {
      await focusPanel(f.page, editor.panelId)
      await editorSelect(f.page, editor.panelId, { line: 3, column: 1 })
      await f.page.keyboard.type('abc')
      expect((await pressExactlyOnce(f.page)).envelope.rendering.panel?.type).toBe('editor')
    })

    await test.step('terminal', async () => {
      await focusPanel(f.page, terminalPanelId)
      await f.page.locator(`[data-node-id="${f.terminal}"] .xterm-helper-textarea`).focus()
      expect((await pressExactlyOnce(f.page)).envelope.rendering.panel?.type).toBe('terminal')
    })

    // After the terminal: bringing the PDF node into view scrolls the canvas,
    // and an off-screen terminal node is culled.
    await test.step('document (PDF viewer)', async () => {
      await bringNodeIntoView(f.page, doc.nodeId, { x: 360, y: 150 })
      await focusPanel(f.page, doc.panelId)
      const pdfCapture = await pressExactlyOnce(f.page)
      expect(pdfCapture.envelope.rendering.panel?.type).toBe('document')
      expect(pdfCapture.envelope.path.at(-1)).toMatchObject({ kind: 'page', label: 'p. 1' })
    })

    await test.step('the agent composer, while typing', async () => {
      await bringNodeIntoView(f.page, pi.nodeId, { x: 360, y: 150 })
      await focusPanel(f.page, pi.panelId)
      const composer = f.page.locator(`[data-panel-host="${pi.panelId}"] textarea`).first()
      await composer.click()
      await composer.pressSequentially('draft')
      expect((await pressExactlyOnce(f.page)).envelope.rendering.panel?.type).toBe('cateAgent')
    })

    await test.step('dock window: the editor, while typing', async () => {
      const dockPage = await detachToWindow(f.app, f.page, editor.panelId)
      await dockPage.evaluate((id) => window.__cateE2E!.focusPanel(id), editor.panelId)
      await expect.poll(() => dockPage.evaluate(({ id, at }) => window.__cateE2E!.editorSelect(id, at), { id: editor.panelId, at: { line: 3, column: 1 } }), { timeout: 15_000 }).toBe(true)
      await dockPage.keyboard.type('x')
      const dockRecord = await pressExactlyOnce(dockPage)
      expect(dockRecord.envelope.rendering.panel?.type).toBe('editor')
      expect(dockRecord.envelope.rendering.location?.type).toBe('detached')
    })
  })

  test('T-E-049 the copy action: the host platform\'s default copies exactly once per press on the board, in Monaco while typing, in the terminal and in a dock window\'s editor; a held chord copies once, and the other platform\'s chord does nothing', async () => {
    const { boardPanel, editor, terminalPanelId } = await test.step('open a board and an editor', async () => {
      const created = await f.create('Plan')
      await f.add(created.id, 'Copy once card')
      const boardPanel = await f.showPanel()
      const md = f.file('copy-once.md', '# Once\n\ntyping here\n')
      const editor = await openFile(f.page, md, { x: 700, y: 120 })
      const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
      return { boardPanel, editor, terminalPanelId }
    })

    await test.step('the other platform\'s copy chord does nothing', async () => {
      await focusPanel(f.page, terminalPanelId)
      const dispatchesBefore = await dispatchesOf(f.page)
      await pressChord(f.page, FOREIGN_COPY_CHORD)
      // Counted in the keydown's own task (see T-E-020): unchanged means it ran nothing.
      expect(await dispatchesOf(f.page)).toBe(dispatchesBefore)
    })

    await test.step('kanban, a card selected', async () => {
      await bringNodeIntoView(f.page, boardPanel.nodeId, { x: 360, y: 150 })
      await focusPanel(f.page, boardPanel.panelId)
      await f.boardPanel().getByRole('button', { name: 'Copy once card', exact: true }).click()
      await copyExactlyOnce(f.page)
      expect((await lastCapture(f.page))?.envelope.rendering.panel?.type).toBe('kanban')
    })

    await test.step('Monaco, while typing', async () => {
      await focusPanel(f.page, editor.panelId)
      await editorSelect(f.page, editor.panelId, { line: 3, column: 1 })
      await f.page.keyboard.type('abc')
      await copyExactlyOnce(f.page)
      expect((await lastCapture(f.page))?.envelope.rendering.panel?.type).toBe('editor')
    })

    await test.step('terminal', async () => {
      await focusPanel(f.page, terminalPanelId)
      await f.page.locator(`[data-node-id="${f.terminal}"] .xterm-helper-textarea`).focus()
      await copyExactlyOnce(f.page)
      expect((await lastCapture(f.page))?.envelope.rendering.panel?.type).toBe('terminal')
    })

    // The first keydown, then four auto-repeats. Playwright sends every
    // keyboard.down of a key already held with `repeat: true`, as the OS does
    // while a chord is held, through the same input path as a press.
    await test.step('a held chord copies once', async () => {
      const heldBefore = await seqOf(f.page)
      const heldDispatches = await dispatchesOf(f.page)
      const chord = copyChord()
      for (const modifier of chord.modifiers) await f.page.keyboard.down(KEY_NAME[modifier])
      for (let keydown = 0; keydown < 5; keydown += 1) await f.page.keyboard.down(chord.key)
      await f.page.keyboard.up(chord.key)
      for (const modifier of chord.modifiers) await f.page.keyboard.up(KEY_NAME[modifier])
      // Each keydown was handled when keyboard.down resolved, and a matched action
      // is counted in that task: one dispatch means the repeats ran nothing.
      expect(await dispatchesOf(f.page)).toBe(heldDispatches + 1)
      await expect.poll(() => seqOf(f.page), { timeout: 6_000 }).toBe(heldBefore + 1)
    })

    await test.step('dock window: the editor, while typing', async () => {
      const dockPage = await detachToWindow(f.app, f.page, editor.panelId)
      await dockPage.evaluate((id) => window.__cateE2E!.focusPanel(id), editor.panelId)
      await expect.poll(() => dockPage.evaluate(({ id, at }) => window.__cateE2E!.editorSelect(id, at), { id: editor.panelId, at: { line: 3, column: 1 } }), { timeout: 15_000 }).toBe(true)
      await dockPage.keyboard.type('x')
      await copyExactlyOnce(dockPage)
      expect((await lastCapture(dockPage))?.envelope.rendering.location?.type).toBe('detached')
    })
  })

  test.describe('browser guests', () => {
    let server: http.Server
    let origin: string

    test.beforeEach(async () => {
      server = http.createServer((req, res) => {
        const hostile = (req.url ?? '').startsWith('/hostile')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        if ((req.url ?? '').startsWith('/escape')) {
          // Counts the Escape keydowns the PAGE receives.
          res.end('<!doctype html><html><head><title>Escape page</title></head><body><h1 id="probe">Escape page</h1><p>Click here.</p>'
            + '<script>window.__escapes = 0; window.addEventListener("keydown", (event) => { if (event.key === "Escape") window.__escapes += 1 })</script></body></html>')
          return
        }
        res.end(guestPageHtml(hostile, hostile ? 'Hostile page' : 'Benign page'))
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
      origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    })

    test.afterEach(async () => { await new Promise<void>((resolve) => server.close(() => resolve())) })

    /** Open a browser panel on `url` and click into its page, so the guest is
     *  the focused surface and the panel the active one (preconditions only). */
    async function openBrowserGuest(url: string): Promise<string> {
      const panelId = await f.page.evaluate(({ point, target }) => window.__cateE2E!.createBrowser(point, target), { point: { x: 700, y: 120 }, target: url })
      await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.browserReady(id), panelId), { timeout: 30_000 }).toBe(true)
      // browserReady can precede the navigation; wait for the guest at this URL.
      await expect.poll(() => clickIntoGuest(f.app, url), { timeout: 15_000 }).toBe(true)
      await expect.poll(() => activePanelId(f.page), { timeout: 5_000 }).toBe(panelId)
      return panelId
    }

    const GUEST_PAGES = [
      { path: 'hostile', name: 'a hostile page (prevents and stops every key)' },
      { path: 'benign', name: 'a benign page' },
    ] as const

    for (const guest of GUEST_PAGES) {
      test(`T-E-022 ${guest.name} in a browser guest yields exactly one capture`, async () => {
        const url = `${origin}/${guest.path}`
        const panelId = await openBrowserGuest(url)
        const before = await seqOf(f.page)
        const dispatchesBefore = await dispatchesOf(f.page)
        expect(await pressInGuest(f.app, url, readoutChord())).toBe(true)
        const record = await waitForCaptureAfter(f.page, before)
        expect(record.seq).toBe(before + 1)
        // eslint-disable-next-line playwright/no-wait-for-timeout -- "exactly once": a second, late capture (the guest hook and the menu both firing) has no signal of its own; 600 ms is the window it would land in
        await f.page.waitForTimeout(600)
        expect(await seqOf(f.page)).toBe(before + 1)
        expect(await dispatchesOf(f.page)).toBe(dispatchesBefore + 1)
        await expect(f.page.getByTestId('context-readout')).toHaveCount(1)
        expect(record.envelope.rendering.panel).toEqual({ id: panelId, type: 'browser' })
      })
    }

    for (const guest of GUEST_PAGES) {
      test(`T-E-050 the copy chord in ${guest.name} in a browser guest copies exactly once and opens no readout`, async () => {
        const url = `${origin}/${guest.path}`
        const panelId = await openBrowserGuest(url)
        const before = await seqOf(f.page)
        const dispatchesBefore = await dispatchesOf(f.page)
        expect(await pressInGuest(f.app, url, copyChord())).toBe(true)
        const record = await waitForCaptureAfter(f.page, before)
        expect(record.seq).toBe(before + 1)
        expect(record.source).toBe('copy')
        await expect(f.page.getByTestId('transient-notice')).toHaveAttribute('data-state', 'success')
        // eslint-disable-next-line playwright/no-wait-for-timeout -- "exactly once": a second, late capture has no signal of its own; 600 ms is the window it would land in
        await f.page.waitForTimeout(600)
        expect(await seqOf(f.page)).toBe(before + 1)
        expect(await dispatchesOf(f.page)).toBe(dispatchesBefore + 1)
        await expect(f.page.getByTestId('context-readout')).toHaveCount(0)
        expect(record.envelope.rendering.panel).toEqual({ id: panelId, type: 'browser' })
      })
    }

    test('T-E-048 Escape in a focused browser guest closes the floating readout, consuming that press; with the readout closed, Escape reaches the page', async () => {
      const url = `${origin}/escape`
      await openBrowserGuest(url)
      const escapesSeen = (): Promise<number> => f.app.evaluate(({ webContents }, prefix) => {
        const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(prefix))
        return guest ? guest.executeJavaScript('window.__escapes') as Promise<number> : Promise.resolve(-1)
      }, url)
      expect(await escapesSeen()).toBe(0)

      // Open the readout from the guest; focus stays in the page (REQ-025 AC2).
      const before = await seqOf(f.page)
      expect(await pressInGuest(f.app, url, readoutChord())).toBe(true)
      await waitForCaptureAfter(f.page, before)
      await expect(f.page.getByTestId('context-readout')).toHaveCount(1)

      // Escape in the guest closes it and is consumed: the page never sees it.
      expect(await pressInGuest(f.app, url, { key: 'Escape', modifiers: [] })).toBe(true)
      await expect(f.page.getByTestId('context-readout')).toHaveCount(0)
      // eslint-disable-next-line playwright/no-wait-for-timeout -- the page's own keydown runs in the guest, unordered with the host's close; 300 ms lets a leaked Escape reach __escapes before it is read
      await f.page.waitForTimeout(300)
      expect(await escapesSeen()).toBe(0)

      // With the readout closed, Escape is the page's own.
      expect(await pressInGuest(f.app, url, { key: 'Escape', modifiers: [] })).toBe(true)
      await expect.poll(escapesSeen, { timeout: 3_000 }).toBe(1)
      await expect(f.page.getByTestId('context-readout')).toHaveCount(0)
    })
  })

  test('T-E-024 rebinding the readout action in Settings works on a renderer surface and with a guest focused, without restart; the old binding does nothing', async () => {
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(guestPageHtml(false, 'Rebind page')) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/page`
    const newChord = REBOUND_READOUT_CHORD
    try {
      await test.step('rebind the readout action in Settings → Shortcuts', async () => {
        await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'keyboard-shortcuts' }))
        // The row and its recorder button carry `data-shortcut-action` and
        // `data-shortcut-recorder` (ShortcutSettings.tsx, ShortcutRecorder.tsx); the
        // recorder button's name is the current binding, which differs by platform.
        const row = f.page.locator('[data-shortcut-action="contextReadout"]')
        await expect(row).toBeVisible({ timeout: 10_000 })
        await expect(row).toContainText('Show Context Capture')
        await row.scrollIntoViewIfNeeded()
        await row.locator('[data-shortcut-recorder]').click()
        await pressChord(f.page, newChord)
        await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.customShortcuts())).toMatchObject({ contextReadout: expect.objectContaining({ key: newChord.key }) })
        await f.page.evaluate(() => window.__cateE2E!.closeSettings())
      })

      await test.step('renderer surface: the old binding does nothing, the new one captures once', async () => {
        const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
        await focusPanel(f.page, terminalPanelId)
        const before = await seqOf(f.page)
        const dispatchesBefore = await dispatchesOf(f.page)
        await pressChord(f.page, readoutChord())
        // Counted in the keydown's own task (see T-E-020): unchanged means the old binding ran nothing.
        expect(await dispatchesOf(f.page)).toBe(dispatchesBefore)
        expect((await pressExactlyOnce(f.page, newChord)).seq).toBe(before + 1)
        expect(await dispatchesOf(f.page)).toBe(dispatchesBefore + 1)
      })

      await test.step('browser guest: the old binding does nothing, the new one captures once', async () => {
        const panelId = await f.page.evaluate(({ point, target }) => window.__cateE2E!.createBrowser(point, target), { point: { x: 700, y: 120 }, target: url })
        await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.browserReady(id), panelId), { timeout: 30_000 }).toBe(true)
        await expect.poll(() => clickIntoGuest(f.app, url), { timeout: 15_000 }).toBe(true)
        await expect.poll(() => activePanelId(f.page), { timeout: 5_000 }).toBe(panelId)
        const guestBefore = await seqOf(f.page)
        const guestDispatches = await dispatchesOf(f.page)
        expect(await pressInGuest(f.app, url, readoutChord())).toBe(true)
        // eslint-disable-next-line playwright/no-wait-for-timeout -- a guest key reaches the host by IPC from main, so "the old binding ran nothing" has no signal; 600 ms is the window its capture would land in. (Pressing the new chord at once would not tell a stale guest hook, where only the old chord matches, from a working one.)
        await f.page.waitForTimeout(600)
        expect(await seqOf(f.page)).toBe(guestBefore)
        expect(await dispatchesOf(f.page)).toBe(guestDispatches)
        expect(await pressInGuest(f.app, url, newChord)).toBe(true)
        const record = await waitForCaptureAfter(f.page, guestBefore)
        expect(record.seq).toBe(guestBefore + 1)
        expect(await dispatchesOf(f.page)).toBe(guestDispatches + 1)
        expect(record.envelope.rendering.panel).toEqual({ id: panelId, type: 'browser' })
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

// The two extension-guest tests use the extension fixture (a sideloaded
// extension opened as a panel) instead of the context fixture: one app per
// test, closed in afterEach so a failure keeps its evidence (E2E-042).
test.describe('extension guest', () => {
  let ext: ExtensionFixture

  test.beforeEach(async () => { ext = await launchExtensionFixture() })

  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
  test.afterEach(async ({}, info) => {
    if (ext && info.status !== info.expectedStatus && !ext.page.isClosed()) {
      await ext.page.screenshot({ path: info.outputPath('keys-failure.png') })
        .then(() => info.attach('keys-failure', { path: info.outputPath('keys-failure.png'), contentType: 'image/png' }))
        .catch(() => undefined)
    }
    if (ext) await ext.close()
  })

  test('T-E-051 the copy chord in an extension <webview> guest copies exactly once and opens no readout', async () => {
    expect(await clickIntoGuest(ext.app, ext.guestUrl)).toBe(true)
    await expect.poll(() => activePanelId(ext.page), { timeout: 5_000 }).toBe(ext.panelId)
    const before = await seqOf(ext.page)
    const dispatchesBefore = await dispatchesOf(ext.page)
    expect(await pressInGuest(ext.app, ext.guestUrl, copyChord())).toBe(true)
    const record = await waitForCaptureAfter(ext.page, before)
    expect(record.seq).toBe(before + 1)
    expect(record.source).toBe('copy')
    // eslint-disable-next-line playwright/no-wait-for-timeout -- "exactly once": a second, late capture has no signal of its own; 600 ms is the window it would land in
    await ext.page.waitForTimeout(600)
    expect(await seqOf(ext.page)).toBe(before + 1)
    expect(await dispatchesOf(ext.page)).toBe(dispatchesBefore + 1)
    await expect(ext.page.getByTestId('context-readout')).toHaveCount(0)
    await expect(ext.page.getByTestId('transient-notice')).toHaveAttribute('data-state', 'success')
    expect(record.envelope.rendering.panel).toEqual({ id: ext.panelId, type: 'extension' })
  })

  test('T-E-023 an extension <webview> guest yields exactly one capture', async () => {
    expect(await clickIntoGuest(ext.app, ext.guestUrl)).toBe(true)
    await expect.poll(() => activePanelId(ext.page), { timeout: 5_000 }).toBe(ext.panelId)
    const before = await seqOf(ext.page)
    expect(await pressInGuest(ext.app, ext.guestUrl, readoutChord())).toBe(true)
    const record = await waitForCaptureAfter(ext.page, before)
    expect(record.seq).toBe(before + 1)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- "exactly once": a second, late capture has no signal of its own; 600 ms is the window it would land in
    await ext.page.waitForTimeout(600)
    expect(await seqOf(ext.page)).toBe(before + 1)
    await expect(ext.page.getByTestId('context-readout')).toHaveCount(1)
    expect(record.envelope.rendering.panel).toEqual({ id: ext.panelId, type: 'extension' })
  })
})
