// Navigation Consolidation — the Navigator, the sidebar popped out into its own window — Phase: none (smaller feature), Navigation Consolidation phase 4 (REQ-004, REQ-005, REQ-006, REQ-007, REQ-008, REQ-009)
// Test Plan: navigation-consolidation §4.1.2
// The main window it follows draws the sidebar in an about:blank view inside the native Navigator.
// These tests drive the main window and the sidebar view. One app per test on its own profile and workspace, closed in afterEach; a restart quits
// cleanly (quitCleanly: quit questions answered, exit code 0) and relaunches on the same profile.
// The e2e windows are hidden, so focus between main windows is modelled by emitting BrowserWindow
// 'focus' (focusMainWindow), which is what main's host tracking listens to. Which main window hosts
// the Navigator is read from main (__cateNavigator.getHost(), e2e only).
import { currentWorkspaceButton } from './fixtures/switcher-app'
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp, focusHiddenWindow } from './fixtures/electron-app'
import { dockNavigator } from './fixtures/navigator-app'
import { chooser } from './fixtures/workspace-chooser'
import { NAVIGATOR_WINDOW_URL } from '../src/shared/navigator'
import { makeTestTemp, testTempFolder } from '../src/test/testTempFolder'

const env = { PI_OFFLINE: '1' }

async function openWorkspace(page: Page, workspace: string) {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

async function seedChats(workspace: string, chats: Array<{ id: string; title: string }>) {
  await fs.mkdir(path.join(workspace, '.cooperate'), { recursive: true })
  await fs.writeFile(path.join(workspace, '.cooperate/chats.json'), JSON.stringify({
    version: 1, chats: chats.map((chat, i) => ({ ...chat, createdAt: 1, updatedAt: 1, lastMessageAt: 100 - i })),
  }))
}

/** The Navigator window's page, or undefined when it isn't open. */
const navigatorPages = (app: ElectronApplication) => app.windows().filter(p => !p.isClosed() && p.url() === 'about:blank')
async function navigatorPage(app: ElectronApplication, not?: Page): Promise<Page> {
  await expect.poll(() => navigatorPages(app).filter(p => p !== not).length, { message: 'a Navigator window' }).toBe(1)
  const page = navigatorPages(app).filter(p => p !== not)[0]
  await expect(page.locator('[data-nav-mode="navigator"]')).toBeVisible()
  // The tests find the native window by its own page's URL, which commits a moment after the
  // sidebar view inside it is ready (seen still loading, URL '', when an earlier spec ran first).
  await expect.poll(() => app.evaluate(({ BrowserWindow }, url) =>
    BrowserWindow.getAllWindows().filter(w => w.webContents.getURL() === url).length, NAVIGATOR_WINDOW_URL),
  { message: 'the native Navigator window has loaded' }).toBe(1)
  return page
}
const hostId = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __cateNavigator: { getHost(): number | null } }).__cateNavigator.getHost())
const windowId = (page: Page) => page.evaluate(() => window.electronAPI.contextWindowId())
const focusMainWindow = (app: ElectronApplication, id: number) => app.evaluate(({ BrowserWindow }, winId) => { BrowserWindow.fromId(winId)!.emit('focus') }, id)
/** Quit Cate the way a user does: any quit question answered Quit, app.quit(), exit code 0. */
async function quitCleanly(running: ElectronApplication): Promise<void> {
  await test.step('quit Cate the way a user does', async () => {
    const child = running.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await running.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'Cate must quit cleanly').toBe(0)
  }, { box: true })
}
/** A second main window, opened the way a person opens one mid-session (Remote Works Like
 *  Local REQ-026 AC4, REQ-033 — there is no New Window): ⌘O in `from`, tick the copy's
 *  start folder (`Workspace`, left in the history once `openWorkspace` gave the window its
 *  own root), choose "New window", Open. Every main window holds a workspace with a folder. */
async function openSecondMainWindow(app: ElectronApplication, from: Page): Promise<Page> {
  return test.step('open the start folder in a new window from the chooser', async () => {
    const list = chooser(from)
    const opened = app.waitForEvent('window', page => page.url().includes('type=main'))
    await from.keyboard.press('ControlOrMeta+o')
    await list.row('Workspace').click()
    await from.locator('[data-chooser-window-choice]').getByRole('radio', { name: 'New window' }).click()
    await list.openButton.click()
    await expect(list.card).toHaveCount(0)
    const page = await opened
    await expect.poll(() => page.evaluate(() => window.__cateE2E?.ready === true).catch(() => false), { timeout: 30_000 }).toBe(true)
    return page
  }, { box: true })
}

