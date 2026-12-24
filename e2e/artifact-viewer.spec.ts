// Artifacts — the viewer: ready versions, size and reflow, theme, links, keyboard, states and restore — Phase 18, stage 2-artifacts, 2a (REQ-001, REQ-002, REQ-004, REQ-005, REQ-006, REQ-007)
// Test Plan: artifacts §4.1.1, §4.1.2, §4.1.4, §4.1.5, §4.1.6, §4.1.7
// Driven through the real `cooperate artifact` CLI from a terminal in the real app.
// Each test has its own app (boardFixture from fixtures/board-test); T-E-001
// quits its app the way a user does and launches it again.
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { test, expect } from './fixtures/board-test'
import type { BoardFixture } from './fixtures/board'
import { closeApp, focusHiddenWindow, launchApp, tabGrabPoint } from './fixtures/electron-app'
import { runCate, runInCateTerminal, cate } from './fixtures/workspace-cli-terminal'
import { editorSelect, openFile } from './fixtures/context-app'
import { focusPanel } from './fixtures/faux-pi'
import { quitCleanly } from './fixtures/extensions'
import { createArtifact, frameText, inFrame, nodeOf, readArtifact, sample, viewer, viewerPanels, writeArtifact, type CreatedArtifact } from './fixtures/artifact'

async function openViewer(f: BoardFixture, artifact: CreatedArtifact): Promise<string> {
  const before = await viewerPanels(f.page)
  await runCate(f.page, f.terminal, 'artifact', 'open', artifact.id)
  await expect.poll(() => viewerPanels(f.page)).toHaveLength(before.length + 1)
  const panelId = (await viewerPanels(f.page)).find(id => !before.includes(id))!
  await expect(viewer(f.page, panelId)).toBeVisible()
  return panelId
}
const closeViewer = (f: BoardFixture, panelId: string) => f.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)
const showsText = (f: BoardFixture, panelId: string, text: string) => expect.poll(() => frameText(f.app, f.page, panelId).catch(() => ''), { timeout: 10_000 }).toContain(text)
/** Milliseconds from `since` (the moment an operation completed) until the frame
 *  shows `text`. Polls tightly and waits well past the bound, so a miss reports
 *  the real figure instead of a timeout. */
async function shownAfter(f: BoardFixture, panelId: string, text: string, since: number): Promise<number> {
  await expect.poll(() => frameText(f.app, f.page, panelId).catch(() => ''), { intervals: [20], timeout: 10_000 }).toContain(text)
  return Date.now() - since
}
/** An artifact's entry in the workspace's registry, or null while it can't be read. */
function registryEntry(workspace: string, id: string): { size?: unknown; readyHash?: string | null } | null {
  try { return (JSON.parse(readFileSync(path.join(workspace, '.cooperate/artifacts/registry.json'), 'utf8')) as Record<string, { size?: unknown; readyHash?: string | null }>)[id] ?? null } catch { return null }
}

/** T-E-001's second launch, closed after the test (not in its body), so a failure keeps its evidence. */
let relaunched: ElectronApplication | undefined

test.afterEach(async () => {
  const running = relaunched
  relaunched = undefined
  if (running) await closeApp(running)
})

test('T-E-006 a new viewer opens at 720 × 640 and keeps the ready version through three unshown writes, then shows the latest within 1 s of show', {
  annotation: { type: 'covers', description: 'T-E-053' },
}, async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Ready rule')
  writeArtifact(f.workspace, artifact, sample.version('Version A'))
  const panelId = await openViewer(f, artifact)
  expect((await nodeOf(f.page, panelId))?.size).toEqual({ width: 720, height: 640 })
  await showsText(f, panelId, 'Version A')
  // The frame fills the viewer below its header (a webview left at its 150px default would not).
  expect(await inFrame<number>(f.app, f.page, panelId, 'window.innerHeight')).toBeGreaterThan(450)

  for (const name of ['Version B', 'Version C', 'Version D']) writeArtifact(f.workspace, artifact, sample.version(name))
  // eslint-disable-next-line playwright/no-wait-for-timeout -- gives a wrongly pushed write time to reach the viewer; nothing signals its absence
  await f.page.waitForTimeout(1500)
  expect(await frameText(f.app, f.page, panelId)).toContain('Version A')

  // REQ-005.2: within 1 s of `show` completing (the CLI's own start-up is not part of the rule).
  await runCate(f.page, f.terminal, 'artifact', 'show', artifact.id)
  const elapsed = await shownAfter(f, panelId, 'Version D', Date.now())
  console.log(`T-E-006: the viewer showed the latest file ${elapsed} ms after show returned`)
  expect(elapsed).toBeLessThan(1000)
})

