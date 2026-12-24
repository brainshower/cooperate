// Context Service e2e fixture (Test Plan §2.3): one running Cate with a
// workspace, a terminal, an actor and the real CLI (the board fixture), plus
// the seeding and capture helpers the four context specs share.
//
// Assertions are made against the payload object read through
// window.__cateE2E.lastContextCapture(), never by scraping the readout.

import { expect } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { CaptureRecord, ContextLevel } from '../../src/shared/contextCapture'
import { launchBoardFixture, type BoardFixture } from './board'
import { seedMap, type MapSeedNode } from './map'
import { runCate } from './workspace-cli-terminal'
import { bringNodeIntoView, closeApp, focusHiddenWindow, launchApp, removeTempFolders, seedTerminal, waitForFirstPaint } from './electron-app'
import { lastCapture, pressChord, readoutChord, type Chord } from './context'
import { makeTestTemp } from '../../src/test/testTempFolder'

export type ContextFixture = BoardFixture & {
  /** The Map panel region (after `showMap`). */
  mapPanel(): ReturnType<Page['getByRole']>
  /** Seed a map on disk, open it through the CLI and focus its panel. */
  showMap(nodes: MapSeedNode[], mapName?: string): Promise<{ nodeId: string; panelId: string; folder: string }>
  /** Write a file into the workspace and return its absolute path. */
  file(relative: string, content: string | Buffer): string
}

export async function launchContextFixture(options?: Parameters<typeof launchBoardFixture>[0]): Promise<ContextFixture> {
  // The board fixture sizes the window before seeding its terminal; resizing it
  // here would resize the live terminal and garble the CLI echo the fixture
  // reads. Cases that need a focused window call focusWindowOf.
  const f = await launchBoardFixture(options)
  const mapPanel = () => f.page.getByRole('region', { name: 'Map', exact: true })
  const showMap = async (nodes: MapSeedNode[], mapName = 'Knowledge') => {
    const slug = mapName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const seeded = await seedMap(f.workspace, { owner: f.actor.id, nodes, folder: slug, config: { name: mapName, slug } })
    await runCate(f.page, f.terminal, 'map', 'open', '--path', seeded.folder)
    await expect(mapPanel()).toBeVisible({ timeout: 15_000 })
    const nodeId = await mapPanel().evaluate((element) => element.closest('[data-node-id]')?.getAttribute('data-node-id'))
    expect(nodeId).toBeTruthy()
    const panelId = await f.page.evaluate((id) => window.__cateE2E!.nodes().find((node) => node.id === id)?.panelId, nodeId!)
    expect(panelId).toBeTruthy()
    await bringNodeIntoView(f.page, nodeId!, { x: 360, y: 150 })
    await focusPanel(f.page, panelId!)
    return { nodeId: nodeId!, panelId: panelId!, folder: seeded.folder }
  }
  const file = (relative: string, content: string | Buffer): string => {
    const absolute = path.join(f.workspace, relative)
    mkdirSync(path.dirname(absolute), { recursive: true })
    writeFileSync(absolute, content)
    return absolute
  }
  return Object.assign(f, { mapPanel, showMap, file })
}

/** Restart the fixture's app the way a user does: answer any quit question with
 *  Quit and require a clean exit — everything the app saves on quit is saved,
 *  where closeApp would SIGKILL a quit stalled on a question — then relaunch it
 *  on the SAME userDataDir and launch env the fixture used (board.ts: the seeded
 *  .e2e-bin on PATH, the empty zdot, and the offline/agent-shell flags; a caller
 *  that passed custom launch env must pass it again). Returns the new app and
 *  page; a restart case repoints its fixture references and closes the restarted
 *  app in afterEach (the fixture's own close() still closes only the first
 *  instance). */
