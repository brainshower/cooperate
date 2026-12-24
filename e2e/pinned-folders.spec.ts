// Pinned Folders — pinned folders on top of Files, the workspace tree below — Phase: none (smaller feature), Pinned Folders phase 1 (REQ-001, REQ-002, REQ-003, REQ-004, REQ-006, REQ-010, REQ-011, REQ-017)
// Test Plan: pinned-folders §8.2
// One app per test on its own profile and workspace, closed in afterEach. Native right-click
// menus are answered through main's menu handler (fixtures/nativeMenu). A restart quits cleanly
// (quit questions answered, exit code 0) and relaunches on the same profile. The Navigator is the
// sidebar popped out into its own window (drawn by the main window). Dropping real OS files can't
// be driven from Playwright, so T-E-004 drops files dragged from the tree itself (the app's own
// drag payload); OS imports onto a pin are covered by FileExplorer.pins.test.tsx (T-U-007).
import { test, expect, type Page, type Locator } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { dockNavigator } from './fixtures/navigator-app'
import { answerNativeMenus, pickNextMenuItem } from './fixtures/nativeMenu'
import { makeTestTemp } from '../src/test/testTempFolder'

const env = { PI_OFFLINE: '1' }

async function seedWorkspace(root: string): Promise<void> {
  for (const dir of ['docs/development/features/pins', 'docs/research', 'src/renderer/sidebar']) {
    await fs.mkdir(path.join(root, dir), { recursive: true })
  }
  await fs.writeFile(path.join(root, 'docs/development/features/pins/spec.md'), '# Spec\n')
  await fs.writeFile(path.join(root, 'docs/development/features/plan.md'), '# Plan\n')
  await fs.writeFile(path.join(root, 'docs/research/notes.md'), '# Notes\n')
  await fs.writeFile(path.join(root, 'src/renderer/sidebar/tree.ts'), 'export {}\n')
  await fs.writeFile(path.join(root, 'README.md'), '# Readme\n')
  // Leave the app's own folder out of the tree so the rows are only the seeded ones.
  await fs.mkdir(path.join(root, '.cooperate'), { recursive: true })
  await fs.writeFile(path.join(root, '.cooperate/workspace-config.json'), JSON.stringify({ version: 1, files: { excluded: ['.cooperate'] } }))
}