test('T-E-009 the viewer cannot be resized below its minimum', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Minimum size')
  const panelId = await openViewer(f, artifact)
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  // A node's resize edges act once it is focused: click its tab first.
  const grab = await tabGrabPoint(f.page, nodeId!)
  await f.page.mouse.click(grab.x, grab.y)
  await expect(f.page.locator(`[data-node-id="${nodeId}"]`)).toHaveAttribute('data-node-active', 'true')
  // The corner's resize strip (NodeResizeOverlay.tsx: data-resize-overlay is the ResizeEdge name). The
  // viewer opens wider than the window's right part, so its bottom-right corner is off screen: the
  // top-left one is dragged inward instead, and it must be under the pointer.
  const corner = await f.page.locator(`[data-resize-frame-for="${nodeId}"] [data-resize-overlay="topLeft"]`).boundingBox()
  expect(corner, 'the node has a corner resize handle').not.toBeNull()
  const press = { x: corner!.x + corner!.width / 2, y: corner!.y + corner!.height / 2 }
  expect(await f.page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('data-resize-overlay') ?? null, [press.x, press.y]), 'the corner handle is under the pointer').toBe('topLeft')
  await f.page.mouse.move(press.x, press.y)
  await f.page.mouse.down()
  await f.page.mouse.move(press.x + 900, press.y + 900, { steps: 8 })
  await f.page.mouse.up()
  // Dragged far past it, the viewer stops exactly at the minimum (ARTIFACT_MIN_SIZE): proof the drag
  // resized it, and that it went no smaller.
  expect((await nodeOf(f.page, panelId))!.size).toEqual({ width: 360, height: 280 })
})

test('T-E-010 a responsive artifact reflows as the viewer resizes, without reloading', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Responsive')
  writeArtifact(f.workspace, artifact, sample.responsive)
  await runCate(f.page, f.terminal, 'artifact', 'show', artifact.id)
  const panelId = await openViewer(f, artifact)
  await showsText(f, panelId, '3')
  await inFrame(f.app, f.page, panelId, 'window.__stillHere = true')
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  const columns = () => inFrame<number>(f.app, f.page, panelId, `getComputedStyle(document.getElementById('grid')).gridTemplateColumns.split(' ').length`)
  await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 900, height: 600 }), nodeId)
  await expect.poll(columns).toBe(3)
  await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 420, height: 600 }), nodeId)
  await expect.poll(columns).toBe(1)
  expect(await inFrame(f.app, f.page, panelId, 'window.__stillHere === true')).toBe(true)
  await expect(viewer(f.page, panelId)).toHaveAttribute('data-artifact-status', 'ready')
})

