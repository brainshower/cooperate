// NO-TRACE: regression coverage for tabs-only shell persistence and routing; Navigation Consolidation Test Plan explicitly leaves these shell cases untraced.
// Test Plan: hotkey-review §4.4
// A workspace with no canvas is a normal state (Navigation Consolidation,
// phase 5 "Shell without a canvas"): closing the last canvas keeps the window
// drawn, tabs-only survives a workspace switch and a restart, and only a
// completely empty main area gets a fresh canvas.
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { readyTerminal, runCate } from './fixtures/workspace-cli-terminal'

const env = { PI_OFFLINE: '1' }

async function openWorkspace(page: Page, workspace: string) {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

const canvases = (page: Page) => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas').filter(id => window.__cateE2E!.panelLocation(id)?.kind === 'dock'))
const editorFor = (page: Page, file: string) => page.evaluate(p => window.__cateE2E!.panelForFile(p), file)
const tab = (page: Page, panelId: string) => page.locator(`[data-dock-panel-id="${panelId}"]`)
async function closeTab(page: Page, panelId: string) {
  await tab(page, panelId).hover()
  await tab(page, panelId).locator('[data-tab-close]').click()
}

/** The close-canvas question is a native dialog; answer it "Close" in main. */
async function answerCloseCanvas(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as unknown as { __closeCanvasAsked: number }
    state.__closeCanvasAsked = 0
    ipcMain.removeHandler('dialog:confirmCloseCanvas')
    ipcMain.handle('dialog:confirmCloseCanvas', () => { state.__closeCanvasAsked++; return 'close' })
  })
}

async function expectShellDrawn(page: Page) {
  await expect(page.locator('[data-app-sidebar="left"]')).toBeVisible()
  await expect(page.locator('[data-nav-section-body="files"]')).toBeVisible()
}