/** Adds a second workspace (one chat, g1, "Gamma ideas") and opens it once so its trust question is
 *  answered, then goes back to the first. Returns both workspace ids. */
async function addSecondWorkspace(main: Page, dir: string): Promise<{ home: string; other: string }> {
  return test.step('add a second workspace and open it once', async () => {
    await seedChats(dir, [{ id: 'g1', title: 'Gamma ideas' }])
    const home = await main.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const other = await main.evaluate(folder => window.__cateE2E!.addWorkspace('Second', folder), dir)
    const selected = main.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
    await main.getByRole('button', { name: 'Trust and open' }).click({ timeout: 5_000 }).catch(() => undefined)
    await selected
    await main.evaluate(id => window.__cateE2E!.selectWorkspace(id), home)
    return { home, other }
  }, { box: true })
}

test.describe('Navigator', () => {
  let app: ElectronApplication | undefined
  let workspace = ''
  let userData = ''
  /** Extra folders a test makes; removed after its app has closed. */
  const extra: string[] = []

  test.beforeEach(async () => {
    workspace = await fs.realpath(makeTestTemp('navigator-e2e-'))
    userData = makeTestTemp('navigator-userdata-')
    await seedChats(workspace, [{ id: 'c1', title: 'Alpha plan' }, { id: 'c2', title: 'Beta notes' }])
  })

  test.afterEach(async () => {
    // The app writes into its folders until it closes.
    if (app) await closeApp(app)
    app = undefined
    for (const folder of [workspace, userData, ...extra.splice(0)]) await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  test('T-E-005 popping out frees the main window’s sidebar space, keeps the chat list in the Navigator and docks back from its footer', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    await expect(main.locator('[data-chat-row="c1"]')).toBeVisible()

    await test.step('pop out: the Navigator takes the chat list out of the main window', async () => {
      await main.locator('[data-nav-pop-out]').click()
      const nav = await navigatorPage(app!)
      await expect(main.locator('[data-nav-mode="docked"]')).toHaveCount(0)
      await expect(main.locator('[data-chat-row="c1"]')).toHaveCount(0)
      await expect(nav.locator('[data-chat-row="c1"]')).toBeVisible()
    })

    await test.step('Dock back in the Navigator restores the main sidebar and its chat list', async () => {
      const nav = await navigatorPage(app!)
      await dockNavigator(nav)
      await expect.poll(() => navigatorPages(app!).length).toBe(0)
      await expect(main.locator('[data-nav-mode="docked"]')).toBeVisible()
      await expect(main.locator('[data-chat-row="c1"]')).toBeVisible()
    })
  })

  test('T-E-006 pop out and dock back from the keyboard: focus lands on Dock back, then on Pop out', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)

    await test.step('Return on Pop out: focus lands on Dock back in the Navigator', async () => {
      await main.locator('[data-nav-pop-out]').focus()
      await main.keyboard.press('Enter')
      const nav = await navigatorPage(app!)
      await expect.poll(() => nav.evaluate(() => document.activeElement?.hasAttribute('data-nav-dock-back') ?? false)).toBe(true)
    })

    await test.step('Return on the Navigator’s Dock back restores focus to Pop out', async () => {
      const nav = await navigatorPage(app!)
      await dockNavigator(nav, 'keyboard')
      await expect.poll(() => navigatorPages(app!).length).toBe(0)
      await expect.poll(() => main.evaluate(() => document.activeElement?.hasAttribute('data-nav-pop-out') ?? false)).toBe(true)
    })
  })

  test('T-E-007 a chat picked in the Navigator opens in the main window', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    await main.locator('[data-nav-pop-out]').click()
    const nav = await navigatorPage(app)
    const agents = () => main.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent').length)
    const before = await agents()

    // ⌥: as a tab, so no canvas spot is asked for.
    await nav.locator('[data-chat-row="c1"]').click({ modifiers: ['Alt'] })

    await expect.poll(agents).toBe(before + 1)
  })

  test('T-E-008 ⌘K pressed in the Navigator opens the main window\'s command palette, while ⌘A in its Search field selects the text there', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    await main.locator('[data-nav-pop-out]').click()
    const nav = await navigatorPage(app)

    await test.step('⌘K opens the command palette in the main window, not in the Navigator', async () => {
      await nav.locator('[data-nav-search]').click()
      await nav.keyboard.press('ControlOrMeta+k')
      await expect(main.locator('[data-onboarding="command-palette"]')).toBeVisible()
      await expect(nav.locator('[data-onboarding="command-palette"]')).toHaveCount(0)
      await main.keyboard.press('Escape')
      await expect(main.locator('[data-onboarding="command-palette"]')).toHaveCount(0)
    })

    await test.step('⌘A in the Navigator\'s Search field selects the text there', async () => {
      await nav.locator('[data-nav-search]').fill('alpha')
      await nav.locator('[data-nav-search]').press('ControlOrMeta+KeyA')
      expect(await nav.locator('[data-nav-search]').evaluate((input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!)).toBe(5)
    })
  })

  test('T-E-009 a workspace switch in the main window shows in the Navigator, and switching back shows the first workspace again', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    const secondDir = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'navigator-e2e-b-')))
    extra.push(secondDir)
    const { home, other } = await addSecondWorkspace(main, secondDir)
    await main.locator('[data-nav-pop-out]').click()
    const nav = await navigatorPage(app)
    await expect(nav.locator('[data-chat-row="c1"]')).toBeVisible()

    await test.step('switch the main window to the second workspace', async () => {
      await main.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
      await expect(currentWorkspaceButton(nav)).toContainText('Second')
      await expect(nav.locator('[data-chat-row="g1"]')).toBeVisible()
      await expect(nav.locator('[data-chat-row="c1"]')).toHaveCount(0)
    })

    await test.step('switch back to the first workspace', async () => {
      await main.evaluate(id => window.__cateE2E!.selectWorkspace(id), home)
      await expect(nav.locator('[data-chat-row="c1"]')).toBeVisible()
      await expect(nav.locator('[data-chat-row="g1"]')).toHaveCount(0)
    })
  })

  test('T-E-010 the Navigator’s workspace list switches the main window’s workspace', {
    annotation: { type: 'requirement', description: 'REQ-005: When the user selects a row in the Navigator, the main window shall switch to that workspace.' },
  }, async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    const secondDir = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'navigator-e2e-c-')))
    extra.push(secondDir)
    const { other } = await addSecondWorkspace(main, secondDir)
    await main.locator('[data-nav-pop-out]').click()
    const nav = await navigatorPage(app)
    await expect(nav.locator('[data-chat-row="c1"]')).toBeVisible()

    await nav.getByTestId(`workspace-row-${other}`).click()

    await expect.poll(() => main.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(other)
    await expect(nav.locator('[data-chat-row="g1"]')).toBeVisible()
  })

  test('T-E-011 ⌘B pressed in the Navigator focuses its Search and leaves the docked sidebar shown', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    await main.locator('[data-nav-pop-out]').click()
    const nav = await navigatorPage(app)

    await nav.locator('[data-chat-row="c1"]').focus()
    await nav.keyboard.press('ControlOrMeta+b')

    await expect.poll(() => nav.evaluate(() => document.activeElement?.hasAttribute('data-nav-search') ?? false)).toBe(true)
    expect(await main.evaluate(() => window.__cateE2E!.sidebarState().leftHidden), 'the docked sidebar is not hidden behind the strip').toBe(false)
  })

  test('T-E-012 the same detached Navigator follows workspace windows and keeps its position and layout', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const first = launched.mainWindow
    await openWorkspace(first, workspace)
    const second = await openSecondMainWindow(app, first)
    await second.evaluate(async () => {
      const harness = window.__cateE2E!
      await harness.selectWorkspace(harness.addWorkspace('Follow target'))
    })
    await focusHiddenWindow(app, first)

    const { nav, original, secondId } = await test.step('pop out and resize the Navigator on the first workspace', async () => {
      await first.locator('[data-nav-pop-out]').click()
      const nav = await navigatorPage(app!)
      const original = await app!.evaluate(({ BrowserWindow, screen }) => {
        const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')!
        const { x, y } = screen.getPrimaryDisplay().workArea
        win.setBounds({ x: x + 40, y: y + 30, width: 1090, height: 700 })
        // X11 can apply the bounds of a hidden window without notifying its
        // hosted view. Deliver the resize before testing the Follow handoff.
        win.emit('resize')
        return { id: win.id, bounds: win.getBounds() }
      })
      await expect(nav.locator('[data-nav-layout="side"]')).toBeVisible()
      await expect(first.locator('[data-nav-mode="docked"]')).toHaveCount(0)
      await expect(second.locator('[data-nav-mode="docked"]')).toHaveCount(0)
      return { nav, original, secondId: await windowId(second) }
    })

    const followed = await test.step('focus the second workspace and update the Navigator in place', async () => {
      await focusHiddenWindow(app!, second)
      const followed = await navigatorPage(app!, nav)
      await expect(currentWorkspaceButton(followed)).toContainText('Follow target')
      await expect(followed.locator('[data-nav-layout="side"]')).toBeVisible()
      await expect.poll(() => navigatorPages(app!).length).toBe(1)
      expect(await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter(w => w.webContents.getURL() === 'about:blank#navigator')
          .map(win => ({ id: win.id, bounds: win.getBounds() })))).toEqual([original])
      return followed
    })

    await test.step('turn Follow off and return to the first workspace', async () => {
      await followed.locator('[data-nav-follow]').click()
      await expect(followed.locator('[data-nav-follow]')).toHaveAttribute('aria-checked', 'false')
      await focusHiddenWindow(app!, first)
      expect(await hostId(app!)).toBe(secondId)
      await expect(currentWorkspaceButton(followed)).toContainText('Follow target')
    })

    await test.step('close the supplying main window and keep the Navigator open', async () => {
      await app!.evaluate(({ BrowserWindow }, id) => { BrowserWindow.fromId(id)!.close() }, secondId)
      const remaining = await navigatorPage(app!, followed)
      await expect(remaining.locator('[data-chat-row="c1"]')).toBeVisible()
      expect(await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')?.id)).toBe(original.id)
    })
  })

  test('T-E-013 closing the Navigator window docks the sidebar back and saves it docked', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    await main.locator('[data-nav-pop-out]').click()
    const nav = await navigatorPage(app)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')!.close()
    })
    await expect.poll(() => nav.isClosed()).toBe(true)
    await expect(main.locator('[data-nav-mode="docked"]')).toBeVisible()
    await expect(main.locator('[data-nav-strip]')).toHaveCount(0)
    await expect.poll(async () => JSON.parse(await fs.readFile(path.join(userData, 'navigator.json'), 'utf8')).poppedOut).toBe(false)
  })

  test('T-E-014 a restart reopens it popped out', async () => {
    let launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    await openWorkspace(launched.mainWindow, workspace)
    await launched.mainWindow.locator('[data-nav-pop-out]').click()
    await navigatorPage(app)

    await quitCleanly(app)
    app = undefined
    launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp

    await navigatorPage(app)
    await expect(launched.mainWindow.locator('[data-nav-mode="docked"]')).toHaveCount(0)
  })

  test('T-E-015 a saved monitor that is gone starts it docked, and no Navigator opens', async () => {
    // Saved popped out on a monitor that isn't attached (an unknown display id).
    const file = path.join(userData, 'navigator.json')
    await fs.writeFile(file, JSON.stringify({ poppedOut: true, bounds: { x: 100, y: 100, width: 400, height: 800 }, displayId: 987654321 }))

    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    await openWorkspace(launched.mainWindow, workspace)

    await expect(launched.mainWindow.locator('[data-nav-mode="docked"]')).toBeVisible()
    await expect(launched.mainWindow.locator('[data-nav-strip]')).toHaveCount(0)
    // The launch decided to dock it: the saved state now says docked, so no Navigator opens later.
    await expect.poll(async () => JSON.parse(await fs.readFile(file, 'utf8')).poppedOut).toBe(false)
    expect(navigatorPages(app)).toHaveLength(0)
  })

  test('T-E-016 a restart reopens the Navigator at the bounds it was moved and resized to', async () => {
    let launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    await openWorkspace(launched.mainWindow, workspace)
    await launched.mainWindow.locator('[data-nav-pop-out]').click()
    await navigatorPage(app)

    // Move and resize it: the new bounds are saved.
    const wanted = await app.evaluate(({ BrowserWindow, screen }) => {
      const area = screen.getPrimaryDisplay().workArea
      const bounds = { x: area.x + 60, y: area.y + 40, width: 520, height: 640 }
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')!.setBounds(bounds)
      return bounds
    })
    await expect.poll(async () => JSON.parse(await fs.readFile(path.join(userData, 'navigator.json'), 'utf8')).bounds).toEqual(wanted)

    await quitCleanly(app)
    app = undefined
    launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp

    await navigatorPage(app)
    const reopened = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')!.getBounds())
    expect(reopened).toEqual(wanted)
  })

  test('T-E-017 Force Reload from either window restores one interactive Navigator and reloads its actual owner', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    await main.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    const owner = await windowId(main)
    const other = await openSecondMainWindow(app, main)
    await focusMainWindow(app, owner)
    await main.locator('[data-nav-pop-out]').click()
    let nav = await navigatorPage(app)
    await nav.locator('[data-nav-follow]').click()
    await expect(nav.locator('[data-nav-follow]')).toHaveAttribute('aria-checked', 'false')
    await other.evaluate(() => { document.documentElement.dataset.reloadSentinel = 'untouched' })
    await focusMainWindow(app, await windowId(other))
    expect(await hostId(app)).toBe(owner)
    const bounds = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')!.getBounds())

    for (const target of ['navigator', 'main', 'navigator'] as const) await test.step(`Force Reload with the ${target} window focused`, async () => {
      const loaded = main.waitForEvent('domcontentloaded')
      await app!.evaluate(({ BrowserWindow, Menu }, { target, owner }) => {
        const focused = target === 'main' ? BrowserWindow.fromId(owner)! :
          BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')!
        // The e2e windows are hidden: model focus without raising them on the user's desktop.
        const windows = BrowserWindow.getAllWindows()
        const original = windows.map(win => win.isFocused)
        try {
          for (const win of windows) win.isFocused = () => win.id === focused.id
          const view = Menu.getApplicationMenu()!.items.find(item => item.label === 'View')!
          view.submenu!.items.find(item => item.label === 'Force Reload')!.click()
        } finally {
          windows.forEach((win, i) => { win.isFocused = original[i] })
        }
      }, { target, owner })
      await loaded
      await expect(main.locator('[data-nav-mode="docked"]')).toHaveCount(0)
      nav = await navigatorPage(app!)
      await expect(nav.locator('[data-chat-row="c1"]')).toBeVisible()
      await expect(nav.locator('[data-nav-follow]')).toHaveAttribute('aria-checked', 'false')
      await expect(main.locator('[data-nav-mode="docked"]')).toHaveCount(0)
      expect(await other.evaluate(() => document.documentElement.dataset.reloadSentinel)).toBe('untouched')
      expect(await hostId(app!)).toBe(owner)
      expect(await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'about:blank#navigator')!.getBounds())).toEqual(bounds)
      const appearance = await nav.evaluate(() => ({
        styles: document.head.querySelectorAll('style, link[rel="stylesheet"]').length,
        background: getComputedStyle(document.querySelector('[data-nav-mode="navigator"]')!).backgroundColor,
      }))
      expect(appearance.styles).toBeGreaterThan(0)
      expect(appearance.background).not.toBe('rgb(255, 255, 255)')
    })
    const before = await main.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent').length)
    await nav.locator('[data-chat-row="c1"]').click({ modifiers: ['Alt'] })
    await expect.poll(() => main.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent').length)).toBe(before + 1)
    await dockNavigator(nav)
    await expect.poll(() => navigatorPages(app!).length).toBe(0)
    await expect(main.locator('[data-nav-mode="docked"]')).toBeVisible()
  })

  test('T-E-018 closing the last canvas while popped out keeps the same Navigator open', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    await main.locator('[data-nav-pop-out]').click()
    const nav = await navigatorPage(app)
    // An editor as a tab, so the workspace has somewhere to be without its canvas.
    await main.evaluate(() => window.__cateE2E!.createDockEditor())
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('dialog:confirmCloseCanvas')
      ipcMain.handle('dialog:confirmCloseCanvas', () => 'close')
    })

    const [canvas] = await main.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
    await main.evaluate(id => window.__cateE2E!.closePanel(id), canvas)

    await expect.poll(() => main.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas').length)).toBe(0)
    // A main window that rebuilt itself would close this Navigator page (and open a new one);
    // there is no signal for "it didn't", so give a rebuild time to show.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- "nothing rebuilt" has no signal; see above
    await main.waitForTimeout(500)
    expect(nav.isClosed()).toBe(false)
    expect(navigatorPages(app)).toHaveLength(1)
    await expect(nav.locator('[data-chat-row="c1"]')).toBeVisible()
  })
})
