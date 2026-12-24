// Quick chat shortcut — the key opens a quick chat on the window you are clicked into: a document, an extension's page, a terminal — Phase 26 (REQ-037)
// Test Plan: agent-ui-redesign §4.7
// A scratch workspace, a sideloaded scratch extension and a scripted provider in a fresh profile.
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { launchApp, closeApp, bringNodeIntoView } from './fixtures/electron-app'
import { installFauxResponder } from './fixtures/faux-pi'
import { pressChord, pressInGuest, type Chord } from './fixtures/context'
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'

const quickChatChord = (): Chord => process.platform === 'darwin' ? { key: 'k', modifiers: ['meta', 'control'] } : { key: 'k', modifiers: ['control', 'alt'] }
const GUEST_TITLE = 'Shortcut guest'

let app: ElectronApplication, page: Page, base: string, workspace: string, userData: string

test.beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'quick-key-')))
  workspace = path.join(base, 'notes')
  userData = path.join(base, 'profile')
  const extension = path.join(base, 'extension')
  await mkdir(path.join(workspace, '.cooperate'), { recursive: true })
  await mkdir(extension)
  await mkdir(userData)
  await writeFile(path.join(extension, 'manifest.json'), JSON.stringify({ id: 'e2e.shortcut', name: 'Shortcut Extension', panels: [{ id: 'main', label: 'Shortcut' }], frontend: 'index.html' }))
  await writeFile(path.join(extension, 'index.html'), `<!doctype html><html><head><title>${GUEST_TITLE}</title></head><body><h1 id="words">Saffron lantern words</h1></body></html>`)
  await writeFile(path.join(userData, 'settings.json'), JSON.stringify({ extensionSideloadPaths: [extension], enabledExtensions: ['e2e.shortcut'] }))
  await writeFile(path.join(workspace, 'orbit.md'), '# Violet orbit\n\nA short note.\n')
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, start: workspace }))
  await installFauxResponder({ workspace, userData, app, page }, "ctx => fauxAssistantMessage('Saw words: ' + JSON.stringify(ctx.messages.filter(m => m.role === 'user')).includes('Saffron lantern words'))")
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  await rm(base, { recursive: true, force: true, maxRetries: 3 })
})

/** Bring a panel's canvas node into view and click into its content, the way a person does. */
async function clickInto(panelId: string): Promise<string> {
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId), { message: `canvas node for ${panelId}` }).toBeTruthy()
  const nodeId = await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  await bringNodeIntoView(page, nodeId!, { x: 360, y: 140 })
  const overlay = page.getByTestId(`canvas-node-${nodeId}`).getByTestId('unfocused-overlay')
  if (await overlay.count() && await overlay.evaluate(element => getComputedStyle(element).pointerEvents !== 'none')) await overlay.click({ position: { x: 20, y: 20 } })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(panelId)
  return nodeId!
}

test('T-E-26.2.19 the key opens a quick chat on the focused document, and none with no window focused', {
  annotation: [
    { type: 'requirement', description: 'REQ-037: When the quick chat shortcut is pressed, the window the user is clicked into shall open a new quick chat as its Quick chat button does.' },
    { type: 'requirement', description: 'REQ-037: When no window is focused on the canvas, the quick chat shortcut shall do nothing.' },
  ],
}, async () => {
  const floating = page.getByTestId('quick-chat-floating')
  const docId = await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 150, y: 120 }), path.join(workspace, 'orbit.md'))
  await clickInto(docId)

  await test.step('Press the key in the document: one quick chat opens on it', async () => {
    await pressChord(page, quickChatChord())
    await expect(floating).toHaveCount(1)
    await expect(floating.getByTestId('quick-chat-floating-title')).toContainText('orbit.md')
  })

  await test.step('Close it, leave the window with Escape and press again: nothing opens', async () => {
    await floating.getByTestId('quick-chat-floating-close').click()
    await expect(floating).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodes().find(n => n.panelId === id)?.active ?? false, docId)).toBe(false)
    await pressChord(page, quickChatChord())
    // eslint-disable-next-line playwright/no-wait-for-timeout -- "nothing opens" has no signal of its own; a quick chat opens within this window when it does
    await page.waitForTimeout(800)
    await expect(floating).toHaveCount(0)
  })
})

test('T-E-26.2.16 the key inside an extension page opens one quick chat that carries the page selection', {
  annotation: [
    { type: 'requirement', description: 'REQ-037: When the quick chat shortcut is pressed inside an extension page, the extension window shall open one quick chat.' },
    { type: 'requirement', description: 'REQ-037: The quick chat opened by the shortcut shall get the window\'s context as the button\'s does, including the text selected in the page.' },
  ],
}, async () => {
  const floating = page.getByTestId('quick-chat-floating')
  const panelId = await page.evaluate(() => window.__cateE2E!.createExtensionPanel('e2e.shortcut', 'main', { x: 150, y: 120 }))
  await clickInto(panelId)
  await expect.poll(() => app.evaluate(({ webContents }, title) => webContents.getAllWebContents().some(c => c.getType() === 'webview' && c.getTitle() === title), GUEST_TITLE), { timeout: E2E_TIMEOUT_30000_MS }).toBe(true)
  const guestUrl = await app.evaluate(({ webContents }, title) => webContents.getAllWebContents().find(c => c.getType() === 'webview' && c.getTitle() === title)!.getURL(), GUEST_TITLE)

  await test.step('Select the page heading and press the key in the page: one quick chat opens on the extension', async () => {
    const selected = await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(c => c.getURL() === url)!
      .executeJavaScript("(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('words')); getSelection().removeAllRanges(); getSelection().addRange(r); return getSelection().toString() })()"), guestUrl)
    expect(selected).toBe('Saffron lantern words')
    expect(await pressInGuest(app, guestUrl, quickChatChord())).toBe(true)
    await expect(floating).toHaveCount(1)
  })

  await test.step('Send a message: the agent receives the selected words', async () => {
    const box = floating.getByTestId('chat-composer-input')
    await box.fill('What is selected?')
    await box.press('Enter')
    await expect(floating).toContainText('Saw words: true', { timeout: E2E_TIMEOUT_30000_MS })
  })
})