test.describe('no canvas', () => {
  let app: ElectronApplication | undefined
  let workspace = ''
  let userData = ''

  test.beforeEach(async () => {
    workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cate-nocanvas-e2e-')))
    userData = await fs.mkdtemp(path.join(os.tmpdir(), 'cate-nocanvas-userdata-'))
    await fs.writeFile(path.join(workspace, 'one.md'), '# One\n')
    await fs.writeFile(path.join(workspace, 'two.md'), '# Two\n')
  })

  test.afterEach(async () => {
    if (app) await closeApp(app)
    app = undefined
    await fs.rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    await fs.rm(userData, { recursive: true, force: true })
  })

  test('AUX-tabs-only-restore closing the last canvas keeps the window; tabs only survives a switch and a restart; an empty main area offers Start here', { annotation: { type: 'requirement', description: 'REQ-029: When the last tab closes, the workspace shall show Start here in the empty tab area.' } }, async () => {
    let launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    let page = launched.mainWindow
    await openWorkspace(page, workspace)
    await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    const file = (name: string) => page.locator(`[data-nav-section-body="files"] [data-filepath="${path.join(workspace, name)}"]`)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error' && !message.text().includes('sentry-ipc')) errors.push(`console: ${message.text()}`) })

    // A file as a tab, then close the canvas from its tab.
    await file('one.md').click({ modifiers: ['Alt'] })
    await expect.poll(() => editorFor(page, path.join(workspace, 'one.md'))).not.toBeNull()
    const one = (await editorFor(page, path.join(workspace, 'one.md')))!
    const [canvas] = await canvases(page)
    await answerCloseCanvas(app)
    await closeTab(page, canvas)
    await expect.poll(() => canvases(page)).toEqual([])
    await expectShellDrawn(page)
    await expect(tab(page, one)).toBeVisible()

    // With no canvas, a plain click opens a tab.
    await file('two.md').click()
    await expect.poll(() => editorFor(page, path.join(workspace, 'two.md'))).not.toBeNull()
    const two = (await editorFor(page, path.join(workspace, 'two.md')))!
    expect((await page.evaluate(id => window.__cateE2E!.panelLocation(id), two))?.kind).toBe('dock')
    await expect(tab(page, two)).toBeVisible()

    // Switch to another workspace and back: nothing leaks across, and no canvas is added.
    const home = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const other = await page.evaluate(() => window.__cateE2E!.addWorkspace('Other'))
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(other)
    await expect(page.locator('[data-app-sidebar="left"]')).toBeVisible()
    await expect(tab(page, one)).toHaveCount(0)
    await expect(tab(page, two)).toHaveCount(0)
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), home)
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(home)
    await expect(tab(page, one)).toBeVisible()
    expect(await canvases(page)).toEqual([])

    // Restart: still tabs only.
    await closeApp(app)
    app = undefined
    launched = await launchApp({ userDataDir: userData, env, firstPaint: '[data-app-sidebar="left"]' })
    app = launched.electronApp
    page = launched.mainWindow
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error' && !message.text().includes('sentry-ipc')) errors.push(`console: ${message.text()}`) })
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 5_000 }).catch(() => undefined)
    await expect.poll(() => page.evaluate(root => window.__cateE2E!.workspaceList().some(w => w.rootPath === root), workspace)).toBe(true)
    const restored = await page.evaluate(root => window.__cateE2E!.workspaceList().find(w => w.rootPath === root)!.id, workspace)
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), restored)
    await expect.poll(() => editorFor(page, path.join(workspace, 'one.md'))).not.toBeNull()
    await expect.poll(() => editorFor(page, path.join(workspace, 'two.md'))).not.toBeNull()
    expect(await canvases(page)).toEqual([])
    await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    await expectShellDrawn(page)

    // Closing every tab leaves the start actions in the empty tab area.
    for (const name of ['one.md', 'two.md']) {
      const id = (await editorFor(page, path.join(workspace, name)))!
      await tab(page, id).click()
      await page.keyboard.press('ControlOrMeta+w')
      await expect.poll(() => editorFor(page, path.join(workspace, name))).toBeNull()
    }
    await test.step('Keep the empty tab area available for Start here', async () => {
      await expect(page.getByTestId('dock-zone-center').getByTestId('start-card')).toBeVisible()
      expect(await canvases(page)).toHaveLength(0)
    })
    await expectShellDrawn(page)
    await page.evaluate(() => window.__cateE2E!.showNavSection('windows'))
    await page.getByTestId('window-row-' + canvas).click()
    await expect(page.locator(`[data-canvas-panel-id="${canvas}"]`)).toBeVisible()
    expect(errors).toEqual([])
  })

  test('AUX-tabs-only-from-canvas a canvas whose windows were closed or moved stays that way after a restart, with a canvas and without one', async () => {
    let launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    let page = launched.mainWindow
    await openWorkspace(page, workspace)
    const open = (name: string) => page.evaluate(file => window.__cateE2E!.openFile(file, { x: 100, y: 100 }), path.join(workspace, name))
    const saved = async () => JSON.parse(await fs.readFile(path.join(workspace, '.cooperate', 'workspace.json'), 'utf8').catch(() => '{}')) as { panels?: Record<string, { type: string }>; canvases?: Record<string, { canvasNodes: object }> }
    const savedWindows = async () => Object.values((await saved()).canvases ?? {}).reduce((sum, item) => sum + Object.keys(item.canvasNodes).length, 0)
    const restart = async () => {
      await closeApp(app!)
      app = undefined
      launched = await launchApp({ userDataDir: userData, env, firstPaint: '[data-app-sidebar="left"]' })
      app = launched.electronApp
      page = launched.mainWindow
      await expect.poll(() => page.evaluate(root => window.__cateE2E!.workspaceList().some(w => w.rootPath === root), workspace)).toBe(true)
      const restored = await page.evaluate(root => window.__cateE2E!.workspaceList().find(w => w.rootPath === root)!.id, workspace)
      await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), restored)
    }

    await test.step('every window on the canvas closed', async () => {
      const [one, two] = [await open('one.md'), await open('two.md')]
      await expect.poll(savedWindows, { timeout: 15_000 }).toBe(2)
      for (const id of [one, two]) await page.evaluate(panelId => window.__cateE2E!.closePanel(panelId), id)
      await expect.poll(savedWindows, { timeout: 15_000 }).toBe(0)
      await restart()
      await expect.poll(() => canvases(page)).toHaveLength(1)
      await expect(page.locator('[data-canvas-panel-id]')).toBeVisible()
      expect(await editorFor(page, path.join(workspace, 'one.md'))).toBeNull()
    })

    await test.step('its windows moved to tabs, and the canvas closed', async () => {
      const one = await open('one.md')
      await expect.poll(savedWindows, { timeout: 15_000 }).toBe(1)
      const [canvas] = await canvases(page)
      await page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), one)
      await page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
      await expect.poll(async () => Object.values((await saved()).panels ?? {}).map(item => item.type), { timeout: 15_000 }).toEqual(['editor'])
      await restart()
      await expect.poll(() => editorFor(page, path.join(workspace, 'one.md'))).not.toBeNull()
      await expect(tab(page, one)).toBeVisible()
      expect(await canvases(page)).toEqual([])
    })
  })

  test('AUX-tabs-only-routing tabs only: shortcuts open tabs, the CLI adds background tabs beside its terminal, ⌘W closes a tab, reveal brings one forward, and the canvas of the workspace left gains nothing', {
    annotation: { type: 'requirement', description: 'REQ-021: When the user opens a terminal with a shortcut in a tabs-only workspace, the app shall open it as a tab in that workspace.' },
  }, async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error' && !message.text().includes('sentry-ipc')) errors.push(`console: ${message.text()}`) })
    await openWorkspace(page, workspace)
    await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    const file = (name: string) => page.locator(`[data-nav-section-body="files"] [data-filepath="${path.join(workspace, name)}"]`)
    const home = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())

    // Tabs only: a file as a tab, then close the canvas.
    await file('one.md').click({ modifiers: ['Alt'] })
    await expect.poll(() => editorFor(page, path.join(workspace, 'one.md'))).not.toBeNull()
    const one = (await editorFor(page, path.join(workspace, 'one.md')))!
    await answerCloseCanvas(app)
    await closeTab(page, (await canvases(page))[0])
    await expect.poll(() => canvases(page)).toEqual([])

    // ⌘T, ⇧⌘E, ⇧⌘B and ⇧⌘A each open a tab, and no canvas appears.
    const ofType = (type: string) => page.evaluate(t => window.__cateE2E!.panelIdsOfType(t), type)
    const location = (id: string) => page.evaluate(panelId => window.__cateE2E!.panelLocation(panelId)?.kind, id)
    for (const [keys, type] of [['ControlOrMeta+t', 'terminal'], ['ControlOrMeta+Shift+e', 'editor'], ['ControlOrMeta+Shift+b', 'browser'], ['ControlOrMeta+Shift+a', 'cateAgent']] as const) {
      const before = await ofType(type)
      await tab(page, one).click()
      await page.keyboard.press(keys)
      await expect.poll(async () => (await ofType(type)).length, { message: keys }).toBe(before.length + 1)
      const added = (await ofType(type)).find(id => !before.includes(id))!
      expect(await location(added), keys).toBe('dock')
      expect(await canvases(page), keys).toEqual([])
    }

    // The CLI, run in a terminal that's a tab: its file opens beside that tab,
    // in the background; a second goes into the same split.
    const [terminal] = await ofType('terminal')
    await readyTerminal(page, async () => terminal, { x: 0, y: 0 })
    await tab(page, terminal).click()
    const stackOf = (id: string) => page.evaluate(panelId => window.__cateE2E!.dockStackOf(panelId), id)
    await runCate(page, terminal, 'editor', 'open', path.join(workspace, 'two.md'), '--json')
    await expect.poll(() => editorFor(page, path.join(workspace, 'two.md'))).not.toBeNull()
    const two = (await editorFor(page, path.join(workspace, 'two.md')))!
    expect(await location(two)).toBe('dock')
    expect(await stackOf(two)).not.toBe(await stackOf(terminal))
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(terminal)
    await fs.writeFile(path.join(workspace, 'three.md'), '# Three\n')
    await runCate(page, terminal, 'editor', 'open', path.join(workspace, 'three.md'), '--json')
    await expect.poll(() => editorFor(page, path.join(workspace, 'three.md'))).not.toBeNull()
    expect(await stackOf((await editorFor(page, path.join(workspace, 'three.md')))!)).toBe(await stackOf(two))
    const backgroundBrowser = String(JSON.parse(await runCate(page, terminal, 'panel', 'create', 'browser', '--json')).panelId)
    await expect.poll(() => location(backgroundBrowser)).toBe('dock')
    expect(await page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(terminal)
    expect(await canvases(page)).toEqual([])

    // Reveal (the Windows row) brings a background tab to the front.
    await page.evaluate(() => window.__cateE2E!.showNavSection('windows'))
    await page.locator(`[data-nav-section-body="windows"] [data-window-row="${backgroundBrowser}"]`).click()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(backgroundBrowser)

    // ⌘W closes the active tab.
    await tab(page, one).click()
    await page.keyboard.press('ControlOrMeta+w')
    await expect.poll(() => editorFor(page, path.join(workspace, 'one.md'))).toBeNull()

    // Exception: from a workspace with a canvas into this tabs-only one, ⌘T
    // lands here and the other workspace's canvas gains nothing.
    const secondDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cate-nocanvas-e2e-b-')))
    try {
      const other = await page.evaluate(dir => window.__cateE2E!.addWorkspace('Other', dir), secondDir)
      const selected = page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
      await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 5_000 }).catch(() => undefined)
      await selected
      await expect.poll(async () => (await canvases(page)).length).toBe(1)
      const otherCanvas = (await canvases(page))[0]
      await page.evaluate(id => window.__cateE2E!.focusPanel(id), otherCanvas)
      const otherPanels = await page.evaluate(() => window.__cateE2E!.panelTypes().length)
      await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), home)
      const terminalsBefore = await ofType('terminal')

      await test.step('Open a terminal tab in the restored tabs-only workspace', async () => {
        // Ctrl+T is a shell key while a Linux terminal is active.
        await page.getByTestId(`dock-tab-panel-id-${two}`).click()
        await page.keyboard.press('ControlOrMeta+t')
        await expect.poll(async () => (await ofType('terminal')).length).toBe(terminalsBefore.length + 1)
        expect(await canvases(page)).toStrictEqual([])
      })
      await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
      expect(await page.evaluate(() => window.__cateE2E!.panelTypes().length)).toBe(otherPanels)
    } finally {
      await fs.rm(secondDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
    expect(errors).toEqual([])
  })
})