export async function relaunchContextFixture(f: ContextFixture): Promise<{ app: ElectronApplication; page: Page }> {
  const child = f.app.process()
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  await f.app.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'Cate must quit cleanly').toBe(0)
  const restarted = await launchApp({
    userDataDir: f.userData,
    env: {
      PATH: `${path.join(f.workspace, '.e2e-bin')}${path.delimiter}${process.env.PATH ?? ''}`,
      ZDOTDIR: '/tmp/emptyzdot',
      CATE_E2E_AGENT_SHELL: '1',
      PI_OFFLINE: '1',
    },
  })
  return { app: restarted.electronApp, page: restarted.mainWindow }
}

// -----------------------------------------------------------------------------
// Capture helpers
// -----------------------------------------------------------------------------

/** Press a chord on the page and wait for this window's capture to advance. */
export async function pressAndCapture(page: Page, chord: Chord = readoutChord()): Promise<CaptureRecord> {
  const before = (await lastCapture(page))?.seq ?? 0
  await pressChord(page, chord)
  await expect.poll(async () => (await lastCapture(page))?.seq ?? 0, { timeout: 6_000 }).toBeGreaterThan(before)
  return (await lastCapture(page))!
}

/** Press a chord and assert exactly ONE capture happened (INV-07). */
export async function pressExactlyOnce(page: Page, chord: Chord = readoutChord()): Promise<CaptureRecord> {
  const before = (await lastCapture(page))?.seq ?? 0
  await pressChord(page, chord)
  await expect.poll(async () => (await lastCapture(page))?.seq ?? 0, { timeout: 6_000 }).toBe(before + 1)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- "exactly once": a second, late capture has no signal of its own; 400 ms is the window it would land in
  await page.waitForTimeout(400)
  expect((await lastCapture(page))?.seq).toBe(before + 1)
  await expect(page.getByTestId('context-readout')).toHaveCount(1)
  return (await lastCapture(page))!
}

/** Wait for the next capture from a source other than the page's keyboard
 *  (guest injection): the sequence number moves to exactly `before + 1`. One
 *  press makes one capture (INV-07), so a second capture fails this wait
 *  rather than being returned silently. Callers that must also prove no LATE
 *  duplicate follows hold their own window afterwards (as pressExactlyOnce does). */
export async function waitForCaptureAfter(page: Page, before: number): Promise<CaptureRecord> {
  await expect.poll(async () => (await lastCapture(page))?.seq ?? 0, { timeout: 6_000 }).toBe(before + 1)
  const record = (await lastCapture(page))!
  expect(record.seq).toBe(before + 1)
  return record
}

/** Close the floating readout (Escape) so it cannot cover a click target. */
export async function dismissReadout(page: Page): Promise<void> {
  if (await page.getByTestId('context-readout').count() === 0) return
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('context-readout')).toHaveCount(0)
}

export function kinds(record: CaptureRecord): string[] {
  return record.envelope.path.map((level) => level.kind)
}

export function leaf(record: CaptureRecord): ContextLevel {
  return record.envelope.path[record.envelope.path.length - 1]
}

/** Press the readout chord until the Monaco language worker contributes symbol
 *  levels. The worker warms asynchronously after the editor mounts and nothing
 *  on the page marks it ready, so the press is retried once a second (up to
 *  about eight presses); each press opens or replaces the readout. */
export async function captureWithSymbols(page: Page, language: string): Promise<CaptureRecord> {
  let symbols = null as CaptureRecord | null
  await expect.poll(async () => {
    const record = await pressAndCapture(page)
    if (kinds(record).includes('symbol')) symbols = record
    return symbols !== null
  }, { message: `symbol levels from the ${language} worker`, intervals: [1_000], timeout: 15_000 }).toBe(true)
  return symbols!
}

/** Focus a pinned readout the way a person does: bring its node into view and
 *  click it (an unfocused panel's click-to-focus overlay takes the press —
 *  pinning does not focus the panel), then make sure of it. */
