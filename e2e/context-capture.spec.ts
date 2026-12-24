// Context Service — capture: every surface at every depth, the same resource under different rendering, multi-canvas, truncation, browser page selection — Phase 7.1, 7.3 (REQ-001, REQ-002, REQ-003, REQ-004, REQ-005, REQ-008, REQ-009, REQ-010, REQ-011, REQ-012, REQ-013, REQ-014, REQ-015, REQ-016, REQ-017, REQ-018, REQ-019, REQ-020, REQ-031, REQ-039)
// Test Plan: context-service §4.1, §4.4
// Assertions are on the payload object via window.__cateE2E.lastContextCapture()
// (Test Plan §1, "The organising principle"); the readout chord is a real key
// press on the page, or injected into a browser/extension guest so main's
// before-input-event runs. The harness arranges state (panel focus, docking,
// editor and DOM selections). One app per test: the tests in the "board
// fixture" describe each get the context fixture, launched in its beforeEach and
// closed in its afterEach so a failure keeps its evidence; T-E-017, in the
// "extension guest" describe, launches only its own extension app, also closed
// in afterEach.
import { test, expect, type Locator } from '@playwright/test'
import { settleCamera } from './fixtures/camera'
import http from 'node:http'
import path from 'node:path'
import { copyFileSync } from 'node:fs'
import type { CaptureRecord } from '../src/shared/contextCapture'
import { runCate } from './fixtures/workspace-cli-terminal'
import { lastCapture, pressInGuest, readoutChord } from './fixtures/context'
import {
  activePanelId, captureWithSymbols, clickBlankInGuest, clickIntoGuest, detachToWindow, dismissReadout, editorSelect, focusPanel, focusWindowOf, guestPageHtml, kinds, launchContextFixture,
  launchExtensionFixture, leaf, openFile, openPiGate, panelIdOfNode, pressAndCapture, readoutJson, seedTerminalPanel, selectCardForCapture, selectMapNodeForCapture,
  SELECTION_FRAME_TEXT, SELECTION_PAGE_TEXT, selectionFrameHtml, selectionPageHtml, tripleClickInGuest,
  type ContextFixture, type ExtensionFixture, waitForCaptureAfter,
} from './fixtures/context-app'

let f: ContextFixture

const board = () => f.boardPanel()
const face = (title: string) => board().getByRole('button', { name: title, exact: true })
const details = () => f.page.getByRole('complementary', { name: 'Card details' })

/** Serve the selection fixture: `/page` with one same-origin iframe at `/frame`. */
async function serveSelectionFixture(): Promise<{ origin: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(req.url?.startsWith('/frame') ? selectionFrameHtml() : selectionPageHtml('/frame'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return {
    origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function openSelectionPage(url: string): Promise<string> {
  const browserPanelId = await f.page.evaluate(({ point, target }) => window.__cateE2E!.createBrowser(point, target), { point: { x: 700, y: 120 }, target: url })
  await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.browserReady(id), browserPanelId), { timeout: 30_000 }).toBe(true)
  await settleCamera(f.page)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserLivePages().find(p => p.panelId === id)?.live, browserPanelId)).toBe(true)
  // The iframe has loaded its paragraph before any input lands. A frame still
  // loading reads as '' (the poll must not throw).
  await expect.poll(() => f.app.evaluate(async ({ webContents }, prefix) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(prefix))
    const frame = guest?.mainFrame.framesInSubtree[1]
    return frame ? String(await frame.executeJavaScript('document.readyState + ":" + (document.getElementById("inner")?.textContent ?? "")').catch(() => '')) : ''
  }, url), { timeout: 15_000 }).toBe(`complete:${SELECTION_FRAME_TEXT}`)
  return browserPanelId
}

/** The trimmed selection text of every frame of the guest, in
 *  framesInSubtree order — a test-side probe that proves both documents hold
 *  a selection before the tiebreak capture, so the assertion cannot pass on a
 *  single candidate. */
async function guestSelectionTexts(urlPrefix: string): Promise<string[]> {
  return f.app.evaluate(async ({ webContents }, prefix) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(prefix))
    if (!guest) return []
    const texts: string[] = []
    for (const frame of guest.mainFrame.framesInSubtree) {
      texts.push(String(await frame.executeJavaScript('String(document.getSelection() || "")')).trim())
    }
    return texts
  }, urlPrefix)
}

/** Press the readout chord inside the guest and wait for the capture. */
async function captureFromGuest(url: string): Promise<CaptureRecord> {
  const before = (await lastCapture(f.page))?.seq ?? 0
  expect(await pressInGuest(f.app, url, readoutChord())).toBe(true)
  return waitForCaptureAfter(f.page, before)
}

/** Seed the two files the pinned-search cases search (T-E-018, T-E-045, T-E-046). */
function seedSearchFiles(): void {
  f.file('notes.txt', 'negotiation exactneedle\n')
  f.file('other.txt', 'nothing here\n')
}

/** Open the workspace search overlay on `exactneedle`, switch it to text mode,
 *  run it and pin it to the canvas. Returns the pinned panel and its id. */
async function pinTextModeSearch(): Promise<{ textPanel: Locator; textPanelId: string }> {
  const overlay = f.page.getByRole('dialog', { name: 'Workspace search' })
  await f.page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('exactneedle'))
  await expect(overlay).toBeVisible()
  await overlay.getByRole('button', { name: 'Text mode' }).click()
  await overlay.getByRole('textbox', { name: 'Search query' }).press('Enter')
  await expect(overlay.getByTestId('search-line')).toHaveCount(1, { timeout: 30_000 })
  await overlay.getByRole('button', { name: 'Pin to canvas' }).click()
  const textPanel = f.page.getByTestId('search-panel')
  await expect(textPanel).toBeVisible()
  await expect(textPanel.getByTestId('search-line')).toHaveCount(1)
  const textNode = f.page.locator('[data-node-id]').filter({ has: textPanel })
  const textPanelId = await panelIdOfNode(f.page, (await textNode.getAttribute('data-node-id'))!)
  return { textPanel, textPanelId }
}

