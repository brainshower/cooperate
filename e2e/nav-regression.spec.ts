// Navigation Consolidation — the coverage-review checks: a closed agent window, Show sidebar, Windows rows, Files actions, ⌥Return in Search, and ⌘T after switching into a tabs-only workspace — Phase: none (smaller feature), Navigation Consolidation phases 1 to 5 (REQ-003, REQ-010, REQ-014, REQ-016, REQ-017, REQ-020)
// Test Plan: navigation-consolidation §4.1.1, §4.1.3, §4.1.6, §4.1.8, §4.1.9, §4.1.12
// Navigation Consolidation: end-to-end checks for the sidebar sections, chats and
// tabs-only workspaces, one per spec rule (phases 1 to 5), added in the spec's test
// coverage review (2026-11-04). Each test launches its own app on its own workspace
// and userData; the app is closed in afterEach, so a failure keeps its evidence.
import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { answerNativeMenus, pickNextMenuItem } from './fixtures/nativeMenu'
import { installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { makeTestTemp, testTempFolder } from '../src/test/testTempFolder'

const env = { PI_OFFLINE: '1' }

async function openWorkspace(page: Page, workspace: string) {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

async function rightClickPick(app: ElectronApplication, target: ReturnType<Page['locator']>, id: string) {
  await pickNextMenuItem(app, id)
  await target.click({ button: 'right' })
}

const consoleErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
  // Sentry's IPC transport isn't available under e2e; that message isn't the app's.
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('sentry-ipc')) errors.push(`console: ${message.text()}`) })
  return errors
}