test('T-E-005 switching theme re-colours an open artifact in place and keeps unsent changes', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Themed')
  writeArtifact(f.workspace, artifact, sample.themedChecklist)
  const panelId = await openViewer(f, artifact)
  await showsText(f, panelId, 'Themed')
  // A change the user has not sent: the pending strip shows.
  const pending = viewer(f.page, panelId).locator('[data-pending-strip="outgoing"]')
  const isTicked = () => inFrame<boolean>(f.app, f.page, panelId, `document.getElementById('agreed').checked`)
  await inFrame(f.app, f.page, panelId, `document.getElementById('agreed').click()`)
  await expect(pending).toBeVisible()
  await f.page.evaluate(() => window.__cateE2E!.setTheme('cooperate-dark'))
  const background = () => inFrame<string>(f.app, f.page, panelId, `getComputedStyle(document.documentElement).getPropertyValue('--background').trim()`)
  await expect.poll(background).toBe('#141d31')
  await inFrame(f.app, f.page, panelId, 'window.__stillHere = true')
  // REQ-004.2: re-coloured within 500 ms of the switch completing.
  await f.page.evaluate(() => window.__cateE2E!.setTheme('cooperate-light'))
  const switched = Date.now()
  await expect.poll(background, { intervals: [20], timeout: 10_000 }).toBe('#ffffff')
  const elapsed = Date.now() - switched
  console.log(`T-E-005: the artifact re-coloured ${elapsed} ms after the theme switch`)
  expect(elapsed).toBeLessThan(500)
  expect(await inFrame(f.app, f.page, panelId, `getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()`)).toBe('#0f766e')
  expect(await inFrame(f.app, f.page, panelId, 'window.__stillHere === true')).toBe(true)
  // REQ-004.2: the change and its strip came through the switch, in both directions, with no reload.
  expect(await isTicked()).toBe(true)
  await expect(pending).toBeVisible()
  await f.page.evaluate(() => window.__cateE2E!.setTheme('cooperate-dark'))
  await expect.poll(background).toBe('#141d31')
  // Longer than the frame's reporting interval: a late report would have changed the strip by now.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- waits out the frame's reporting interval; a strip that stays has no signal
  await f.page.waitForTimeout(800)
  expect(await isTicked()).toBe(true)
  await expect(pending).toBeVisible()
  expect(await inFrame(f.app, f.page, panelId, 'window.__stillHere === true')).toBe(true)
  await expect(f.page.locator('[data-artifact-unsent-dialog]')).toHaveCount(0)
})

test('T-E-003 an artifact link opens a browser panel at its URL and the frame stays', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Links')
  writeArtifact(f.workspace, artifact, sample.link)
  const panelId = await openViewer(f, artifact)
  await showsText(f, panelId, 'Example')
  const browsers = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('browser'))
  await inFrame(f.app, f.page, panelId, `document.getElementById('link').click()`)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('browser'))).toHaveLength(browsers.length + 1)
  expect(await frameText(f.app, f.page, panelId)).toContain('Example')
  const fresh = (await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('browser'))).find(id => !browsers.includes(id))!
  // REQ-002.4: the browser panel opens at the link's URL.
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserTabs(id).tabs.map(tab => tab.url), fresh)).toContain('https://example.com/')
})

test('T-E-007 a save from the editor shows in the viewer without show', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Hand edit')
  const before = sample.version('Before edit')
  writeArtifact(f.workspace, artifact, before)
  const panelId = await openViewer(f, artifact)
  await showsText(f, panelId, 'Before edit')

  await test.step('the user opens the file in an editor, changes it and saves with primary+S', async () => {
    const editor = await openFile(f.page, path.join(f.workspace, artifact.file), { x: 80, y: 1400 })
    await expect(f.page.locator(`[data-panel-host="${editor.panelId}"] .monaco-editor .view-lines`)).toContainText('Before', { timeout: 15_000 })
    // Select "Before" in the heading and type over it.
    const start = before.indexOf('Before') + 1
    await editorSelect(f.page, editor.panelId, { startLine: 1, startColumn: start, endLine: 1, endColumn: start + 'Before'.length })
    await f.page.keyboard.type('After')
    await f.page.keyboard.press('ControlOrMeta+s')
  })

  // REQ-005.4: within 1 s of the save completing. Typing into the editor takes its
  // own time, so the clock starts when the saved text is on disk.
  await expect.poll(() => readArtifact(f.workspace, artifact), { intervals: [20], timeout: 10_000 }).toContain('After edit')
  const elapsed = await shownAfter(f, panelId, 'After edit', Date.now())
  console.log(`T-E-007: the viewer showed the saved file ${elapsed} ms after the save`)
  expect(elapsed).toBeLessThan(1000)
})

test('T-E-039 a viewer resized larger than the window and closed reopens at that size', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Resized')
  writeArtifact(f.workspace, artifact, sample.vendors('Resized artifact'))
  const panelId = await openViewer(f, artifact)
  await showsText(f, panelId, 'Resized artifact')

  await test.step('the viewer is resized past the window and closed', async () => {
    const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
    await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 2100, height: 1500 }), nodeId)
    // The size is remembered on the artifact after a short delay (useRememberSize.ts); wait until the registry has it.
    await expect.poll(() => registryEntry(f.workspace, artifact.id)?.size ?? null, { timeout: 10_000 }).toEqual({ width: 2100, height: 1500 })
    await closeViewer(f, panelId)
  })

  await test.step('cooperate artifact open reopens it at that size', async () => {
    const reopened = await openViewer(f, artifact)
    expect((await nodeOf(f.page, reopened))?.size).toEqual({ width: 2100, height: 1500 })
  })
})

