// Window Top Declutter — Linux file-manager wording, reveal and shortcut hints — Phase: none (Window Top Declutter, CP1) (REQ-003, REQ-004)
// Test Plan: window-top-declutter §4.1
// Electron builds the native menu. The fixture captures it at the popup boundary
// so the tests can inspect its items and choose Reveal without opening a real folder.
import { expect, test } from '@playwright/test'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { closeApp, launchApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication | undefined
let page: Page
let workspace: string

test.beforeEach(async () => {
  workspace = await realpath(makeTestTemp('file-manager-'))
  await writeFile(join(workspace, 'notes.md'), '# Notes\n')
  const launched = await launchApp({ env: { CATE_FAKE_PLATFORM: 'linux', CATE_E2E_SHELL_OBSERVE: '1', PI_OFFLINE: '1' } })
  app = launched.electronApp
  page = launched.mainWindow
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click()
  await opened
  await page.evaluate(() => { window.__cateE2E!.setSidebarHidden('left', false); window.__cateE2E!.showNavSection('files') })
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  app = undefined
  await rm(workspace, { recursive: true, force: true })
})

type NativeItem = { label: string; accelerator: string | null }
type ShellAction = { action: string; path: string }

async function captureNativeMenu(choose?: string) {
  await app!.evaluate(({ Menu }, wanted) => {
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = popup
      const scope = globalThis as typeof globalThis & { __fileMenu?: NativeItem[] }
      scope.__fileMenu = this.items.map(({ label, accelerator }) => ({ label, accelerator }))
      const item = wanted && this.items.find(candidate => candidate.label === wanted)
      if (item) item.click(item, undefined, { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, triggeredByAccelerator: false })
      options?.callback?.()
    }
  }, choose)
}

function recordedMenu() {
  return app!.evaluate(() => (globalThis as typeof globalThis & { __fileMenu?: NativeItem[] }).__fileMenu)
}

function openFileMenu() {
  return page.locator('[data-nav-section-body="files"]').getByText('notes.md', { exact: true }).click({ button: 'right' })
}

test('T-E-003 Linux offers Open Containing Folder and reveals the selected file', async () => {
  await captureNativeMenu('Open Containing Folder')
  await openFileMenu()
  await expect.poll(recordedMenu).toContainEqual(expect.objectContaining({ label: 'Open Containing Folder' }))
  await expect.poll(() => app!.evaluate(() => (globalThis as typeof globalThis & { __cateE2EShellActions?: ShellAction[] }).__cateE2EShellActions))
    .toContainEqual(expect.objectContaining({ action: 'reveal', path: join(workspace, 'notes.md') }))
})

test('T-E-004 Linux file menu omits inactive shortcuts', {
  annotation: { type: 'requirement', description: 'REQ-013: The file menu shall omit shortcuts that do not run the selected action.' },
}, async () => {
  await test.step('Inspect the native file menu on Linux', async () => {
    await captureNativeMenu()
    await openFileMenu()
  })

  await expect.poll(recordedMenu).toStrictEqual(expect.arrayContaining([
    { label: 'Open Containing Folder', accelerator: null },
    { label: 'Copy', accelerator: null },
  ]))
  const items = (await recordedMenu())!
  expect(items.flatMap(item => item.accelerator ?? [])).not.toStrictEqual(expect.arrayContaining([expect.stringMatching(/Cmd|⌘/)]))
})