test.describe('board fixture', () => {
  test.beforeEach(async () => { f = await launchContextFixture() })

  // closeApp (through f.close) keeps the screenshot and trace of a failed test.
  test.afterEach(async () => { await f?.close() })

  test('T-E-033 lastContextCapture() is null before a capture and a record with envelope, sequence and source after', async () => {
    expect(await lastCapture(f.page)).toBeNull()
    const record = await pressAndCapture(f.page)
    expect(record.source).toBe('readout')
    expect(record.seq).toBe(1)
    expect(typeof record.assemblyMs).toBe('number')
    expect(record.envelope.path[0]).toMatchObject({ kind: 'workspace' })
    expect(Object.keys(record.envelope).sort()).toEqual(['capturedAt', 'path', 'rendering'])
  })

  test('T-E-004 with no panel focused the capture is the workspace alone', async () => {
    await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    const record = await pressAndCapture(f.page)
    expect(record.envelope.path).toEqual([{ kind: 'workspace', id: expect.any(String), label: expect.any(String), detail: { truncated: false } }])
    expect(record.envelope.rendering.panel).toBeNull()
    expect(record.envelope.rendering.location).toBeNull()
    expect(typeof record.envelope.rendering.windowId).toBe('number')
  })

  test('T-E-008 board depths: nothing selected, card clicked, keyboard-selected (pane closed), opened with Enter, text selected in a comment — attributed to the card whose pane is open', async () => {
    const created = await f.create('Plan')
    const card = await f.add(created.id, 'Wire PTT turn boundary', ['--description', 'The full description of the card.'])
    const second = await f.add(created.id, 'Second card', ['--description', 'Another card.'])
    await runCate(f.page, f.terminal, 'board', 'comment', card.id, 'A comment worth selecting')
    await runCate(f.page, f.terminal, 'board', 'comment', second.id, 'A comment on the second card')
    const { panelId } = await f.showPanel()
    await focusPanel(f.page, panelId)

    await test.step('with nothing selected the capture is the board', async () => {
      const none = await pressAndCapture(f.page)
      expect(kinds(none)).toEqual(['workspace', 'board'])
      expect(leaf(none)).toMatchObject({ kind: 'board', id: created.id, label: 'Plan', detail: { truncated: false } })
      expect(none.envelope.rendering.panel).toEqual({ id: panelId, type: 'kanban' })
      expect(none.envelope.rendering.location).toMatchObject({ type: 'canvas' })
    })

    await test.step('a clicked card (selected and opened in the detail pane) is the leaf', async () => {
      await dismissReadout(f.page)
      await face('Wire PTT turn boundary').click()
      await expect(details()).toBeVisible()
      const selected = await pressAndCapture(f.page)
      expect(kinds(selected)).toEqual(['workspace', 'board', 'column', 'card'])
      expect(selected.envelope.path[2]).toMatchObject({ kind: 'column', id: expect.any(String), label: expect.any(String) })
      expect(leaf(selected)).toMatchObject({
        kind: 'card', id: card.id, label: 'Wire PTT turn boundary',
        detail: { truncated: false, description: 'The full description of the card.', assignee: null, updated_at: expect.any(String) },
        relations: { blocks: [], waitsFor: [] },
      })
      for (const ancestor of selected.envelope.path.slice(0, -1)) expect('detail' in ancestor).toBe(false)
    })

    await test.step('a card selected with the keyboard while the pane is closed is the leaf', async () => {
      // Escape closes the pane (the first Escape closes the readout),
      // ArrowDown moves the selection.
      await dismissReadout(f.page)
      await f.page.keyboard.press('Escape')
      await expect(details()).toHaveCount(0)
      await f.page.keyboard.press('ArrowDown')
      await expect(face('Second card')).toHaveAttribute('data-selected', 'true')
      const keyboard = await pressAndCapture(f.page)
      expect(kinds(keyboard)).toEqual(['workspace', 'board', 'column', 'card'])
      expect(leaf(keyboard)).toMatchObject({ kind: 'card', id: second.id, label: 'Second card', detail: { description: 'Another card.' } })
    })

    await test.step('the card opened with Enter gives the same path, with the pane visible', async () => {
      await dismissReadout(f.page)
      await f.page.keyboard.press('Enter')
      await expect(details()).toBeVisible()
      await expect(details().locator('[data-comment-index="0"]')).toBeVisible()
      const opened = await pressAndCapture(f.page)
      expect(kinds(opened)).toEqual(['workspace', 'board', 'column', 'card'])
      expect(leaf(opened)).toMatchObject({ kind: 'card', id: second.id })
    })

    await test.step('text selected in a comment belongs to the card whose pane is open, not the keyboard-selected card', async () => {
      // Move the keyboard selection back to the first card while the
      // second card's pane stays open, then select text in the pane's comment.
      await dismissReadout(f.page)
      // Closing the readout restores its previous DOM selection on the next frame.
      // Let that finish before selecting the comment, so it cannot replace the
      // selection this assertion is intended to capture.
      await f.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await f.page.keyboard.press('ArrowUp')
      await expect(face('Wire PTT turn boundary')).toHaveAttribute('data-selected', 'true')
      await expect(details().locator('[data-comment-index="0"]')).toBeVisible()
      expect(await f.page.evaluate((id) => window.__cateE2E!.selectDom(`[data-panel-host="${id}"] [data-comment-index="0"] p`), panelId)).toBe(true)
      expect(await f.page.evaluate(() => window.getSelection()?.toString())).toBe('A comment on the second card')
      const comment = await pressAndCapture(f.page)
      expect(kinds(comment)).toEqual(['workspace', 'board', 'column', 'card', 'comment'])
      expect(comment.envelope.path[3]).toEqual({ kind: 'card', id: second.id, label: 'Second card' })
      expect(leaf(comment)).toMatchObject({ kind: 'comment', id: null, index: 0, author: f.actor.id, timestamp: expect.any(String) })
      expect(leaf(comment).label).toMatch(/ · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
      expect(leaf(comment).detail?.text).toContain('A comment on the second card')
      expect(JSON.stringify(comment.envelope)).not.toContain('A comment worth selecting')
    })
  })

  test('T-E-002 truncation in the running app: a 1,500-character editor selection and card description report truncated with 1,000 characters', async () => {
    const created = await f.create('Plan')
    const longText = 'x'.repeat(1500)
    const card = await f.add(created.id, 'Long card', ['--description', longText])
    const { panelId } = await f.showPanel()
    await focusPanel(f.page, panelId)
    await face('Long card').click()
    const cardCapture = await pressAndCapture(f.page)
    expect(leaf(cardCapture)).toMatchObject({ kind: 'card', id: card.id })
    expect(leaf(cardCapture).detail?.truncated).toBe(true)
    expect(Array.from(String(leaf(cardCapture).detail?.description))).toHaveLength(1000)

    const filePath = f.file('long.txt', `${longText}\n`)
    const editor = await openFile(f.page, filePath, { x: 700, y: 120 })
    await focusPanel(f.page, editor.panelId)
    await editorSelect(f.page, editor.panelId, { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1501 })
    const selection = await pressAndCapture(f.page)
    expect(leaf(selection)).toMatchObject({ kind: 'selection', range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1501 } })
    expect(leaf(selection).detail?.truncated).toBe(true)
    expect(Array.from(String(leaf(selection).detail?.text))).toHaveLength(1000)
  })

  test('T-E-003 relations in the running app: a card that blocks another and a map node with a noted related link', async () => {
    const created = await f.create('Plan')
    const blocker = await f.add(created.id, 'Blocker card')
    const blocked = await f.add(created.id, 'Blocked card')
    await runCate(f.page, f.terminal, 'board', 'link', blocker.id, '--blocks', blocked.id)
    const { panelId } = await f.showPanel()
    await focusPanel(f.page, panelId)
    await selectCardForCapture(face('Blocker card'))
    const cardCapture = await pressAndCapture(f.page)
    expect(leaf(cardCapture).relations).toEqual({ blocks: [{ id: blocked.id, label: 'Blocked card' }], waitsFor: [] })
    await dismissReadout(f.page)

    await f.showMap([
      { id: 'nod_000001', title: 'Alpha', body: 'Alpha body' },
      { id: 'nod_000002', title: 'Beta', body: 'Beta body', links: [{ other: 'nod_000003', note: 'because' }] },
      { id: 'nod_000003', title: 'Gamma' },
    ])
    await selectMapNodeForCapture(f.mapPanel(), 'nod_000002')
    const nodeCapture = await pressAndCapture(f.page)
    expect(leaf(nodeCapture)).toMatchObject({ kind: 'node', id: 'nod_000002', label: 'Beta', detail: { truncated: false, body: 'Beta body' } })
    expect(leaf(nodeCapture).relations).toEqual({ related: [{ id: 'nod_000003', label: 'Gamma', note: 'because' }] })
  })

  test('T-E-005 a panel closed after a capture leaves the capture, the readout and cooperate context unchanged; --live reports what is focused now', async () => {
    const created = await f.create('Plan')
    const card = await f.add(created.id, 'Closing card')
    const { panelId } = await f.showPanel()
    await focusPanel(f.page, panelId)

    const captured = await test.step('capture a clicked card', async () => {
      await face('Closing card').click()
      const record = await pressAndCapture(f.page)
      expect(leaf(record)).toMatchObject({ kind: 'card', id: card.id })
      await expect(f.page.getByTestId('context-readout')).toBeVisible()
      return record
    })

    await test.step('closing the panel leaves the capture, the readout and cooperate context unchanged', async () => {
      await f.page.evaluate((id) => window.__cateE2E!.closePanel(id), panelId)
      await expect(board()).toHaveCount(0)
      // "Nothing changed" has no signal of its own: give a stray re-capture the
      // close might trigger (focus moving to the next panel) time to land before
      // checking that the held capture is unchanged.
      // eslint-disable-next-line playwright/no-wait-for-timeout -- waits for the absence of a capture; no event marks it
      await f.page.waitForTimeout(300)
      expect(await lastCapture(f.page)).toEqual(captured)
      expect(await readoutJson(f.page)).toEqual(captured.envelope)
      const held = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
      expect(held.capture).toEqual(captured.envelope)
    })

    await test.step('cooperate context --live reports what is focused now and leaves the held capture alone', async () => {
      const live = JSON.parse(await runCate(f.page, f.terminal, 'context', '--live', '--json')) as { capture: CaptureRecord['envelope']; live: boolean }
      expect(live.live).toBe(true)
      expect(live.capture.path.map((level) => level.kind)).not.toContain('card')
      // The held capture did not change (REQ-009 AC7).
      const heldAgain = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
      expect(heldAgain.capture).toEqual(captured.envelope)
    })
  })

  test('T-E-001 the same card captured on a canvas, docked, in a split and in a dock window gives four deep-equal paths', async () => {
    const created = await f.create('Plan')
    const card = await f.add(created.id, 'Same card everywhere', ['--description', 'Stable description'])
    const { panelId } = await f.showPanel()

    const onCanvas = await test.step('capture the card on a canvas', async () => {
      await focusPanel(f.page, panelId)
      await selectCardForCapture(face('Same card everywhere'))
      const record = await pressAndCapture(f.page)
      expect(leaf(record)).toMatchObject({ kind: 'card', id: card.id, detail: { description: 'Stable description' } })
      expect(record.envelope.rendering.location).toMatchObject({ type: 'canvas', canvasLabel: expect.any(String) })
      await dismissReadout(f.page)
      return record
    })

    const docked = await test.step('dock the board in the right zone and capture the card again', async () => {
      // The panel remounts, so re-select the card.
      expect(await f.page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'right'), panelId)).toBe(true)
      await expect(board()).toBeVisible()
      await focusPanel(f.page, panelId)
      await selectCardForCapture(face('Same card everywhere'))
      const record = await pressAndCapture(f.page)
      expect(record.envelope.rendering.location).toMatchObject({ type: 'dock', zone: 'right' })
      expect(record.envelope.path).toEqual(onCanvas.envelope.path)
      await dismissReadout(f.page)
      return record
    })

    await test.step('share a split with an editor and capture the card again', async () => {
      const filePath = f.file('beside.md', '# Beside\n\ntext\n')
      const editor = await openFile(f.page, filePath, { x: 300, y: 500 })
      expect(await f.page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'right'), editor.panelId)).toBe(true)
      expect(await f.page.evaluate(({ id, beside }) => window.__cateE2E!.movePanelToZone(id, 'right', beside), { id: panelId, beside: editor.panelId })).toBe(true)
      await expect(board()).toBeVisible()
      await focusPanel(f.page, panelId)
      await selectCardForCapture(face('Same card everywhere'))
      const split = await pressAndCapture(f.page)
      expect(split.envelope.rendering.location).toMatchObject({ type: 'dock', zone: 'right' })
      expect((split.envelope.rendering.location as { stackId: string }).stackId).not.toBe((docked.envelope.rendering.location as { stackId: string }).stackId)
      expect(split.envelope.path).toEqual(onCanvas.envelope.path)
      await dismissReadout(f.page)
    })

    await test.step('move the board to a dock window and capture the card there', async () => {
      const dockPage = await detachToWindow(f.app, f.page, panelId)
      const dockBoard = dockPage.getByRole('region', { name: 'Board', exact: true })
      await expect(dockBoard).toBeVisible({ timeout: 15_000 })
      await dockPage.evaluate((id) => window.__cateE2E!.focusPanel(id), panelId)
      await selectCardForCapture(dockBoard.getByRole('button', { name: 'Same card everywhere', exact: true }))
      const detached = await pressAndCapture(dockPage)
      expect(detached.envelope.rendering.location).toEqual({ type: 'detached', windowId: detached.envelope.rendering.windowId })
      expect(detached.envelope.rendering.windowId).not.toBe(onCanvas.envelope.rendering.windowId)
      expect(detached.envelope.path).toEqual(onCanvas.envelope.path)
    })
  })

  test('T-E-009 map depths: nothing selected, then an L3 node → map › node › node › node', async () => {
    const map = await f.showMap([
      { id: 'nod_000001', title: 'Alpha' },
      { id: 'nod_000002', title: 'Beta', parent: 'nod_000001' },
      { id: 'nod_000003', title: 'Gamma', parent: 'nod_000002', body: 'Gamma body' },
    ], 'Roadmap')
    const none = await pressAndCapture(f.page)
    expect(kinds(none)).toEqual(['workspace', 'map'])
    expect(leaf(none)).toMatchObject({ kind: 'map', id: 'map_123abc', label: 'Roadmap', detail: { truncated: false } })
    expect(none.envelope.rendering.panel).toEqual({ id: map.panelId, type: 'map' })
    await dismissReadout(f.page)

    // The map opens two levels deep; expand Beta so the L3 node is on screen.
    await f.mapPanel().getByRole('button', { name: 'Expand Beta', exact: true }).click()
    await selectMapNodeForCapture(f.mapPanel(), 'nod_000003')
    const selected = await pressAndCapture(f.page)
    expect(selected.envelope.path).toEqual([
      expect.objectContaining({ kind: 'workspace' }),
      { kind: 'map', id: 'map_123abc', label: 'Roadmap' },
      { kind: 'node', id: 'nod_000001', label: 'Alpha' },
      { kind: 'node', id: 'nod_000002', label: 'Beta' },
      { kind: 'node', id: 'nod_000003', label: 'Gamma', detail: { truncated: false, body: 'Gamma body' }, relations: { related: [] } },
    ])
  })

  test('T-E-041 clearing a map selection returns the capture to the map level (REQ-011, Map Panel REQ-058)', async () => {
    const map = await f.showMap([
      { id: 'nod_000001', title: 'Alpha' },
      { id: 'nod_000002', title: 'Beta', parent: 'nod_000001' },
    ], 'Roadmap')
    const beta = f.mapPanel().locator('[data-node-face]').filter({ has: f.page.locator('[data-node-title]', { hasText: /^Beta$/ }) })

    // A press on the empty map background clears the selection, and the next
    // capture says so — the readout must never name a node nothing points at.
    await beta.click()
    await expect(beta).toHaveAttribute('aria-selected', 'true')
    expect(kinds(await pressAndCapture(f.page))).toEqual(['workspace', 'map', 'node', 'node'])
    await dismissReadout(f.page)
    const box = (await f.mapPanel().locator('[data-map-scroll]').boundingBox())!
    await f.page.mouse.click(box.x + box.width - 12, box.y + box.height - 12)
    await expect(beta).toHaveAttribute('aria-selected', 'false')
    const cleared = await pressAndCapture(f.page)
    expect(kinds(cleared)).toEqual(['workspace', 'map'])
    expect(leaf(cleared)).toMatchObject({ kind: 'map', id: 'map_123abc', label: 'Roadmap' })
    expect(cleared.envelope.rendering.panel).toEqual({ id: map.panelId, type: 'map' })
    await dismissReadout(f.page)

    // The Esc ladder's rung 4 leaves the same state behind (Map Panel §Esc
    // ladder: the first Escape closes the detail pane the click opened, rung 3;
    // the second clears the selection, rung 4).
    await beta.click()
    await expect(beta).toHaveAttribute('aria-selected', 'true')
    await f.page.keyboard.press('Escape')
    await f.page.keyboard.press('Escape')
    await expect(beta).toHaveAttribute('aria-selected', 'false')
    expect(kinds(await pressAndCapture(f.page))).toEqual(['workspace', 'map'])
  })

  test('T-E-010 editor source mode: heading chain, a selection, symbol levels in TypeScript, JSON, CSS and HTML, a .conf file', async () => {
    const md = f.file('notes.md', ['# Title', 'intro', '## A', 'under a', '### B', 'under b line', 'more', '## C', 'under c'].join('\n') + '\n')
    const editor = await openFile(f.page, md, { x: 700, y: 120 })
    await focusPanel(f.page, editor.panelId)

    await test.step('a markdown cursor reports its heading chain', async () => {
      await editorSelect(f.page, editor.panelId, { line: 6, column: 3 })
      const cursor = await pressAndCapture(f.page)
      expect(cursor.envelope.path.slice(1)).toEqual([
        { kind: 'file', id: md, label: 'notes.md' },
        { kind: 'heading', id: null, label: 'Title', level: 1 },
        { kind: 'heading', id: null, label: 'A', level: 2 },
        { kind: 'heading', id: null, label: 'B', level: 3 },
        { kind: 'cursor', id: null, label: 'L6:C3', position: { line: 6, column: 3 }, detail: { truncated: false } },
      ])
      expect(cursor.envelope.rendering.panel).toEqual({ id: editor.panelId, type: 'editor', mode: 'source' })
    })

    await test.step('a markdown selection reports its range and text under the heading chain', async () => {
      await editorSelect(f.page, editor.panelId, { startLine: 6, startColumn: 1, endLine: 7, endColumn: 5 })
      const selection = await pressAndCapture(f.page)
      expect(leaf(selection)).toEqual({
        kind: 'selection', id: null, label: 'L6:C1–L7:C5',
        range: { startLine: 6, startColumn: 1, endLine: 7, endColumn: 5 },
        detail: { truncated: false, text: 'under b line\nmore' },
      })
      expect(kinds(selection)).toEqual(['workspace', 'file', 'heading', 'heading', 'heading', 'selection'])
    })

    await test.step('a TypeScript cursor reports its enclosing symbols', async () => {
      const ts = f.file('sample.ts', ['export function outer() {', '  const inner = () => {', '    return 1', '  }', '  return inner()', '}', ''].join('\n'))
      const tsEditor = await openFile(f.page, ts, { x: 700, y: 620 })
      await focusPanel(f.page, tsEditor.panelId)
      await editorSelect(f.page, tsEditor.panelId, { line: 3, column: 5 })
      const symbols = await captureWithSymbols(f.page, 'TypeScript')
      expect(kinds(symbols)).toEqual(['workspace', 'file', 'symbol', 'symbol', 'cursor'])
      expect(symbols.envelope.path[2]).toEqual({ kind: 'symbol', id: null, label: 'outer' })
      expect(symbols.envelope.path[3]).toEqual({ kind: 'symbol', id: null, label: 'inner' })
    })

    // [ASSUMPTION-04] for the other three languages REQ-012 AC6 names, through
    // their real Monaco workers: JSON, CSS and HTML each yield the
    // enclosing symbol chain from their own language service.
    await test.step('a JSON cursor reports its enclosing symbols', async () => {
      await dismissReadout(f.page)
      const json = f.file('data.json', ['{', '  "outer": {', '    "inner": 1', '  }', '}', ''].join('\n'))
      const jsonEditor = await openFile(f.page, json, { x: 1200, y: 620 })
      await focusPanel(f.page, jsonEditor.panelId)
      await editorSelect(f.page, jsonEditor.panelId, { line: 3, column: 8 })
      const jsonSymbols = await captureWithSymbols(f.page, 'JSON')
      expect(jsonSymbols.envelope.path.filter((level) => level.kind === 'symbol').map((level) => level.label)).toEqual(['outer', 'inner'])
      expect(leaf(jsonSymbols)).toMatchObject({ kind: 'cursor', position: { line: 3, column: 8 } })
    })

    await test.step('a CSS cursor reports its enclosing rule', async () => {
      await dismissReadout(f.page)
      const css = f.file('style.css', ['.outer {', '  color: red;', '}', ''].join('\n'))
      const cssEditor = await openFile(f.page, css, { x: 1700, y: 120 })
      await focusPanel(f.page, cssEditor.panelId)
      await editorSelect(f.page, cssEditor.panelId, { line: 2, column: 3 })
      const cssSymbols = await captureWithSymbols(f.page, 'CSS')
      expect(cssSymbols.envelope.path.filter((level) => level.kind === 'symbol').map((level) => level.label)).toEqual(['.outer'])
    })

    await test.step('an HTML cursor reports its enclosing elements', async () => {
      await dismissReadout(f.page)
      const html = f.file('page.html', ['<html>', '<body>', '<div id="hero">text</div>', '</body>', '</html>', ''].join('\n'))
      const htmlEditor = await openFile(f.page, html, { x: 1700, y: 620 })
      await focusPanel(f.page, htmlEditor.panelId)
      await editorSelect(f.page, htmlEditor.panelId, { line: 3, column: 17 })
      const htmlSymbols = await captureWithSymbols(f.page, 'HTML')
      const htmlChain = htmlSymbols.envelope.path.filter((level) => level.kind === 'symbol').map((level) => level.label)
      expect(htmlChain).toHaveLength(3)
      expect(htmlChain[0]).toBe('html')
      expect(htmlChain[1]).toBe('body')
      expect(htmlChain[2]).toMatch(/^div#hero/)
    })

    await test.step('a .conf cursor reports the file and cursor alone', async () => {
      await dismissReadout(f.page)
      const conf = f.file('app.conf', 'key = value\nother = thing\n')
      const confEditor = await openFile(f.page, conf, { x: 1200, y: 120 })
      await focusPanel(f.page, confEditor.panelId)
      await editorSelect(f.page, confEditor.panelId, { line: 2, column: 1 })
      const plain = await pressAndCapture(f.page)
      expect(kinds(plain)).toEqual(['workspace', 'file', 'cursor'])
      expect(plain.envelope.rendering.panel).toEqual({ id: confEditor.panelId, type: 'editor', mode: 'source' })
    })
  })

  test('T-E-011 editor preview mode: rendered selection has no range but the same heading chain; no selection → file; outside selection ignored', async () => {
    const md = f.file('preview.md', ['# Title', 'intro', '## A', 'under a', '### B', 'under b paragraph', '## C', 'under c'].join('\n') + '\n')
    const editor = await openFile(f.page, md, { x: 700, y: 120 })
    await focusPanel(f.page, editor.panelId)

    const sourceHeadings = await test.step('in source mode, record the heading chain of the paragraph', async () => {
      await editorSelect(f.page, editor.panelId, { line: 6, column: 1 })
      const source = await pressAndCapture(f.page)
      return source.envelope.path.filter((level) => level.kind === 'heading')
    })

    await test.step('in preview mode with no selection the capture is the file', async () => {
      await f.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, true), editor.panelId)
      await expect(f.page.locator(`[data-panel-host="${editor.panelId}"] [data-markdown-preview]`)).toBeVisible()
      await focusPanel(f.page, editor.panelId)
      const none = await pressAndCapture(f.page)
      expect(kinds(none)).toEqual(['workspace', 'file'])
      expect(leaf(none).detail).toEqual({ truncated: false })
      expect(none.envelope.rendering.panel).toEqual({ id: editor.panelId, type: 'editor', mode: 'preview' })
    })

    await test.step('a rendered selection has no range but the same heading chain', async () => {
      expect(await f.page.evaluate((id) => {
        const paragraphs = [...document.querySelectorAll(`[data-panel-host="${id}"] [data-markdown-preview] p`)]
        const target = paragraphs.find((p) => p.textContent?.includes('under b paragraph'))
        if (!target) return false
        const range = document.createRange(); range.selectNodeContents(target)
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
        return true
      }, editor.panelId)).toBe(true)
      const rendered = await pressAndCapture(f.page)
      expect(leaf(rendered)).toEqual({
        kind: 'selection', id: null, label: '(rendered selection)', range: null,
        rangeUnavailable: 'preview-mode: sourcePos not enabled', detail: { truncated: false, text: 'under b paragraph' },
      })
      expect(rendered.envelope.path.filter((level) => level.kind === 'heading')).toEqual(sourceHeadings)
      expect(rendered.envelope.rendering.panel?.mode).toBe('preview')
    })

    await test.step('a selection that ends outside the preview is ignored', async () => {
      // A selection that starts in the preview and ends outside it is not this
      // panel's (REQ-013 AC4, GAP-017). The outside end is another file's preview
      // (a Monaco line can't be selected, so it would add no text). A click and
      // the panel focus move focus off every editor's hidden text box: while one
      // holds it, the selection's text reads as '' and the check would pass
      // whatever the panel did with it.
      const other = f.file('other.md', 'elsewhere text\n')
      const otherEditor = await openFile(f.page, other, { x: 1200, y: 120 })
      await f.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, true), otherEditor.panelId)
      await expect(f.page.locator(`[data-panel-host="${otherEditor.panelId}"] [data-markdown-preview] p`)).toHaveText('elsewhere text')
      // The panel's left edge may sit under the sidebar: press its preview at a point clear of it.
      const preview = (await f.page.locator(`[data-panel-host="${editor.panelId}"] [data-markdown-preview]`).boundingBox())!
      const sidebar = await f.page.locator('[data-nav-sidebar]').boundingBox()
      await f.page.mouse.click(Math.max(preview.x, sidebar ? sidebar.x + sidebar.width : 0) + 20, preview.y + preview.height - 20)
      await focusPanel(f.page, editor.panelId)
      await expect.poll(() => f.page.evaluate(() => document.activeElement?.tagName ?? '')).not.toBe('TEXTAREA')
      expect(await f.page.evaluate(({ id, otherId }) => {
        const start = [...document.querySelectorAll(`[data-panel-host="${id}"] [data-markdown-preview] p`)].find((p) => p.textContent?.includes('under b paragraph'))
        const end = document.querySelector(`[data-panel-host="${otherId}"] [data-markdown-preview] p`)
        if (!start || !end) return false
        const range = document.createRange(); range.setStart(start, 0); range.setEnd(end, end.childNodes.length)
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
        return true
      }, { id: editor.panelId, otherId: otherEditor.panelId })).toBe(true)
      // The text the panel would read reaches into the other editor.
      expect(await f.page.evaluate(() => window.getSelection()?.toString())).toContain('elsewhere')
      const outside = await pressAndCapture(f.page)
      expect(kinds(outside)).toEqual(['workspace', 'file'])
      expect(outside.envelope.rendering.panel).toEqual({ id: editor.panelId, type: 'editor', mode: 'preview' })
    })
  })

  test('T-E-012 terminal: identity when focused, then the buffer selection', async () => {
    const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
    await focusPanel(f.page, terminalPanelId)
    const identity = await pressAndCapture(f.page)
    expect(kinds(identity)).toEqual(['workspace', 'terminal'])
    expect(leaf(identity)).toMatchObject({ kind: 'terminal', id: terminalPanelId, detail: { truncated: false } })
    expect(leaf(identity).label.length).toBeGreaterThan(0)

    expect(await f.page.evaluate((id) => window.__cateE2E!.terminalSelectAll(id), terminalPanelId)).toBe(true)
    const selected = await pressAndCapture(f.page)
    expect(kinds(selected)).toEqual(['workspace', 'terminal', 'selection'])
    expect(leaf(selected)).toMatchObject({ kind: 'selection', id: null, label: '(buffer selection)' })
    expect(String(leaf(selected).detail?.text)).toContain('CATE')
  })

  test('T-E-013 browser: a click into the page makes it active and the capture carries its URL; a start page reports url null; an unfocused browser leaks nothing', async () => {
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(guestPageHtml(false, 'Example Domain')) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    try {
      const url = `${origin}/page`

      const terminalPanelId = await test.step('a click into a loaded page makes it active, and the capture carries its URL', async () => {
        const browserPanelId = await f.page.evaluate(({ point, target }) => window.__cateE2E!.createBrowser(point, target), { point: { x: 700, y: 120 }, target: url })
        await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.browserReady(id), browserPanelId), { timeout: 30_000 }).toBe(true)
        // Focus something else, then click INTO the page ([ASSUMPTION-01]).
        const terminalId = await panelIdOfNode(f.page, f.terminal)
        await focusPanel(f.page, terminalId)
        expect(await activePanelId(f.page)).toBe(terminalId)
        expect(await clickIntoGuest(f.app, url)).toBe(true)
        // [ASSUMPTION-01] (REQ-015 AC4): the click into the page made it the active panel.
        await expect.poll(() => activePanelId(f.page), { timeout: 5_000 }).toBe(browserPanelId)
        const before = (await lastCapture(f.page))?.seq ?? 0
        expect(await pressInGuest(f.app, url, readoutChord())).toBe(true)
        const page = await waitForCaptureAfter(f.page, before)
        expect(kinds(page)).toEqual(['workspace', 'page'])
        // REQ-015 AC1 (amended by REQ-039): the URL is the level's id and in detail.url.
        expect(leaf(page)).toEqual({ kind: 'page', id: url, label: 'Example Domain', detail: { truncated: false, url } })
        expect(page.envelope.rendering.panel).toEqual({ id: browserPanelId, type: 'browser' })
        return terminalId
      })

      await test.step('a start page reports url null', async () => {
        const startPanelId = await f.page.evaluate((point) => window.__cateE2E!.createBrowser(point), { x: 700, y: 620 })
        await expect(f.page.locator(`[data-panel-host="${startPanelId}"]`)).toBeVisible()
        await focusPanel(f.page, startPanelId)
        const start = await pressAndCapture(f.page)
        expect(leaf(start)).toEqual({ kind: 'page', id: null, label: 'New Tab', detail: { truncated: false, url: null } })
        expect('url' in (leaf(start).detail ?? {})).toBe(true)
      })

      await test.step('with the terminal focused, the unfocused browser leaks nothing', async () => {
        await focusPanel(f.page, terminalPanelId)
        const unfocused = await pressAndCapture(f.page)
        expect(kinds(unfocused)).not.toContain('page')
        const json = JSON.stringify(unfocused.envelope)
        expect(json).not.toContain(origin)
        expect(json).not.toContain('Example Domain')
        expect(json).not.toContain('browser')
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  // ---------------------------------------------------------------------------
  // Phase 7.3 — browser page selection (REQ-039)
  // ---------------------------------------------------------------------------

  test('T-E-042 browser: select a paragraph through real guest input and capture → page › (page selection) with the text; clear it → page alone, same URL', async () => {
    const server = await serveSelectionFixture()
    try {
      const url = `${server.origin}/page`
      const browserPanelId = await openSelectionPage(url)
      expect(await tripleClickInGuest(f.app, url, 40, 120)).toBe(true)
      await expect.poll(() => activePanelId(f.page), { timeout: 5_000 }).toBe(browserPanelId)

      const selected = await captureFromGuest(url)
      expect(kinds(selected)).toEqual(['workspace', 'page', 'selection'])
      expect(selected.envelope.path[1]).toEqual({ kind: 'page', id: url, label: 'Selection Fixture' })
      expect(leaf(selected)).toMatchObject({ kind: 'selection', id: null, label: '(page selection)', range: null, rangeUnavailable: 'browser page: no source range' })
      expect(leaf(selected).detail).toEqual({ truncated: false, text: SELECTION_PAGE_TEXT })
      expect(selected.envelope.rendering.panel).toEqual({ id: browserPanelId, type: 'browser' })
      // The readout shows the new leaf through its existing renderings.
      await expect(f.page.getByTestId('context-readout')).toContainText('(page selection)')
      expect(JSON.stringify(await readoutJson(f.page))).toContain(SELECTION_PAGE_TEXT)
      await dismissReadout(f.page)

      expect(await clickBlankInGuest(f.app, url)).toBe(true)
      const cleared = await captureFromGuest(url)
      expect(kinds(cleared)).toEqual(['workspace', 'page'])
      expect(leaf(cleared)).toEqual({ kind: 'page', id: url, label: 'Selection Fixture', detail: { truncated: false, url } })
      expect(JSON.stringify(cleared.envelope)).not.toContain('"text"')
      expect(JSON.stringify(cleared.envelope)).not.toContain(SELECTION_PAGE_TEXT)
    } finally {
      await server.close()
    }
  })

  test('T-E-043 browser: a selection left in an unfocused browser panel contributes nothing — no selection, URL or browser level anywhere', async () => {
    const server = await serveSelectionFixture()
    try {
      const url = `${server.origin}/page`
      const browserPanelId = await openSelectionPage(url)
      expect(await tripleClickInGuest(f.app, url, 40, 120)).toBe(true)
      await expect.poll(() => activePanelId(f.page), { timeout: 5_000 }).toBe(browserPanelId)
      // Prove the selection is there, then move focus to the terminal and leave it.
      const selected = await captureFromGuest(url)
      expect(leaf(selected).detail?.text).toBe(SELECTION_PAGE_TEXT)
      await dismissReadout(f.page)

      const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
      await focusPanel(f.page, terminalPanelId)
      expect(await activePanelId(f.page)).toBe(terminalPanelId)
      const unfocused = await pressAndCapture(f.page)
      expect(kinds(unfocused)).toEqual(['workspace', 'terminal'])
      const json = JSON.stringify(unfocused.envelope)
      expect(json).not.toContain(SELECTION_PAGE_TEXT)
      expect(json).not.toContain('(page selection)')
      expect(json).not.toContain(server.origin)
      expect(json).not.toContain('Selection Fixture')
      expect(json).not.toContain('browser')
    } finally {
      await server.close()
    }
  })

  test('T-E-044 browser: a selection inside a same-origin iframe is reported, and when both documents hold one the main document wins', async () => {
    const server = await serveSelectionFixture()
    try {
      const url = `${server.origin}/page`
      const browserPanelId = await openSelectionPage(url)
      await expect.poll(async () => {
        await tripleClickInGuest(f.app, url, 40, 340)
        return (await guestSelectionTexts(url))[1]
      }).toBe(SELECTION_FRAME_TEXT)
      await expect.poll(() => activePanelId(f.page), { timeout: 5_000 }).toBe(browserPanelId)
      const selected = await captureFromGuest(url)
      expect(kinds(selected)).toEqual(['workspace', 'page', 'selection'])
      expect(selected.envelope.path[1]).toEqual({ kind: 'page', id: url, label: 'Selection Fixture' })
      expect(leaf(selected).detail).toEqual({ truncated: false, text: SELECTION_FRAME_TEXT })

      // AC5's tiebreak: with the iframe's selection still in place,
      // select in the main document too. Each document owns its own Selection,
      // so both frames now carry text, and the main frame — first in
      // framesInSubtree's pre-order walk — must win.
      await dismissReadout(f.page)
      expect(await tripleClickInGuest(f.app, url, 40, 120)).toBe(true)
      expect(await guestSelectionTexts(url)).toEqual([SELECTION_PAGE_TEXT, SELECTION_FRAME_TEXT])
      const tiebreak = await captureFromGuest(url)
      expect(kinds(tiebreak)).toEqual(['workspace', 'page', 'selection'])
      expect(leaf(tiebreak).detail).toEqual({ truncated: false, text: SELECTION_PAGE_TEXT })
      expect(JSON.stringify(tiebreak.envelope)).not.toContain(SELECTION_FRAME_TEXT)
    } finally {
      await server.close()
    }
  })

  test('T-E-014 a two-page PDF on page 2 reports file › page "p. 2"', async () => {
    // At x 700 the PDF's page controls sit under the readout unless the canvas is full width.
    await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', true))
    const pdf = path.join(f.workspace, 'report.pdf')
    copyFileSync(path.resolve(__dirname, '../src/runtime/extract/fixtures/workspace-two-pages.pdf'), pdf)
    const doc = await openFile(f.page, pdf, { x: 700, y: 120 })
    const node = f.page.locator(`[data-node-id="${doc.nodeId}"]`)
    await expect(node.getByText('1 / 2', { exact: true })).toBeVisible({ timeout: 20_000 })
    await focusPanel(f.page, doc.panelId)
    const first = await pressAndCapture(f.page)
    expect(first.envelope.path.slice(1)).toEqual([
      { kind: 'file', id: pdf, label: 'report.pdf' },
      { kind: 'page', id: null, label: 'p. 1', detail: { truncated: false, page: 1 } },
    ])
    await node.locator('[data-pdf-controls-trigger]').hover()
    await node.getByRole('button', { name: 'Next page', exact: true }).click()
    await expect(node.getByText('2 / 2', { exact: true })).toBeVisible()
    await focusPanel(f.page, doc.panelId)
    const second = await pressAndCapture(f.page)
    expect(leaf(second)).toEqual({ kind: 'page', id: null, label: 'p. 2', detail: { truncated: false, page: 2 } })
    expect(second.envelope.rendering.panel).toEqual({ id: doc.panelId, type: 'document' })
    expect(JSON.stringify(second.envelope)).not.toContain('first page')
  })

  test('T-E-015 a real click on empty canvas is the focus; a panel on it has no canvas level; two canvases carry their own ids and labels', async () => {
    const canvasId = (await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()))!
    await f.page.evaluate(({ id, title }) => window.__cateE2E!.renamePanel(id, title), { id: canvasId, title: 'First canvas' })
    const terminalPanelId = await panelIdOfNode(f.page, f.terminal)

    await test.step('a real click on empty canvas makes the canvas the focus', async () => {
      // The bottom-left corner of the canvas element, away from the seeded terminal.
      await focusPanel(f.page, terminalPanelId)
      const canvasElement = f.page.locator(`[data-canvas-panel-id="${canvasId}"]`)
      const box = (await canvasElement.boundingBox())!
      await canvasElement.click({ position: { x: 24, y: box.height - 24 } })
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(canvasId)
      const canvas = await pressAndCapture(f.page)
      expect(canvas.envelope.path.slice(1)).toEqual([{ kind: 'canvas', id: canvasId, label: 'First canvas', detail: { truncated: false } }])
      expect(canvas.envelope.rendering.panel).toEqual({ id: canvasId, type: 'canvas' })
    })

    await test.step('a panel on the canvas has no canvas level; its location names the canvas', async () => {
      await dismissReadout(f.page)
      await focusPanel(f.page, terminalPanelId)
      const onCanvas = await pressAndCapture(f.page)
      expect(kinds(onCanvas)).toEqual(['workspace', 'terminal'])
      expect(onCanvas.envelope.rendering.location).toEqual({ type: 'canvas', canvasId, canvasLabel: 'First canvas', canvasNodeId: f.terminal })
    })

    await test.step('the canvas active with a focused node describes the node\'s panel', async () => {
      // REQ-017 AC2.
      await f.page.evaluate((id) => window.__cateE2E!.focusPanel(id!), canvasId)
      const viaCanvas = await pressAndCapture(f.page)
      expect(kinds(viaCanvas)).toEqual(['workspace', 'terminal'])
      expect(viaCanvas.envelope.rendering.panel).toEqual({ id: terminalPanelId, type: 'terminal' })
    })

    await test.step('a second canvas carries its own id and label', async () => {
      await f.page.evaluate(() => void window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).not.toBe(canvasId)
      const secondCanvasId = (await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()))!
      await f.page.evaluate(({ id, title }) => window.__cateE2E!.renamePanel(id, title), { id: secondCanvasId, title: 'Second canvas' })
      await f.page.evaluate((id) => window.__cateE2E!.focusPanel(id), secondCanvasId)
      const emptySecond = await pressAndCapture(f.page)
      expect(emptySecond.envelope.path.slice(1)).toEqual([{ kind: 'canvas', id: secondCanvasId, label: 'Second canvas', detail: { truncated: false } }])
      const second = await seedTerminalPanel(f.page, { x: 200, y: 200 })
      await focusPanel(f.page, second.panelId)
      const onSecond = await pressAndCapture(f.page)
      expect(onSecond.envelope.rendering.location).toEqual({ type: 'canvas', canvasId: secondCanvasId, canvasLabel: 'Second canvas', canvasNodeId: second.nodeId })
      expect(kinds(onSecond)).not.toContain('canvas')
    })
  })

  test('T-E-016 Pi thread: the session when focused; session › message with only the selected text', async () => {
    await openPiGate(f.app)
    const messages = [
      { type: 'user', id: 'm-1', text: 'hello there', createdAt: Date.now() - 60_000 },
      { type: 'assistant', id: 'm-2', text: 'A reply worth quoting later.', streaming: false, createdAt: Date.now() - 30_000 },
      { type: 'user', id: 'm-3', text: 'thanks', createdAt: Date.now() },
    ]
    const seeded = await f.page.evaluate((content) => window.__cateE2E!.seedCateAgentChat({ x: 700, y: 120 }, content as never), messages)
    await expect(f.page.locator(`[data-node-id="${seeded.nodeId}"] [data-message-id="m-2"]`)).toBeVisible({ timeout: 15_000 })
    await focusPanel(f.page, seeded.panelId)
    const session = await pressAndCapture(f.page)
    expect(kinds(session)).toEqual(['workspace', 'session'])
    expect(leaf(session)).toMatchObject({ kind: 'session', id: seeded.chatId, label: 'Scroll fixture', detail: { truncated: false } })

    // Select two words of m-2, not the whole message: REQ-018 AC4 keeps the rest
    // of the selected message out of the capture too.
    expect(await f.page.evaluate((id) => {
      const row = document.querySelector(`[data-panel-host="${id}"] [data-message-id="m-2"]`)
      const walker = row ? document.createTreeWalker(row, NodeFilter.SHOW_TEXT) : null
      let node = walker?.nextNode() ?? null
      while (node && !node.textContent?.includes('worth quoting')) node = walker!.nextNode()
      if (!node) return ''
      const start = node.textContent!.indexOf('worth quoting')
      const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 'worth quoting'.length)
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
      return selection.toString()
    }, seeded.panelId)).toBe('worth quoting')
    const message = await pressAndCapture(f.page)
    expect(kinds(message)).toEqual(['workspace', 'session', 'message'])
    expect(leaf(message)).toMatchObject({ kind: 'message', id: 'm-2', detail: { truncated: false } })
    expect(leaf(message).label).toMatch(/^assistant, \d{2}:\d{2}$/)
    expect(leaf(message).detail?.text).toBe('worth quoting')
    expect(JSON.stringify(message.envelope)).not.toContain('A reply')
    expect(JSON.stringify(message.envelope)).not.toContain('hello there')
    expect(JSON.stringify(message.envelope)).not.toContain('thanks')
  })

  // ---------------------------------------------------------------------------
  // Pinned search (REQ-020): ranked (T-E-018), text mode pinned from the overlay
  // (T-E-045), text mode pinned from a dock window (T-E-046).
  // ---------------------------------------------------------------------------

  test('T-E-018 a pinned ranked search with no results or untouched results reports the search alone (the default highlight ignored); a clicked result reports its file', async () => {
    seedSearchFiles()
    const panel = f.page.getByTestId('search-panel')

    const searchPanelId = await test.step('a pinned search with no results reports the search alone', async () => {
      await f.page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('absenttoken'))
      const overlay = f.page.getByRole('dialog', { name: 'Workspace search' })
      await overlay.getByRole('textbox', { name: 'Search query' }).press('Enter')
      await expect(overlay.locator('.ws-state-headline').filter({ hasText: 'No matches for' })).toBeVisible({ timeout: 30_000 })
      await overlay.getByRole('button', { name: 'Pin to canvas' }).click()
      await expect(panel).toBeVisible()
      const searchNode = f.page.locator('[data-node-id]').filter({ has: panel })
      const panelId = await panelIdOfNode(f.page, (await searchNode.getAttribute('data-node-id'))!)
      await focusPanel(f.page, panelId)
      const empty = await pressAndCapture(f.page)
      expect(kinds(empty)).toEqual(['workspace', 'search'])
      expect(leaf(empty)).toMatchObject({ kind: 'search', id: panelId, label: 'absenttoken', detail: { truncated: false, resultCount: 0, filters: {} } })
      return panelId
    })

    await test.step('results showing but untouched report the search alone, ignoring the default highlight', async () => {
      await dismissReadout(f.page)
      const panelQuery = panel.getByRole('textbox', { name: 'Search query' })
      await panelQuery.click()
      await panelQuery.fill('exactneedle')
      await panelQuery.press('Enter')
      await expect(panel.getByText('notes.txt', { exact: true })).toBeVisible({ timeout: 30_000 })
      await focusPanel(f.page, searchPanelId)
      const untouched = await pressAndCapture(f.page)
      expect(kinds(untouched)).toEqual(['workspace', 'search'])
      expect(leaf(untouched)).toMatchObject({ kind: 'search', label: 'exactneedle', detail: { resultCount: 1 } })
      expect(JSON.stringify(untouched.envelope)).not.toContain('"hits"')
    })

    await test.step('a clicked result reports its file under the search', async () => {
      await dismissReadout(f.page)
      await panel.getByText('notes.txt', { exact: true }).click()
      await focusPanel(f.page, searchPanelId)
      const chosen = await pressAndCapture(f.page)
      expect(kinds(chosen)).toEqual(['workspace', 'search', 'file'])
      expect(chosen.envelope.path[1]).toEqual({ kind: 'search', id: searchPanelId, label: 'exactneedle' })
      expect(leaf(chosen)).toMatchObject({ kind: 'file', id: path.join(f.workspace, 'notes.txt'), label: 'notes.txt', detail: { truncated: false } })
      expect(leaf(chosen).position).toBeUndefined()
    })
  })

  test('T-E-045 a text-mode search pinned from the overlay reports text mode; a clicked line carries its line, column and matched text, and clicking into the query box keeps the choice', async () => {
    seedSearchFiles()
    const { textPanel, textPanelId } = await pinTextModeSearch()

    await test.step('the pinned panel reports the text mode it renders', async () => {
      await focusPanel(f.page, textPanelId)
      const textUntouched = await pressAndCapture(f.page)
      expect(kinds(textUntouched)).toEqual(['workspace', 'search'])
      expect(leaf(textUntouched)).toMatchObject({ kind: 'search', id: textPanelId, label: 'exactneedle', detail: { mode: 'text', resultCount: 1, filters: {} } })
    })

    await test.step('a clicked line reports its file with the line, 1-based column and matched line', async () => {
      await dismissReadout(f.page)
      await textPanel.getByTestId('search-line').click()
      await focusPanel(f.page, textPanelId)
      const line = await pressAndCapture(f.page)
      expect(kinds(line)).toEqual(['workspace', 'search', 'file'])
      expect(leaf(line)).toMatchObject({
        kind: 'file', id: path.join(f.workspace, 'notes.txt'), label: 'notes.txt',
        position: { line: 1, column: 13 }, detail: { truncated: false, text: 'negotiation exactneedle' },
      })
    })

    await test.step('clicking into the query box without a new search keeps the choice', async () => {
      await dismissReadout(f.page)
      await textPanel.getByRole('textbox', { name: 'Search query' }).click()
      await focusPanel(f.page, textPanelId)
      const kept = await pressAndCapture(f.page)
      expect(kinds(kept)).toEqual(['workspace', 'search', 'file'])
      expect(leaf(kept)).toMatchObject({ kind: 'file', position: { line: 1, column: 13 }, detail: { text: 'negotiation exactneedle' } })
      expect(JSON.stringify(kept.envelope)).not.toContain('"hits"')
    })
  })

  test('T-E-046 a text-mode search pinned from a dock window lands in the main window as a text-mode panel and is captured in text mode', async () => {
    seedSearchFiles()
    const overlay = f.page.getByRole('dialog', { name: 'Workspace search' })

    // Arrange: a dock window to search from — pin a text-mode search in the
    // main window and move it out. The pin from the dock is forwarded through
    // main, which must carry the mode and filters; the main window's own
    // remembered overlay mode is put back to ranked first, so the pinned panel
    // can only be in text mode if the forward said so.
    const dockPage = await test.step('open a dock window, with the main window\'s overlay back in ranked mode', async () => {
      const { textPanelId } = await pinTextModeSearch()
      await f.page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('exactneedle'))
      await expect(overlay).toBeVisible()
      await overlay.getByRole('button', { name: 'Ranked mode' }).click()
      await overlay.getByRole('textbox', { name: 'Search query' }).press('Escape')
      await expect(overlay).toHaveCount(0)
      const page = await detachToWindow(f.app, f.page, textPanelId)
      await expect(f.page.getByTestId('search-panel')).toHaveCount(0)
      return page
    })

    const dockPinnedId = await test.step('pin a text-mode search from the dock window; it lands in the main window', async () => {
      // Like the detached ask-channel fixture, this step uses mouse clicks and
      // form submission, not keyboard gestures. Exclude incidental physical typing
      // into the foreground dock while retaining real DOM and IPC behavior.
      await dockPage.evaluate(() => {
        const blockTyping = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
        window.addEventListener('keydown', blockTyping, true)
        window.addEventListener('keypress', blockTyping, true)
      })
      await dockPage.evaluate(() => window.__cateE2E!.openWorkspaceSearch('exactneedle'))
      const dockOverlay = dockPage.getByRole('dialog', { name: 'Workspace search' })
      await expect(dockOverlay).toBeVisible()
      const dockTextMode = dockOverlay.getByRole('button', { name: 'Text mode' })
      await dockTextMode.click()
      await expect(dockTextMode).toHaveAttribute('aria-pressed', 'true')
      // Prove stray native keyboard input cannot corrupt this mouse-driven fixture.
      await dockOverlay.getByRole('textbox', { name: 'Search query' }).press('x')
      await expect(dockOverlay.getByRole('textbox', { name: 'Search query' })).toHaveValue('exactneedle')
      // Submit the real form because this dock step intentionally blocks typing.
      // Keyboard activation is covered by the search keyboard cases.
      await dockOverlay.locator('form').evaluate(form => (form as HTMLFormElement).requestSubmit())
      await expect(dockOverlay.getByTestId('search-line')).toHaveCount(1, { timeout: 30_000 })
      await dockOverlay.getByRole('button', { name: 'Pin to canvas' }).click()
      await expect(dockOverlay).toHaveCount(0)
      // The pin lands in the main window (not the dock), rendering the text tree.
      const dockPinned = f.page.getByTestId('search-panel')
      await expect(dockPinned).toBeVisible({ timeout: 10_000 })
      await expect(dockPage.getByTestId('search-panel')).toHaveCount(1)
      await expect(dockPinned.getByTestId('search-line')).toHaveCount(1)
      const dockPinnedNode = f.page.locator('[data-node-id]').filter({ has: dockPinned })
      return panelIdOfNode(f.page, (await dockPinnedNode.getAttribute('data-node-id'))!)
    })

    await test.step('the panel pinned from the dock is captured in text mode, and a clicked line carries its position', async () => {
      const dockPinned = f.page.getByTestId('search-panel')
      await focusWindowOf(f.app, f.page)
      await focusPanel(f.page, dockPinnedId)
      const dockUntouched = await pressAndCapture(f.page)
      expect(kinds(dockUntouched)).toEqual(['workspace', 'search'])
      expect(leaf(dockUntouched)).toMatchObject({ kind: 'search', id: dockPinnedId, label: 'exactneedle', detail: { mode: 'text', resultCount: 1, filters: {} } })
      await dismissReadout(f.page)
      await dockPinned.getByTestId('search-line').click()
      await focusPanel(f.page, dockPinnedId)
      const dockLine = await pressAndCapture(f.page)
      expect(kinds(dockLine)).toEqual(['workspace', 'search', 'file'])
      expect(leaf(dockLine)).toMatchObject({
        kind: 'file', id: path.join(f.workspace, 'notes.txt'), label: 'notes.txt',
        position: { line: 1, column: 13 }, detail: { truncated: false, text: 'negotiation exactneedle' },
      })
    })

    await dockPage.close()
  })
})

