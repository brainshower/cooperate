// Navigation Consolidation — the docked left sidebar: layout, ⌘B, the saved layout, the chat list, Files and Changes — Phase: none (smaller feature), Navigation Consolidation phase 2 (REQ-010, REQ-011, REQ-012, REQ-014, REQ-015)
// Test Plan: navigation-consolidation §4.1.3, §4.1.4, §4.1.7
// Navigation Consolidation, phase 2: the docked left sidebar replaces the left
// rail and its floating Workspace and Explorer views.
// Each test launches its own app on its own workspace (a git repo with one
// untracked file) and userData; the app is closed in afterEach, so a failure keeps
// its evidence. The restart test quits the way a user does and requires a clean exit.
import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { focusPanel, installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { addSiblingWindowTab, windowTab } from './fixtures/window-tabs'

const sidebar = (page: Page) => page.locator('[data-nav-sidebar]')
// .main-window-shell-root is the main window's content area beside the sidebar
// (MainWindowShell's root); it has no role or test id.
const shellLeft = async (page: Page) => (await page.locator('.main-window-shell-root').boundingBox())!.x
const sidebarRight = async (page: Page) => { const box = (await sidebar(page).boundingBox())!; return box.x + box.width }
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

async function openWorkspace(page: Page, workspace: string) {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

/** Quit the way a user does: any quit question answered, and a clean exit
 *  required, so everything Cate saves on quit is saved (closeApp would kill a
 *  quit still waiting on a question). */
async function quitCleanly(quitting: ElectronApplication): Promise<void> {
  const child = quitting.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  await quitting.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'Cate must quit cleanly').toBe(0)
}

async function dragBy(page: Page, selector: string, dx: number, dy: number) {
  const box = (await page.locator(selector).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await page.mouse.up()
}

test.describe('docked left sidebar', () => {
  let app: ElectronApplication | undefined
  let workspace = ''
  let userData = ''

  test.beforeEach(async () => {
    workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cate-nav-e2e-')))
    userData = await fs.mkdtemp(path.join(os.tmpdir(), 'cate-nav-userdata-'))
    await fs.writeFile(path.join(workspace, 'notes.md'), '# Notes\n')
    // Like a real project, the app's own folder is ignored; notes.md is the one change.
    await fs.writeFile(path.join(workspace, '.gitignore'), '.cooperate/\n')
    execFileSync('git', ['init', '-q'], { cwd: workspace })
    execFileSync('git', ['config', '--local', 'user.email', 'e2e@test'], { cwd: workspace })
    execFileSync('git', ['config', '--local', 'user.name', 'e2e'], { cwd: workspace })
    execFileSync('git', ['add', '.gitignore'], { cwd: workspace })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: workspace })
  })

  test.afterEach(async () => {
    if (app) await closeApp(app)
    app = undefined
    await fs.rm(workspace, { recursive: true, force: true })
    await fs.rm(userData, { recursive: true, force: true })
  })

  test('T-E-019 replaces the rail and flyouts, pushes the canvas aside, and ⌘B hides it and brings it back with Search focused', async () => {
    const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await expect(sidebar(page)).toBeVisible()
    await expect(page.locator('[data-sidebar-view="workspaces"], [data-sidebar-view="explorer"], [data-sidebar-view="git"]')).toHaveCount(0)
    await expect(page.locator('[data-sidebar-flyout], [data-workspace-flyout]')).toHaveCount(0)
    // No rail icons on either side: Voice's button moved into the canvas toolbar
    // (Toolbar and Sidebar REQ-001, REQ-004).
    await expect(page.locator('[data-toolbar-voice]').first()).toBeAttached()
    await expect(page.locator('[data-sidebar-view]')).toHaveCount(0)
    // Docked: the shell starts where the sidebar ends.
    expect(Math.abs(await shellLeft(page) - await sidebarRight(page))).toBeLessThanOrEqual(1)

    await page.locator('.main-window-shell-root').click({ position: { x: 400, y: 300 } })
    await page.keyboard.press(`${mod}+b`)
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width ?? 0).toBe(0)
    expect(await shellLeft(page)).toBeLessThanOrEqual(1)
    await page.keyboard.press(`${mod}+b`)
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width ?? 0).toBeGreaterThan(200)
    await expect(page.locator('[data-nav-search]')).toBeFocused()
  })

  test('T-E-022 width, section sizes, collapsed and hidden sections survive a restart; Reset layout restores the defaults', async () => {
    let launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
    app = launched.electronApp
    let page = launched.mainWindow
    await openWorkspace(page, workspace)
    const startWidth = (await sidebar(page).boundingBox())!.width
    await dragBy(page, '[data-nav-width-grip]', 60, 0)
    await expect.poll(async () => Math.round((await sidebar(page).boundingBox())!.width)).toBe(Math.round(startWidth + 60))

    await page.locator('[data-nav-section-toggle="files"]').click()
    await page.locator('[data-nav-section-toggle="changes"]').click()
    const before = (await page.locator('[data-nav-section-body="changes"]').boundingBox())!.height
    await dragBy(page, '[data-nav-section-grip="changes"]', 0, -50)
    // Chromium's pointer coordinates and the saved section size are rounded to pixels.
    await expect.poll(async () => {
      const height = (await page.locator('[data-nav-section-body="changes"]').boundingBox())!.height
      return Math.abs(Math.round(height) - Math.round(before + 50))
    }).toBeLessThanOrEqual(1)
    // The section above the divider (Files) gave the space; nothing else collapsed.
    await expect(page.locator('[data-nav-section-body="files"]')).toBeVisible()
    await page.locator('[data-nav-section-toggle="files"]').click()
    await page.locator('[data-nav-section="windows"]').hover()
    await page.locator('[data-nav-section-hide="windows"]').click()
    await expect(page.locator('[data-nav-section="windows"]')).toHaveCount(0)
    // Compare the rendered height with the same sections collapsed or hidden after relaunch.
    const changesHeight = Math.round((await page.locator('[data-nav-section-body="changes"]').boundingBox())!.height)

    // The sidebar saves shortly after a change.
    await expect.poll(() => page.evaluate(async () => {
      const saved = await window.electronAPI.navSidebarGet()
      return { width: saved?.width, windowsHidden: !!saved?.hidden?.includes('windows') }
    })).toEqual({ width: Math.round(startWidth + 60), windowsHidden: true })
    await quitCleanly(app); app = undefined
    launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
    app = launched.electronApp
    page = launched.mainWindow
    await expect(sidebar(page)).toBeVisible()
    await expect.poll(async () => Math.round((await sidebar(page).boundingBox())!.width)).toBe(Math.round(startWidth + 60))
    await expect(page.locator('[data-nav-section-toggle="files"]')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('[data-nav-section-toggle="changes"]')).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(async () => Math.round((await page.locator('[data-nav-section-body="changes"]').boundingBox())!.height)).toBe(changesHeight)
    await expect(page.locator('[data-nav-section="windows"]')).toHaveCount(0)

    await page.locator('[data-nav-sections-menu]').click()
    await page.locator('[data-nav-reset-layout]').click()
    await expect(page.locator('[data-nav-section="windows"]')).toHaveCount(1)
    await expect(page.locator('[data-nav-section-toggle="changes"]')).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(async () => Math.round((await sidebar(page).boundingBox())!.width)).toBe(280)
  })

  test('T-E-030 a file opens from Files with a click, and Changes stages and commits', async () => {
    const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await page.locator('[data-nav-section-toggle="files"]').click()
    await page.locator(`[data-nav-section-body="files"] [data-filepath="${path.join(workspace, 'notes.md')}"]`).click()
    // The click alone opens the file (no Return: the focused row would open it by the keyboard path).
    await expect(page.getByRole('textbox', { name: 'Editor content', exact: true })).toBeVisible()

    await page.locator('[data-nav-section-toggle="changes"]').click()
    const changes = page.locator('[data-nav-section-body="changes"]')
    await expect(page.locator('[data-nav-section="changes"] [data-nav-section-count]')).toHaveText('1', { timeout: 15_000 })
    await changes.getByRole('button', { name: 'Stage all' }).first().click()
    await changes.getByPlaceholder('Commit message').fill('Add notes')
    await changes.getByRole('button', { name: 'Commit', exact: true }).click()
    await expect.poll(() => execFileSync('git', ['log', '-1', '--format=%s'], { cwd: workspace }).toString().trim(), { timeout: 15_000 }).toBe('Add notes')
    await expect(page.locator('[data-nav-section="changes"] [data-nav-section-count]')).toHaveCount(0)
  })

  test('T-E-023 a new chat is listed; closing its tab keeps the row, the row reopens it, and Search narrows the list by title', async () => {
    const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    const f = { app, page, workspace, userData }
    await installFauxResponder(f, `() => fauxAssistantMessage('Listed reply.')`)
    await openFauxGate(f)
    await expect(page.locator('[data-nav-chats-empty]')).toHaveText('No chats yet')
    const chat = await startPiPanel(f, { x: 500, y: 80 }, 'List me in the sidebar')
    const row = page.locator(`[data-chat-row="${chat.chatId}"]`)
    await expect(row).toContainText('List me in the sidebar')
    await expect(chat.surface.locator('[data-pi-transcript]')).toContainText('Listed reply.', { timeout: 45_000 })
    await addSiblingWindowTab(page, chat.panelId, 'New Agent Chat')
    await windowTab(page, chat.panelId).locator('[data-tab-close]').click()
    await expect(row).toBeVisible()
    await row.click()
    await page.keyboard.press('Enter') // the canvas's numbered spots: take spot 1
    let reopened = ''
    await expect.poll(async () => (reopened = (await page.evaluate(id => window.__cateE2E!.chatList().find(c => c.id === id)?.hostPanelId ?? '', chat.chatId)))).not.toBe('')
    const view = await focusPanel(f, reopened)
    await expect(view.locator('[data-pi-transcript]')).toContainText('Listed reply.', { timeout: 30_000 })
    // Search narrows the list by title.
    await page.locator('[data-nav-search]').fill('nothing like it')
    await expect(page.locator('[data-nav-chats-empty]')).toHaveText('No matches')
    await page.locator('[data-nav-search]').fill('sidebar')
    await expect(row).toBeVisible()
  })
})