test('T-E-002 a viewer whose artifact is gone shows not found, also after restore', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Soon gone')
  const panelId = await openViewer(f, artifact)
  rmSync(path.join(f.workspace, artifact.folder), { recursive: true, force: true })
  await f.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  await expect(viewer(f.page, panelId)).toHaveAttribute('data-artifact-status', 'not-found')
  await expect(viewer(f.page, panelId)).toContainText('This artifact was deleted')
  const failed = await runInCateTerminal(f.page, f.terminal, cate('artifact', 'open', artifact.id))
  expect(failed.code).not.toBe(0)
  expect(failed.output).toContain('not-found')
})

test('T-E-052 a broken artifact shows the broken state, and Show error reveals its error', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Broken')
  writeArtifact(f.workspace, artifact, sample.broken)
  const panelId = await openViewer(f, artifact)
  await expect(viewer(f.page, panelId)).toHaveAttribute('data-artifact-status', 'broken', { timeout: 10_000 })
  await expect(viewer(f.page, panelId)).toContainText("This artifact didn't load")
  // An agent-opened node sits under its unfocused overlay: the user clicks the
  // node first, then Show error with the real pointer.
  await focusPanel(f, panelId)
  await viewer(f.page, panelId).getByRole('button', { name: 'Show error' }).click()
  await expect(viewer(f.page, panelId).locator('[data-artifact-error]')).not.toBeEmpty()
})

test('T-E-004 text copies out of an artifact, typing reaches its input, and the command palette still opens', async ({ boardFixture: f }) => {
  const artifact = await createArtifact(f.page, f.terminal, 'Keyboard')
  writeArtifact(f.workspace, artifact, `export default function K() { return <div><p id="quote">Copy this sentence</p><input id="field" /></div> }\n`)
  const panelId = await openViewer(f, artifact)
  await showsText(f, panelId, 'Copy this sentence')
  const guest = await f.page.evaluate(id => (document.querySelector(`[data-artifact-viewer="${id}"] webview`) as unknown as { getWebContentsId(): number }).getWebContentsId(), panelId)
  const keys = (key: string, modifiers: string[] = []) => f.app.evaluate(({ webContents }, { guest, key, modifiers }) => {
    const contents = webContents.fromId(guest)!
    contents.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: modifiers as never })
    if (!modifiers.length) contents.sendInputEvent({ type: 'char', keyCode: key })
    contents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: modifiers as never })
  }, { guest, key, modifiers })

  await f.app.evaluate(({ clipboard }) => clipboard.writeText('stale'))
  await inFrame(f.app, f.page, panelId, `(() => { const range = document.createRange(); range.selectNodeContents(document.getElementById('quote')); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return true })()`)
  // On macOS ⌘C is the Edit menu's Copy role, which runs copy in the focused contents.
  const hasCopyRole = await f.app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): boolean => items.some(item => item.role === 'copy' || (item.submenu ? find(item.submenu.items) : false))
    return find(Menu.getApplicationMenu()?.items ?? [])
  })
  expect(hasCopyRole).toBe(true)
  // The copy command ⌘C runs in the focused frame (webContents.copy() does not reach a
  // guest in this off-screen window, so the test runs the command in the frame itself).
  expect(await f.app.evaluate(({ webContents }, guest) => webContents.fromId(guest)!.executeJavaScript('document.execCommand("copy")', true), guest)).toBe(true)
  await expect.poll(() => f.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('Copy this sentence')

  await inFrame(f.app, f.page, panelId, `document.getElementById('field').focus()`)
  for (const key of ['h', 'i']) await keys(key)
  await expect.poll(() => inFrame<string>(f.app, f.page, panelId, `document.getElementById('field').value`)).toBe('hi')

  // The palette shortcut is an application-menu accelerator, which macOS runs before
  // any page (the frame included) sees the key. The menu item must carry ⌘K, and its
  // own handler must open the palette while the frame has focus. The handler acts on
  // the focused window, so the window is focused first, then the frame.
  await focusHiddenWindow(f.app, f.page)
  await expect.poll(() => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())).toBe(true)
  await f.app.evaluate(({ webContents }, guest) => webContents.fromId(guest)!.focus(), guest)
  expect(await inFrame<boolean>(f.app, f.page, panelId, 'document.hasFocus()')).toBe(true)
  const accelerator = await f.app.evaluate(({ Menu, BrowserWindow }) => {
    const items = (menu: Electron.Menu): Electron.MenuItem[] => menu.items.flatMap(item => [item, ...(item.submenu ? items(item.submenu) : [])])
    const item = items(Menu.getApplicationMenu()!).find(candidate => candidate.visible && /Find Command, Setting, or File/i.test(candidate.label))
    item?.click(undefined, BrowserWindow.getAllWindows()[0], undefined)
    return item?.accelerator ?? null
  })
  expect(accelerator).toMatch(/K$/i)
  const palette = f.page.locator('[data-onboarding="command-palette"]')
  await expect(palette).toBeVisible()
  await f.page.keyboard.press('Escape')
})

