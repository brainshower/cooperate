// One Workspace per Window — Phase: none (smaller feature), REQ-001, REQ-003, REQ-006, REQ-007, REQ-008, REQ-010, REQ-012, REQ-017
// Test Plan: one-workspace-per-window §3
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chooserProfile, launchCopy, quitCleanly, mainPages, windowWorkspaces, chooser, historyEntry, savedSession, seedProfile } from './fixtures/workspace-chooser'
import { closeApp, focusHiddenWindow } from './fixtures/electron-app'

let profile: ReturnType<typeof chooserProfile>
let app: ElectronApplication

test.beforeEach(() => { profile = chooserProfile() })

test.afterEach(async () => {
  if (app) await closeApp(app)
  profile.remove()
})

async function start(atChooser = false) {
  const copy = await launchCopy(profile, atChooser ? 'chooser' : undefined)
  app = copy.app
  return copy.page
}
async function menu(page: Page, id: string) {
  await focusHiddenWindow(app, page)
  await app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), id)
}
const canvas = (page: Page) => page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
const next = process.platform === 'linux' ? 'Control+Alt+PageDown' : 'ControlOrMeta+Alt+ArrowRight'
const previous = process.platform === 'linux' ? 'Control+Alt+PageUp' : 'ControlOrMeta+Alt+ArrowLeft'

test('T-E-23.4.301 grouped sessions reopen in separate windows', {
  annotation: { type: 'requirement', description: 'REQ-017: When the user restores an old session, the app shall open one window per workspace.' },
}, async () => {
  const a = profile.folder('a')
  const b = profile.folder('b')
  seedProfile(profile.userDataDir, { trusted: [a,b], history: [historyEntry(a,1),historyEntry(b,2)], sessions: [savedSession(1,{roots:[a,b],shown:b})] })
  const page = await start(true)
  await chooser(page).openButton.click()
  await expect.poll(() => mainPages(app).length).toBe(2)
  await expect.poll(() => windowWorkspaces(page)).toStrictEqual({roots:[b],shown:b})
  const other = mainPages(app).find(p => p !== page)!
  await expect.poll(() => windowWorkspaces(other)).toStrictEqual({roots:[a],shown:a})
  await menu(other,'close-workspace')
  await expect.poll(() => mainPages(app).length).toBe(1)
  await expect(chooser(page).card).toHaveCount(0)
})