async function openWorkspace(page: Page, workspace: string): Promise<void> {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

async function showFiles(page: Page): Promise<Locator> {
  return test.step('show the Files section', async () => {
    await page.evaluate(() => {
      window.__cateE2E!.setSidebarHidden('left', false)
      window.__cateE2E!.openSidebarView('explorer')
    })
    const files = page.locator('[data-nav-section-body="files"]')
    await expect(files).toBeVisible()
    return files
  }, { box: true })
}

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

// Contract attributes of the Files tree (FileExplorer.tsx): a pin's top row, a pin's tree, the
// workspace tree's top row and the scrolling list.
const row = (scope: Locator, file: string) => scope.locator(`[data-filepath="${file}"]`).first()
const pinRow = (scope: Locator | Page, rel: string) => scope.locator(`[data-explorer-pin="${rel}"]`)
const pinTree = (scope: Locator, file: string) => scope.locator(`[data-file-tree="${file}"]`)
const shownPinNames = (scope: Locator | Page) => scope.locator('[data-explorer-pin]').evaluateAll(rows => rows.map(r => r.getAttribute('data-explorer-pin')))

async function pinFromMenu(app: ElectronApplication, folder: Locator): Promise<void> {
  await test.step('right-click the folder and choose Pin Folder', async () => {
    await pickNextMenuItem(app, 'pin')
    await folder.click({ button: 'right' })
  }, { box: true })
}

test.describe('Pinned Folders', () => {
  let app: ElectronApplication | undefined
  let workspace = ''
  let userData = ''

  test.beforeEach(async () => {
    workspace = await fs.realpath(makeTestTemp('pins-e2e-'))
    userData = makeTestTemp('pins-userdata-')
    await seedWorkspace(workspace)
  })

  test.afterEach(async () => {
    // The app writes into its folders until it closes.
    if (app) await closeApp(app)
    app = undefined
    for (const folder of [workspace, userData]) await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  test('T-E-001 pinned folders come first, open, with the workspace closed below them, and come back the same after a restart', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    await openWorkspace(launched.mainWindow, workspace)
    const files = await showFiles(launched.mainWindow)
    await answerNativeMenus(app)

    await test.step('open folders down to the feature folder and pin it, then pin the folder inside it', async () => {
      await row(files, `${workspace}/docs`).click()
      await row(files, `${workspace}/docs/development`).click()
      await pinFromMenu(app!, row(files, `${workspace}/docs/development/features`))
      await expect(pinRow(files, 'docs/development/features')).toBeVisible()
      await pinFromMenu(app!, row(pinTree(files, `${workspace}/docs/development/features`), `${workspace}/docs/development/features/pins`))
    })

    await test.step('both pins are on top in pin order, open, and the workspace tree is closed below them', async () => {
      await expect.poll(() => shownPinNames(files)).toEqual(['docs/development/features', 'docs/development/features/pins'])
      await expect(pinRow(files, 'docs/development/features')).toHaveAttribute('aria-expanded', 'true')
      await expect(row(pinTree(files, `${workspace}/docs/development/features/pins`), `${workspace}/docs/development/features/pins/spec.md`)).toBeVisible()
      const workspaceRow = files.locator('[data-explorer-root]')
      await expect(workspaceRow).toHaveAttribute('aria-expanded', 'false')
      await expect(files.locator('[data-explorer-list] [data-explorer-workspace-tree] [data-explorer-root]')).toBeVisible()
    })

    await quitCleanly(app)
    app = undefined

    await test.step('after a restart, the same pins, open folders and closed workspace tree come back', async () => {
      const again = await launchApp({ userDataDir: userData, env })
      app = again.electronApp
      await openWorkspace(again.mainWindow, workspace)
      const reopened = await showFiles(again.mainWindow)
      await expect.poll(() => shownPinNames(reopened)).toEqual(['docs/development/features', 'docs/development/features/pins'])
      await expect(row(pinTree(reopened, `${workspace}/docs/development/features`), `${workspace}/docs/development/features/plan.md`)).toBeVisible()
      await expect(row(pinTree(reopened, `${workspace}/docs/development/features/pins`), `${workspace}/docs/development/features/pins/spec.md`)).toBeVisible()
      await expect(reopened.locator('[data-explorer-root]')).toHaveAttribute('aria-expanded', 'false')
    })
  })

  test('T-E-002 the pin button shows and hides pins in place, and with every pin hidden Files is laid out as before', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    const files = await showFiles(page)
    await answerNativeMenus(app)
    await row(files, `${workspace}/docs`).click()
    await pinFromMenu(app, row(files, `${workspace}/docs/research`))
    // The first pin closed the workspace tree; open it again to reach src.
    await files.locator('[data-explorer-root] button').click()
    await row(files, `${workspace}/src`).click()
    await row(files, `${workspace}/src/renderer`).click()
    await pinFromMenu(app, row(files, `${workspace}/src/renderer/sidebar`))
    await expect.poll(() => shownPinNames(files)).toEqual(['docs/research', 'src/renderer/sidebar'])

    const section = page.locator('[data-nav-section="files"]')
    const pinButton = async () => { await section.hover(); return section.getByRole('button', { name: 'Pinned Folders', exact: true }) }
    const checklist = page.getByRole('menu', { name: 'Pinned folders' })

    await test.step('the pin button lists both pins, checked, with the folder each is in', async () => {
      await (await pinButton()).click()
      await expect(checklist.getByRole('menuitemcheckbox')).toHaveCount(2)
      await expect(checklist.getByRole('menuitemcheckbox', { name: /research/ })).toHaveAttribute('aria-checked', 'true')
      await expect(checklist.getByRole('menuitemcheckbox', { name: /sidebar/ })).toContainText('src/renderer')
    })

    await test.step('unchecking a pin hides it; checking it brings it back in its place', async () => {
      await checklist.getByRole('menuitemcheckbox', { name: /research/ }).click()
      await expect.poll(() => shownPinNames(files)).toEqual(['src/renderer/sidebar'])
      await checklist.getByRole('menuitemcheckbox', { name: /research/ }).click()
      await expect.poll(() => shownPinNames(files)).toEqual(['docs/research', 'src/renderer/sidebar'])
    })

    await test.step('with every pin hidden, the workspace row sits above the list again', async () => {
      await checklist.getByRole('menuitemcheckbox', { name: /research/ }).click()
      await checklist.getByRole('menuitemcheckbox', { name: /sidebar/ }).click()
      await expect(files.locator('[data-explorer-pin]')).toHaveCount(0)
      await expect(files.locator('[data-explorer-root]')).toBeVisible()
      await expect(files.locator('[data-explorer-list] [data-explorer-root]')).toHaveCount(0)
      // The pins are still there to show again.
      await expect(checklist.getByRole('menuitemcheckbox')).toHaveCount(2)
    })
  })

  test('T-E-003 the Navigator window and a window without a canvas show the same pins as the sidebar', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const main = launched.mainWindow
    await openWorkspace(main, workspace)
    const files = await showFiles(main)
    await answerNativeMenus(app)
    await row(files, `${workspace}/docs`).click()
    await pinFromMenu(app, row(files, `${workspace}/docs/research`))
    await expect.poll(() => shownPinNames(files)).toEqual(['docs/research'])

    await test.step('popped out, the Navigator shows the pin; hiding it there hides it in the sidebar after docking back', async () => {
      await main.locator('[data-nav-pop-out]').click()
      await expect.poll(() => app!.windows().filter(p => !p.isClosed() && p.url() === 'about:blank').length).toBe(1)
      const nav = app!.windows().find(p => !p.isClosed() && p.url() === 'about:blank')!
      await expect(nav.locator('[data-nav-mode="navigator"]')).toBeVisible()
      await expect(pinRow(nav, 'docs/research')).toBeVisible()
      await pickNextMenuItem(app!, 'hide-pin')
      await pinRow(nav, 'docs/research').click({ button: 'right' })
      await expect(pinRow(nav, 'docs/research')).toHaveCount(0)
      await dockNavigator(nav)
      await expect(main.locator('[data-nav-mode="docked"]')).toBeVisible()
      await expect(pinRow(main, 'docs/research')).toHaveCount(0)
    })

    await test.step('with the canvas closed (tabs only), Files still pins and shows folders', async () => {
      await app!.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
      // A window keeps its canvas until another tab is open in it: open an editor tab first.
      await main.evaluate(() => window.__cateE2E!.createDockEditor('center'))
      const canvases = await main.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
      await main.evaluate(ids => { for (const id of ids) window.__cateE2E!.closePanel(id) }, canvases)
      await expect.poll(() => main.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      const tabsOnly = await showFiles(main)
      await tabsOnly.locator('[data-explorer-root] button').click()
      await row(tabsOnly, `${workspace}/src`).click()
      await pinFromMenu(app!, row(tabsOnly, `${workspace}/src/renderer`))
      await expect.poll(() => shownPinNames(tabsOnly)).toEqual(['src/renderer'])
      await expect(row(pinTree(tabsOnly, `${workspace}/src/renderer`), `${workspace}/src/renderer/sidebar`)).toBeVisible()
    })
  })

  test('T-E-004 a file dropped on a pin moves into that folder; dropped below the trees, into the workspace folder', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    const files = await showFiles(page)
    await answerNativeMenus(app)
    await row(files, `${workspace}/docs`).click()
    await pinFromMenu(app, row(files, `${workspace}/docs/research`))
    await expect(pinRow(files, 'docs/research')).toBeVisible()

    /** Drops a file dragged from the tree (the app's own drag payload) onto `target`. */
    const dropFile = async (file: string, target: Locator) => {
      const data = await page.evaluateHandle(source => {
        const transfer = new DataTransfer()
        transfer.setData('application/cate-file', source)
        return transfer
      }, file)
      await target.dispatchEvent('dragover', { dataTransfer: data })
      await target.dispatchEvent('drop', { dataTransfer: data })
    }

    await test.step('README.md dropped on the pin moves into docs/research', async () => {
      await dropFile(`${workspace}/README.md`, pinRow(files, 'docs/research'))
      await expect.poll(() => fs.access(path.join(workspace, 'docs/research/README.md')).then(() => true, () => false)).toBe(true)
      await expect(row(pinTree(files, `${workspace}/docs/research`), `${workspace}/docs/research/README.md`)).toBeVisible()
    })

    await test.step('the same file dropped on the empty area below the trees moves back to the workspace folder', async () => {
      await dropFile(`${workspace}/docs/research/README.md`, files.locator('[data-explorer-list]'))
      await expect.poll(() => fs.access(path.join(workspace, 'README.md')).then(() => true, () => false)).toBe(true)
    })
  })
})