test('T-E-001 after the app is quit and launched again, the viewer is back at the same place and size, showing the ready version', async ({ boardFixture: f }) => {
  test.setTimeout(240_000)
  const artifact = await createArtifact(f.page, f.terminal, 'Restored')
  writeArtifact(f.workspace, artifact, sample.version('Ready version'))

  const { panelId, before } = await test.step('the viewer is opened, moved and resized', async () => {
    await runCate(f.page, f.terminal, 'artifact', 'open', artifact.id)
    await expect.poll(() => viewerPanels(f.page)).toHaveLength(1)
    const [panelId] = await viewerPanels(f.page)
    await expect.poll(() => frameText(f.app, f.page, panelId).catch(() => ''), { timeout: 10_000 }).toContain('Ready version')
    const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
    await f.page.evaluate(id => { window.__cateE2E!.moveNode(id!, { x: 1240, y: 360 }); window.__cateE2E!.resizeNode(id!, { width: 2100, height: 1500 }) }, nodeId)
    const before = (await nodeOf(f.page, panelId))!
    expect(before.size).toEqual({ width: 2100, height: 1500 })
    // The size is remembered on the artifact after a short delay (useRememberSize.ts).
    await expect.poll(() => registryEntry(f.workspace, artifact.id)?.size ?? null, { timeout: 10_000 }).toEqual({ width: 2100, height: 1500 })
    return { panelId, before }
  })

  const readyHash = registryEntry(f.workspace, artifact.id)?.readyHash
  expect(readyHash, 'the artifact has a ready version').toBeTruthy()

  await test.step('the agent writes a version it never marks ready', async () => {
    // It must not show after the restart (REQ-005.6).
    writeArtifact(f.workspace, artifact, sample.version('Unready write'))
    expect(readArtifact(f.workspace, artifact)).toContain('Unready write')
  })

  await quitCleanly(f.app)

  const second = await test.step('the app is launched again on the same profile', async () => {
    const second = await launchApp({ userDataDir: f.userData, env: { PI_OFFLINE: '1' } })
    relaunched = second.electronApp
    return second
  })

  const page = second.mainWindow

  await test.step('the viewer is back at the same place and size, showing the ready version', async () => {
    await expect.poll(() => viewerPanels(page), { timeout: 30_000 }).toEqual([panelId])
    const after = (await nodeOf(page, panelId))!
    expect(after.origin).toEqual(before.origin)
    expect(after.size).toEqual({ width: 2100, height: 1500 })
    await expect.poll(() => frameText(second.electronApp, page, panelId).catch(() => ''), { timeout: 20_000 }).toContain('Ready version')
    expect(await frameText(second.electronApp, page, panelId)).not.toContain('Unready write')
    await expect(viewer(page, panelId)).toHaveAttribute('data-artifact-status', 'ready')
    await expect(viewer(page, panelId)).toHaveAttribute('aria-label', 'Restored')
    // Quitting did not mark the unready write ready either.
    expect(registryEntry(f.workspace, artifact.id)?.readyHash).toBe(readyHash)
  })
})