test('T-E-23.4.302 Close Workspace returns to a usable chooser', {
  annotation: { type: 'requirement', description: 'REQ-006: When the user closes the last workspace, the app shall leave the picker ready to open a different folder.' },
}, async () => {
  const folder = profile.folder('alternate')
  seedProfile(profile.userDataDir, { trusted: [folder], history: [historyEntry(folder, 3)] })
  const page = await start()
  const header = page.getByTestId('workspace-header-toggle')
  const primary = await header.evaluate(element => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--text-primary)'
    element.appendChild(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  await expect(header).toHaveCSS('color', primary)
  const available = () => app.evaluate(({ Menu }) => ['close-workspace', 'new-workspace-window']
    .map(id => Menu.getApplicationMenu()!.getMenuItemById(id)!.enabled))
  await expect.poll(available).toStrictEqual([true, true])
  await menu(page,'close-workspace')
  await expect(chooser(page).card).toBeVisible()
  await expect.poll(() => windowWorkspaces(page)).toStrictEqual({roots:[],shown:null})
  await expect.poll(available).toStrictEqual([false, false])
  await chooser(page).row('alternate').click()
  await expect(chooser(page).openButton).toHaveText('Open 1 workspace')
  await chooser(page).openButton.click()
  await expect.poll(() => windowWorkspaces(page)).toStrictEqual({ roots: [folder], shown: folder })
  await expect.poll(available).toStrictEqual([true, true])
})

test('T-E-23.4.303 native close keeps the last workspace picker alive', {
  annotation: { type: 'requirement', description: 'REQ-008: When the user closes the last main window, the app shall present the chooser.' },
}, async () => {
  const page = await start()
  const win = await app.browserWindow(page)
  await win.evaluate(w => w.close())
  await expect(chooser(page).card).toBeVisible()
  await expect.poll(() => mainPages(app).length).toBe(1)
})

test('T-E-23.4.304 canvas navigation wraps and skips another view', {
  annotation: { type: 'requirement', description: 'REQ-010: When the user cycles canvases, the app shall skip canvases visible in sibling windows.' },
}, async () => {
  const page = await start()
  const first = await canvas(page)
  expect(first).toBeTruthy()
  await page.keyboard.press('ControlOrMeta+Shift+n')
  await expect.poll(() => canvas(page)).not.toBe(first)
  const second = await canvas(page)
  await page.keyboard.press(previous)
  await expect.poll(() => canvas(page)).toBe(first)
  await menu(page,'new-workspace-window')
  await expect.poll(() => mainPages(app).length).toBe(2)
  const other = mainPages(app).find(p => p !== page)!
  await expect.poll(() => windowWorkspaces(other)).toStrictEqual(await windowWorkspaces(page))
  await expect.poll(() => canvas(other)).toBe(second)
  await page.keyboard.press(next)
  await expect.poll(() => canvas(page)).toBe(first)
  const win = await app.browserWindow(other)
  await win.evaluate(w => w.close())
  await expect.poll(() => mainPages(app).length).toBe(1)
  await page.keyboard.press(next)
  await expect.poll(() => canvas(page)).toBe(second)
})

test('T-E-23.4.305 Close Workspace confirms all views together and leaves them intact on cancel', {
  annotation: { type: 'requirement', description: 'REQ-006: When the user closes a workspace with multiple views, the app shall confirm its name and window count.' },
}, async () => {
  const page = await start()
  await menu(page,'new-workspace-window')
  await expect.poll(() => mainPages(app).length).toBe(2)
  const other = mainPages(app).find(p => p !== page)!
  await windowWorkspaces(other)
  const messages = await app.evaluateHandle(({ dialog }) => {
    const received: string[] = []
    const original = dialog.showMessageBox
    dialog.showMessageBox = (async (_window: unknown, options: { message: string }) => {
      received.push(options.message)
      if (received.length === 2) dialog.showMessageBox = original
      return { response: received.length === 1 ? 1 : 0, checkboxChecked: false }
    }) as typeof original
    return received
  })
  await menu(page,'close-workspace')
  await expect.poll(() => messages.jsonValue()).toStrictEqual(['Close “Workspace” in all 2 windows?'])
  expect(mainPages(app)).toHaveLength(2)
  await menu(page,'close-workspace')
  await expect(chooser(page).card).toBeVisible()
  await expect.poll(() => mainPages(app).length).toBe(1)
})

test('T-E-23.4.306 adding a canvas propagates to the other view without changing its active tab', {
  annotation: { type: 'requirement', description: 'REQ-004: When a user adds a canvas, the app shall preserve the other view’s active tab.' },
}, async () => {
  const page = await start()
  await menu(page,'new-workspace-window')
  await expect.poll(() => mainPages(app).length).toBe(2)
  const other = mainPages(app).find(p => p !== page)!
  await windowWorkspaces(other)
  const initial = await canvas(other)
  await page.keyboard.press('ControlOrMeta+Shift+n')
  await expect(other.getByTestId('dock-tab-title')).toHaveCount(2)
  expect(await canvas(other)).toBe(initial)
  expect(await canvas(page)).not.toBe(initial)
})

test('T-E-23.4.311 edits to a scratch document reach both workspace views', {
  annotation: { type: 'requirement', description: 'REQ-004: When a user edits a scratch document, the app shall show the change in sibling views.' },
}, async () => {
  const page = await start()
  const panel = await page.evaluate(() => window.__cateE2E!.createDockEditor())
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.editorText(id), panel)).toBe('')
  await menu(page,'new-workspace-window')
  await expect.poll(() => mainPages(app).length).toBe(2)
  const other = mainPages(app).find(p => p !== page)!
  await windowWorkspaces(other)
  await other.getByTestId("dock-tab-title").filter({ hasText: "Untitled" }).click()
  await expect.poll(() => other.evaluate(id => window.__cateE2E!.editorText(id), panel)).toBe('')
  await page.evaluate(id => window.__cateE2E!.editorSetValue(id,'First edit'), panel)
  await expect.poll(() => other.evaluate(id => window.__cateE2E!.editorText(id),panel)).toBe('First edit')
  await other.evaluate(id => window.__cateE2E!.editorSetValue(id,'Both edits'),panel)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.editorText(id),panel)).toBe('Both edits')
})

