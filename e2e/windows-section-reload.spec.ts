// Windows section — Reload in a row's right-click menu — Phase: none, a smaller feature
// NO-TRACE: requested directly (Matt, 2026-11-30); no requirement covers it. Which windows offer Reload, and the
// unsaved-work questions, are proven in src/renderer/panels/panelReload.test.tsx and sidebarPanelMenu.test.ts.
// One app (extension fixture). The extension is written to fail on its first load and work on the next, so only
// a reload brings it up. Native menus are answered by fixtures/nativeMenu.ts.
import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  cateJson, extensionPanels, extensionsText as en, frame, installFromTerminal, launchExtensionFixture, newPanel, writeFixtureExtension, type ExtensionFixture,
} from './fixtures/extensions'
import { answerNativeMenus, menuIds, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { nodeOf } from './fixtures/artifact'

let f: ExtensionFixture

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await answerNativeMenus(f.app)
})

test.afterEach(async () => { await f?.close() })

/** The first failure is loaded again by the app itself (window-loading-status.spec.ts); the second is shown. */
const WORKS_ON_THIRD_LOAD = `
const cate = window.cooperate
const load = Number(localStorage.getItem("loads") ?? 0) + 1
localStorage.setItem("loads", String(load))
if (load < 3) throw new Error("The first two loads fail")
document.getElementById("root").textContent = "Third load"
cate.panel.ready()
`

test('AUX-windows-section-reload Reload on an extension\'s row in the Windows section loads an extension that didn\'t load, in place; a terminal\'s row has no Reload', async () => {
  test.setTimeout(180_000)
  let panel = ''
  const row = (name: string) => f.page.locator('[data-workspace-contents]').getByRole('button')
    .filter({ has: f.page.getByText(name, { exact: true }) })
  const broken = () => frame(f.page, panel).locator('[data-extension-state="broken"]')

  await test.step('an extension opens and doesn\'t load', async () => {
    const folder = writeFixtureExtension(f.home, 'broken-fixture')
    writeFileSync(path.join(folder, 'main.jsx'), WORKS_ON_THIRD_LOAD)
    await installFromTerminal(f, folder)
    const before = await extensionPanels(f.page)
    await cateJson(f, f.terminal, 'data', 'new', 'broken-fixture', 'Thing')
    panel = await newPanel(f.page, before)
    await expect(broken()).toBeVisible({ timeout: 40_000 })
    await expect(broken()).toContainText(en.states.broken.title)
  })

  const placed = await nodeOf(f.page, panel)

  await test.step('a terminal\'s row offers no Reload', async () => {
    await f.page.getByRole('button', { name: 'Windows', exact: true }).click()
    await row('Claude Code').click({ button: 'right' })
    await expect.poll(async () => (await menusShown(f.app)).length).toBe(1)
    expect(menuIds((await menusShown(f.app))[0])).not.toContain('reload')
  })

  await test.step('the user right-clicks the extension\'s row and picks Reload', async () => {
    await pickNextMenuItem(f.app, 'reload')
    await row('Thing').click({ button: 'right' })
    await expect.poll(async () => (await menusShown(f.app)).length).toBe(2)
    expect(menuIds((await menusShown(f.app))[1])).toEqual(['show', 'reload', 'rename', 'move-window', 'close'])
  })

  await expect(broken()).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(() => frame(f.page, panel).locator('webview').evaluate(
    view => (view as HTMLElement & { executeJavaScript(code: string): Promise<string> }).executeJavaScript('document.getElementById("root").textContent')).catch(() => null), { timeout: 30_000 }).toBe('Third load')
  // The same window, in the same place.
  expect(await nodeOf(f.page, panel)).toEqual(placed)
})