test.describe('navigation regression', () => {
  let app: ElectronApplication | undefined
  let workspace = ''
  let userData = ''
  /** Extra folders a test makes; removed after its app has closed. */
  const extra: string[] = []

  test.beforeEach(async () => {
    workspace = await fs.realpath(makeTestTemp('navreg-e2e-'))
    userData = makeTestTemp('navreg-userdata-')
    await fs.writeFile(path.join(workspace, '.gitignore'), '.cooperate/\n')
    await fs.writeFile(path.join(workspace, 'alpha.md'), '# Alpha\n')
    await fs.writeFile(path.join(workspace, 'beta.md'), '# Beta\n')
    execFileSync('git', ['init', '-q'], { cwd: workspace })
  })

  test.afterEach(async () => {
    // The app writes into its folders until it closes.
    if (app) await closeApp(app)
    app = undefined
    for (const folder of [workspace, userData, ...extra.splice(0)]) await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  test('T-E-004 closing a whole agent window with its Close button keeps its chat listed, and ⌥-clicking the row reopens it', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    const f = { app, page, workspace, userData }
    await installFauxResponder(f, `() => fauxAssistantMessage('Kept reply.')`)
    await openFauxGate(f)
    const chat = await startPiPanel(f, { x: 500, y: 80 }, 'Keep me listed')
    const chatId = chat.chatId
    await expect(page.locator(`[data-chat-row="${chatId}"]`)).toBeVisible()
    await expect(chat.surface.locator('[data-pi-transcript]')).toContainText('Kept reply.', { timeout: 45_000 })
    const [panel] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))
    const node = await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panel)
    // Close the window itself with its own Close button, not just the chat's tab.
    await page.locator(`[data-node-id="${node}"]`).getByTestId('window-close').click()
    await expect(page.locator(`[data-node-id="${node}"]`)).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent').length)).toBe(0)
    await expect(page.locator(`[data-chat-row="${chatId}"]`)).toBeVisible()
    // Its row reopens it in a new agent window (⌥: as a tab, so no canvas spot is asked for).
    await page.locator(`[data-chat-row="${chatId}"]`).click({ modifiers: ['Alt'] })
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent').length)).toBe(1)
  })

  test('T-E-020 Show sidebar in the title area brings a hidden sidebar back', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await page.locator('[data-nav-sidebar]').getByRole('button', { name: 'Hide sidebar' }).first().click()
    await expect(page.locator('[data-nav-sidebar]')).toHaveAttribute('aria-hidden', 'true')
    await page.getByRole('button', { name: 'Show sidebar' }).click()
    await expect(page.locator('[data-nav-sidebar]')).not.toHaveAttribute('aria-hidden', 'true')
  })

  test('T-E-034 Windows rows rename, close from the menu, close with a middle click, and move into a new window', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(app)
    await page.evaluate(() => window.__cateE2E!.showNavSection('windows'))
    const windows = page.locator('[data-nav-section-body="windows"]')
    const make = () => page.evaluate(() => window.__cateE2E!.createDockEditor())
    const [a, b, c] = [await make(), await make(), await make()]
    const row = (id: string) => windows.locator(`[data-window-row="${id}"]`)
    const editors = () => page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor'))

    // Rename from the menu: the row's title changes.
    await rightClickPick(app, row(a), 'rename')
    const input = row(a).locator('input')
    await expect(input).toBeVisible()
    await input.fill('Renamed window')
    await input.press('Enter')
    await expect(row(a)).toContainText('Renamed window')

    // Close from the menu.
    await rightClickPick(app, row(b), 'close')
    await expect(row(b)).toHaveCount(0)
    await expect.poll(editors).not.toContain(b)

    // A middle click closes too.
    await row(c).click({ button: 'middle' })
    await expect(row(c)).toHaveCount(0)
    await expect.poll(editors).not.toContain(c)

    // Move into a new window: a dock window opens holding it.
    const before = app.windows().length
    await rightClickPick(app, row(a), 'move-window')
    await expect.poll(() => app!.windows().filter(p => p.url().includes('type=dock')).length).toBe(1)
    expect(app.windows()).toHaveLength(before + 1)
  })

  test('T-E-029 Files: New File from the header, and Rename and Delete from the right-click menu', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(app)
    await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    const files = page.locator('[data-nav-section-body="files"]')
    const node = (name: string) => files.locator(`[data-filepath="${path.join(workspace, name)}"]`)
    await expect(node('alpha.md')).toBeVisible()

    // New File from the section header.
    await page.locator('[data-nav-section="files"]').hover()
    await page.locator('[data-nav-section="files"]').getByRole('button', { name: 'New File' }).click()
    const newName = files.locator('input')
    await expect(newName).toBeVisible()
    await newName.fill('gamma.md')
    await newName.press('Enter')
    await expect.poll(() => existsSync(path.join(workspace, 'gamma.md'))).toBe(true)

    // Rename from the menu.
    await rightClickPick(app, node('alpha.md'), 'rename')
    const field = files.locator('input')
    await expect(field).toBeVisible()
    await field.fill('alpha-2.md')
    await field.press('Enter')
    await expect.poll(() => existsSync(path.join(workspace, 'alpha-2.md'))).toBe(true)
    expect(existsSync(path.join(workspace, 'alpha.md'))).toBe(false)

    // Delete from the menu asks first; cancelling keeps the file, confirming deletes it.
    const asked = new Promise<void>(resolve => page.once('dialog', dialog => { void dialog.dismiss(); resolve() }))
    await rightClickPick(app, node('beta.md'), 'delete')
    await asked
    await expect(node('beta.md')).toBeVisible()
    expect(existsSync(path.join(workspace, 'beta.md'))).toBe(true)
    page.once('dialog', dialog => void dialog.accept())
    await rightClickPick(app, node('beta.md'), 'delete')
    await expect.poll(() => existsSync(path.join(workspace, 'beta.md'))).toBe(false)
  })

  test('T-E-036 ⌥Return in the search field opens the first result as a tab', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    const search = page.locator('[data-nav-search]')
    await search.fill('beta')
    await expect(page.locator(`[data-search-file="${path.join(workspace, 'beta.md')}"]`)).toBeVisible()
    // ⌥Return opens it as a tab; plain Return would ask for a canvas spot.
    await search.press('Alt+Enter')
    let opened: string | null = null
    await expect.poll(async () => (opened = await page.evaluate(p => window.__cateE2E!.panelForFile(p), path.join(workspace, 'beta.md')))).not.toBeNull()
    expect((await page.evaluate(id => window.__cateE2E!.panelLocation(id!), opened))?.kind).toBe('dock')
  })

  test('T-E-039 right after switching into a tabs-only workspace, ⌘T (no click first) opens a tab there, and nothing logs an error', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    const errors = consoleErrors(page)
    await openWorkspace(page, workspace)
    const home = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    // Make home tabs-only.
    await page.evaluate(() => window.__cateE2E!.createDockEditor())
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('dialog:confirmCloseCanvas')
      ipcMain.handle('dialog:confirmCloseCanvas', () => 'close')
    })
    const [canvas] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
    await page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas').length)).toBe(0)
    // A second workspace with a canvas, focused on that canvas.
    const otherDir = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'navreg-e2e-b-')))
    extra.push(otherDir)
    const other = await page.evaluate(dir => window.__cateE2E!.addWorkspace('Other', dir), otherDir)
    const selected = page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 5_000 }).catch(() => undefined)
    await selected
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas').length)).toBe(1)
    const [otherCanvas] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
    await page.evaluate(id => window.__cateE2E!.focusPanel(id), otherCanvas)
    const otherCount = await page.evaluate(() => window.__cateE2E!.panelTypes().length)
    // Straight back home and ⌘T, no click in between.
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), home)
    await page.keyboard.press('ControlOrMeta+t')
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('terminal').length)).toBe(1)
    const [terminal] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('terminal'))
    expect(await page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, terminal)).toBe('dock')
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
    expect(await page.evaluate(() => window.__cateE2E!.panelTypes().length)).toBe(otherCount)
    expect(errors).toEqual([])
  })
})