export async function focusPinnedReadout(page: Page): Promise<string> {
  const pinned = page.getByTestId('context-readout-panel').first()
  const node = page.locator('[data-node-id]').filter({ has: pinned })
  const nodeId = (await node.getAttribute('data-node-id'))!
  await bringNodeIntoView(page, nodeId, { x: 420, y: 200 })
  const overlay = node.locator('[data-unfocused-overlay]')
  if (await overlay.count() > 0) await overlay.first().click({ position: { x: 40, y: 40 } })
  else await pinned.click({ position: { x: 40, y: 40 } })
  const panelId = await panelIdOfNode(page, nodeId)
  await focusPanel(page, panelId)
  return panelId
}

/** Make `panelId` the active panel (the harness sets it synchronously), then
 *  let the render it schedules commit — two animation frames, so the node's
 *  focus effects have run — and check the panel is still the active one. */
export async function focusPanel(page: Page, panelId: string): Promise<void> {
  await page.evaluate((id) => window.__cateE2E!.focusPanel(id), panelId)
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId()), { timeout: 5_000 }).toBe(panelId)
}

/** Wait for the single-click selection before sending a key. A title click can
 * wait for a potential double-click to edit it. */
export async function selectCardForCapture(card: Locator): Promise<void> {
  await card.click()
  await expect(card).toHaveAttribute('aria-pressed', 'true')
}

export async function selectMapNodeForCapture(map: Locator, id: string): Promise<void> {
  const node = map.locator(`[data-node-face][data-node-id="${id}"]`)
  await node.locator('[data-node-title]').click()
  await expect(node).toHaveAttribute('aria-selected', 'true')
}

export async function nodeIdOf(page: Page, panelId: string): Promise<string> {
  return page.waitForFunction((id) => window.__cateE2E!.nodes().find((node) => node.panelId === id)?.id ?? null, panelId, { timeout: 10_000 })
    .then((handle) => handle.jsonValue() as Promise<string>)
}

export async function panelIdOfNode(page: Page, nodeId: string): Promise<string> {
  const id = await page.evaluate((node) => window.__cateE2E!.nodes().find((candidate) => candidate.id === node)?.panelId ?? null, nodeId)
  expect(id).toBeTruthy()
  return id!
}

/** Open a file (editor or document by extension) and wait for its node. */
export async function openFile(page: Page, filePath: string, point: { x: number; y: number }): Promise<{ panelId: string; nodeId: string }> {
  const panelId = await page.evaluate(({ target, at }) => window.__cateE2E!.openFile(target, at), { target: filePath, at: point })
  const nodeId = await nodeIdOf(page, panelId)
  await expect(page.locator(`[data-node-id="${nodeId}"]`)).toBeVisible({ timeout: 30_000 })
  return { panelId, nodeId }
}

/** Wait until Monaco is mounted for the panel, then set the cursor or selection. */
export type EditorSelectTarget =
  | { line: number; column: number }
  | { startLine: number; startColumn: number; endLine: number; endColumn: number }

export async function editorSelect(page: Page, panelId: string, target: EditorSelectTarget): Promise<void> {
  await expect.poll(() => page.evaluate(({ id, at }) => window.__cateE2E!.editorSelect(id, at), { id: panelId, at: target }), { timeout: 15_000 }).toBe(true)
}

export async function seedTerminalPanel(page: Page, point: { x: number; y: number }): Promise<{ panelId: string; nodeId: string }> {
  const nodeId = await seedTerminal(page, point)
  return { panelId: await panelIdOfNode(page, nodeId), nodeId }
}

/** Open a dock window holding `panelId` and return its page. */
export async function detachToWindow(app: ElectronApplication, page: Page, panelId: string): Promise<Page> {
  const opened = app.waitForEvent('window', { timeout: 15_000 })
  const ok = await page.evaluate((id) => window.__cateE2E!.detachPanel(id), panelId)
  expect(ok).toBe(true)
  const dockPage = await opened
  await dockPage.waitForLoadState('domcontentloaded')
  await waitForFirstPaint(dockPage, `[data-panel-host="${panelId}"]`)
  const native = await app.browserWindow(dockPage)
  await native.evaluate((win) => { win.setBounds({ width: 1100, height: 800 }) })
  await native.dispose()
  await focusHiddenWindow(app, dockPage)
  return dockPage
}