test('T-E-23.4.309 reopening a session restores sibling views on separate canvases', {
  annotation: { type: 'requirement', description: 'REQ-017: When the user restores sibling views, the app shall preserve each front canvas.' },
}, async () => {
  const root = profile.folder('Research')
  seedProfile(profile.userDataDir, { trusted: [root], history: [historyEntry(root,1)] })
  const page = await start(true)
  await chooser(page).row('Research').click()
  await chooser(page).openButton.click()
  await expect.poll(() => windowWorkspaces(page)).toMatchObject({ shown: root })
  // The window names its workspace before its first canvas is active.
  await expect.poll(() => canvas(page)).not.toBeNull()
  const a = await canvas(page)
  await page.keyboard.press('ControlOrMeta+Shift+n')
  await expect.poll(() => canvas(page)).not.toBe(a)
  const b = await canvas(page)
  await menu(page,'new-workspace-window')
  await expect.poll(() => mainPages(app).length).toBe(2)
  const sibling = mainPages(app).find(p => p !== page)!
  await windowWorkspaces(sibling)
  await expect.poll(() => canvas(sibling)).toBe(a)
  await quitCleanly(app)
  const reopened = await start(true)
  await chooser(reopened).openButton.click()
  await expect.poll(() => mainPages(app).length).toBe(2)
  const restored = mainPages(app).find(p => p !== reopened)!
  await windowWorkspaces(restored)
  await expect.poll(async () => (await Promise.all(mainPages(app).map(canvas))).sort()).toStrictEqual([a,b].sort())
})

test('T-E-23.4.310 simultaneous closes leave one picker and activation brings it back after dismissal', {
  annotation: { type: 'requirement', description: 'REQ-008: When the user closes multiple windows together, the app shall present a single picker.' },
}, async () => {
  const roots = ['Notes', 'Design'].map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    trusted: roots, history: roots.map((root, i) => historyEntry(root, i + 1)), sessions: [savedSession(1, roots)],
  })
  const page = await start(true)
  await chooser(page).openButton.click()
  await expect.poll(() => mainPages(app).length).toBe(2)
  await Promise.all(mainPages(app).map(windowWorkspaces))
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.close()
  })
  await expect.poll(() => mainPages(app).length).toBe(1)
  const picker = mainPages(app)[0]
  await expect(chooser(picker).card).toBeVisible()
  await (await app.browserWindow(picker)).evaluate(win => win.close())
  await expect.poll(() => mainPages(app).length).toBe(0)
  await app.evaluate(({ app }) => app.emit('activate'))
  await expect.poll(() => mainPages(app).length).toBe(1)
  await expect(chooser(mainPages(app)[0]).card).toBeVisible()
})

test('T-E-23.4.312 restoring without the chooser also keeps workspaces separate', {
  annotation: { type: 'requirement', description: 'REQ-001: When restoring directly, the app shall use one window per workspace.' },
}, async () => {
  const roots = ['First', 'Second'].map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    trusted: roots, history: roots.map((root, i) => historyEntry(root, i + 1)), sessions: [savedSession(1, roots)],
  })
  const page = await start(true)
  await chooser(page).openButton.click()
  await expect.poll(() => mainPages(app).length).toBe(2)
  await Promise.all(mainPages(app).map(windowWorkspaces))
  await quitCleanly(app)
  await start()
  await expect.poll(() => mainPages(app).length).toBe(2)
  await expect.poll(async () => (await Promise.all(mainPages(app).map(windowWorkspaces))).map(view => view.shown).sort()).toStrictEqual(roots)
})

test('T-E-23.4.313 a missing save acknowledgement leaves the workspace open for retry', {
  annotation: { type: 'requirement', description: 'REQ-009: When the session save times out, the app shall preserve the workspace and explain the failure.' },
}, async () => {
  const page = await start()
  const before = await windowWorkspaces(page)
  const warnings = await app.evaluateHandle(({ ipcMain, dialog }) => {
    const messages: string[] = []
    const original = dialog.showMessageBox
    dialog.showMessageBox = (async (_win: unknown, options: { message: string }) => {
      messages.push(options.message)
      dialog.showMessageBox = original
      return { response: 0, checkboxChecked: false }
    }) as typeof original
    // Withhold just the first renderer acknowledgement in this isolated copy.
    const emit = ipcMain.emit
    ipcMain.emit = function (name, ...args) {
      if (name === 'session:flushSaveDone') {
        ipcMain.emit = emit
        return true
      }
      return Reflect.apply(emit, ipcMain, [name, ...args])
    }
    return messages
  })
  await menu(page, 'close-workspace')
  await expect.poll(() => warnings.jsonValue()).toStrictEqual(['Could not save the workspace. It is still open. Try closing it again.'])
  expect(await windowWorkspaces(page)).toStrictEqual(before)
  await menu(page, 'close-workspace')
  await expect(chooser(page).card).toBeVisible()
})