test('T-E-26.2.17 the key in a terminal opens one quick chat on the terminal', {
  annotation: [
    { type: 'requirement', description: 'REQ-037: When the quick chat shortcut is pressed while a terminal has focus, the terminal window shall open one quick chat.' },
  ],
}, async () => {
  const floating = page.getByTestId('quick-chat-floating')
  const terminalNode = await page.evaluate(() => window.__cateE2E!.createTerminal({ x: 150, y: 120 }))
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)?.panelId ?? null, terminalNode)).toBeTruthy()
  const terminalId = (await page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.panelId, terminalNode))
  await clickInto(terminalId)
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea') ?? false), { message: 'keyboard focus in the terminal' }).toBe(true)
  await pressChord(page, quickChatChord())
  await expect(floating).toHaveCount(1)
})

test('T-E-26.2.18 with its title bar above the screen, the key opens the quick chat at the pointer, still joined to the title bar', {
  annotation: [
    { type: 'requirement', description: 'REQ-034: When the quick chat shortcut opens a quick chat while its window\'s title bar is off screen and the pointer is over the canvas, the quick chat shall open 16px right of and below the pointer.' },
    { type: 'requirement', description: 'REQ-034: The line of a quick chat shall run to its window\'s title bar wherever the quick chat opens.' },
    { type: 'requirement', description: 'REQ-034: When the quick chat shortcut opens a quick chat while its window\'s title bar is on screen, the quick chat shall open beside the window.' },
  ],
}, async () => {
  const floating = page.getByTestId('quick-chat-floating')
  // Room for a 600px panel 16px below the pointer.
  await (await app.browserWindow(page)).evaluate(win => win.setBounds({ width: 1600, height: 1000 }))
  const docId = await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 150, y: 120 }), path.join(workspace, 'orbit.md'))
  const nodeId = await clickInto(docId)
  const node = page.getByTestId(`canvas-node-${nodeId}`)
  const titleButton = node.getByTestId('quick-chat-open')
  await page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 700, height: 2600 }), nodeId)

  const titleOffScreen = await test.step('Scroll the canvas down the tall window until its title bar is above the screen', async () => {
    const { offset } = await page.evaluate(() => window.__cateE2E!.viewport())
    await page.evaluate(at => window.__cateE2E!.setViewport(at), { x: offset.x, y: offset.y - 1200 })
    await expect.poll(async () => (await titleButton.boundingBox())!.y).toBeLessThan(0)
    return (await titleButton.boundingBox())!
  })

  await test.step('Point at the window and press the key: the quick chat opens at the pointer, its line running to the title bar', async () => {
    const pointer = { x: 520, y: 200 }
    await page.mouse.move(pointer.x, pointer.y)
    await pressChord(page, quickChatChord())
    await expect(floating).toHaveCount(1)
    const box = (await floating.boundingBox())!
    expect([Math.round(box.x - pointer.x), Math.round(box.y - pointer.y)]).toStrictEqual([16, 16])
    const lineStart = await page.getByTestId('quick-chat-line').evaluate(line => {
      const path = line as unknown as SVGPathElement
      const point = path.getPointAtLength(0)
      const origin = path.ownerSVGElement!.getBoundingClientRect()
      return { x: Math.round(point.x + origin.x), y: Math.round(point.y + origin.y) }
    })
    expect(lineStart).toStrictEqual({ x: Math.round(titleOffScreen.x + titleOffScreen.width / 2), y: Math.round(titleOffScreen.y + titleOffScreen.height / 2) })
    await floating.getByTestId('quick-chat-floating-close').click()
    await expect(floating).toHaveCount(0)
  })

  await test.step('Scroll back so the title bar shows and press again: the quick chat opens beside the window', async () => {
    const { offset } = await page.evaluate(() => window.__cateE2E!.viewport())
    await page.evaluate(at => window.__cateE2E!.setViewport(at), { x: offset.x, y: offset.y + 1200 })
    await expect.poll(async () => (await titleButton.boundingBox())!.y).toBeGreaterThan(0)
    await page.mouse.move(520, 420)
    await pressChord(page, quickChatChord())
    await expect(floating).toHaveCount(1)
    const box = (await floating.boundingBox())!
    const windowBox = (await node.boundingBox())!
    expect(box.x).toBeGreaterThan(windowBox.x + windowBox.width)
  })
})