// -----------------------------------------------------------------------------
// T-E-017 needs a sideloaded extension: its own launch (launchExtensionFixture),
// and no board fixture.
// -----------------------------------------------------------------------------

test.describe('extension guest', () => {
  let ext: ExtensionFixture | undefined

  // Closed here, after the body, so a failure keeps its evidence (E2E-042).
  test.afterEach(async () => { await ext?.close(); ext = undefined })

  test('T-E-017 clicking into an extension panel\'s guest makes it active; the capture reports identity only', async () => {
    ext = await launchExtensionFixture()
    await ext.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    expect(await activePanelId(ext.page)).not.toBe(ext.panelId)
    expect(await clickIntoGuest(ext.app, ext.guestUrl)).toBe(true)
    // [ASSUMPTION-01] (REQ-019 AC2): the click into the guest made it the active panel.
    await expect.poll(() => activePanelId(ext!.page), { timeout: 5_000 }).toBe(ext.panelId)
    const before = (await lastCapture(ext.page))?.seq ?? 0
    expect(await pressInGuest(ext.app, ext.guestUrl, readoutChord())).toBe(true)
    const record = await waitForCaptureAfter(ext.page, before)
    expect(kinds(record)).toEqual(['workspace', 'extension'])
    expect(leaf(record)).toEqual({ kind: 'extension', id: 'e2e.probe', label: 'Probe Extension', detail: { truncated: false } })
    expect(record.envelope.rendering.panel).toEqual({ id: ext.panelId, type: 'extension' })
    expect(JSON.stringify(record.envelope)).not.toContain('Probe guest')
  })
})