/** Make the window behind `page` the focused one (main's last-focused record moves,
 *  menu commands act on it) without putting it on screen: `focusHiddenWindow`. */
export async function focusWindowOf(app: ElectronApplication, page: Page): Promise<void> {
  await focusHiddenWindow(app, page)
}

/** Keep the Pi provider gate open without credentials or a live model request
 *  (mirrors pi-chat-scroll.spec.ts). */
export async function openPiGate(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('auth:status')
    ipcMain.handle('auth:status', () => [{ id: 'scroll-fixture', connected: true }])
    ipcMain.removeHandler('auth:verify')
    ipcMain.handle('auth:verify', () => ({ id: 'scroll-fixture', health: 'ok' }))
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  })
}

/** The floating readout's JSON block, parsed. */
export async function readoutJson(page: Page): Promise<unknown> {
  const text = await page.getByTestId('context-readout').getByTestId('context-readout-json').textContent()
  return JSON.parse(text ?? 'null')
}

/** A local page for browser-guest cases: benign, or hostile (prevents and
 *  stops every key). */
export function guestPageHtml(hostile: boolean, title = 'Guest'): string {
  const script = hostile
    ? `<script>for (const type of ['keydown','keyup','keypress']) window.addEventListener(type, (event) => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation() }, true)</script>`
    : ''
  return `<!doctype html><html><head><title>${title}</title></head><body><h1 id="probe">${title}</h1><p>Click here.</p>${script}</body></html>`
}

/** A local page with stable, selectable text and one same-origin iframe, for
 *  the page-selection cases (T-E-042, T-E-044). Every block sits at a fixed
 *  position so real guest input can land on it: the paragraph at (40, 120)
 *  and the iframe's paragraph at (40, 340) in guest coordinates. */
export const SELECTION_PAGE_TEXT = 'Stable paragraph for the page selection case.'
export const SELECTION_FRAME_TEXT = 'Words inside the same-origin iframe.'
export function selectionPageHtml(framePath: string, title = 'Selection Fixture'): string {
  return `<!doctype html><html><head><title>${title}</title><style>
    body { margin: 0; font: 20px/30px monospace; }
    #para { position: absolute; top: 105px; left: 20px; margin: 0; white-space: nowrap; }
    #frame { position: absolute; top: 300px; left: 0; width: 800px; height: 120px; border: 0; }
    #blank { position: absolute; top: 20px; left: 20px; width: 600px; height: 40px; }
  </style></head><body>
    <div id="blank"></div>
    <p id="para">${SELECTION_PAGE_TEXT}</p>
    <iframe id="frame" src="${framePath}"></iframe>
  </body></html>`
}
export function selectionFrameHtml(): string {
  return `<!doctype html><html><head><style>
    body { margin: 0; font: 20px/30px monospace; }
    #inner { position: absolute; top: 25px; left: 20px; margin: 0; white-space: nowrap; }
  </style></head><body><p id="inner">${SELECTION_FRAME_TEXT}</p></body></html>`
}

/** Select the paragraph under the guest's CSS coordinates (x, y) through real input: a
 *  triple-click, the way a person selects a paragraph (REQ-039 tests use
 *  this, never executeJavaScript). The mouseDown also makes the panel the
 *  active one ([ASSUMPTION-01]). */
export async function tripleClickInGuest(app: ElectronApplication, urlPrefix: string, x: number, y: number): Promise<boolean> {
  return app.evaluate(({ webContents }, input) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(input.urlPrefix))
    if (!guest) return false
    guest.focus()
    const zoom = guest.getZoomFactor()
    const point = { x: Math.round(input.x * zoom), y: Math.round(input.y * zoom) }
    for (const clickCount of [1, 2, 3]) {
      guest.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount })
      guest.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount })
    }
    return true
  }, { urlPrefix, x, y })
}

/** Collapse any selection in the guest with a single click on empty space. */
export async function clickBlankInGuest(app: ElectronApplication, urlPrefix: string): Promise<boolean> {
  return app.evaluate(({ webContents }, prefix) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(prefix))
    if (!guest) return false
    guest.focus()
    guest.sendInputEvent({ type: 'mouseDown', x: 300, y: 30, button: 'left', clickCount: 1 })
    guest.sendInputEvent({ type: 'mouseUp', x: 300, y: 30, button: 'left', clickCount: 1 })
    return true
  }, urlPrefix)
}

// -----------------------------------------------------------------------------
// Extension guest fixture (T-E-017, T-E-023): a sideloaded frontend-only
// extension enabled through a pre-written settings.json, opened as a panel.
// -----------------------------------------------------------------------------

export interface ExtensionFixture {
  app: ElectronApplication
  page: Page
  panelId: string
  nodeId: string
  /** The guest <webview> URL (served by the extension proxy). */
  guestUrl: string
  close(): Promise<void>
}

export async function launchExtensionFixture(): Promise<ExtensionFixture> {
  const userData = makeTestTemp('context-ext-user-')
  const workspace = makeTestTemp('context-ext-ws-')
  const extensionDir = path.join(userData, 'probe-extension')
  mkdirSync(extensionDir, { recursive: true })
  writeFileSync(path.join(extensionDir, 'manifest.json'), JSON.stringify({ id: 'e2e.probe', name: 'Probe Extension', panels: [{ id: 'main', label: 'Probe' }], frontend: 'index.html' }))
  writeFileSync(path.join(extensionDir, 'index.html'), guestPageHtml(false, 'Probe guest'))
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ extensionSideloadPaths: [extensionDir], enabledExtensions: ['e2e.probe'] }))
  const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData })
  const close = async (): Promise<void> => {
    await closeApp(app)
    removeTempFolders(userData, workspace)
  }
  try {
    const native = await app.browserWindow(page)
    await native.evaluate((win) => { win.setBounds({ width: 1600, height: 1000 }) })
    await native.dispose()
    await focusHiddenWindow(app, page)
    const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    const panelId = await page.evaluate(() => window.__cateE2E!.createExtensionPanel('e2e.probe', 'main', { x: 300, y: 200 }))
    const nodeId = await nodeIdOf(page, panelId)
    await expect(page.locator(`[data-node-id="${nodeId}"] webview`)).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find((contents) => contents.getType() === 'webview' && contents.getURL().includes('/ext/'))
      return guest ? guest.getTitle() : ''
    }), { timeout: 30_000 }).toBe('Probe guest')
    const guestUrl = await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((contents) => contents.getType() === 'webview' && contents.getURL().includes('/ext/'))!.getURL())
    return { app, page, panelId, nodeId, guestUrl, close }
  } catch (error) {
    await close()
    throw error
  }
}

/** Click into a guest WebContents (a WebContentsView or <webview>) the way a
 *  person would: focus it and send a mouse press ([ASSUMPTION-01]). */
export async function clickIntoGuest(app: ElectronApplication, urlPrefix: string): Promise<boolean> {
  // A webview is "ready" (attached) before its page has committed the URL and
  // finished loading: wait for that page, or the click finds nothing to land on.
  await expect.poll(() => app.evaluate(({ webContents }, prefix) => webContents.getAllWebContents()
    .some((contents) => !contents.isDestroyed() && contents.getURL().startsWith(prefix) && !contents.isLoading()), urlPrefix),
  { message: `a loaded page at ${urlPrefix}`, timeout: 15_000 }).toBe(true)
  return app.evaluate(({ webContents }, prefix) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(prefix))
    if (!guest) return false
    guest.focus()
    guest.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 })
    guest.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 })
    return true
  }, urlPrefix)
}

export async function activePanelId(page: Page): Promise<string | null> {
  return page.evaluate(() => window.__cateE2E!.activePanelId())
}
