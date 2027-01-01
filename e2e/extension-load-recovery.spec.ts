// Extensions — a page that is late, and Reload on the page that says an extension didn't load — Phase: none, a smaller feature
// NO-TRACE: requested directly (Matt, 2026-12-01); no Test Plan case covers it. What the state shows in each case, and
// the artifact's Reload, are proven in src/renderer/extensions/ExtensionStates.test.tsx and src/renderer/artifacts/ArtifactViewer.test.tsx.
// One app per test (extension fixture). The extensions: one ready only after the 15-second bound, one that fails on its
// first two loads and works on the next, and one whose item can't be read at first when its window is restored.
import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  cateJson, extensionPanels, extensionsText as en, frame, installFromTerminal, launchExtensionFixture, newPanel, writeFixtureExtension, type ExtensionFixture,
} from './fixtures/extensions'
import { focusPanel } from './fixtures/faux-pi'

let f: ExtensionFixture

test.beforeEach(async () => { f = await launchExtensionFixture() })

test.afterEach(async () => { await f?.close() })

const READY_LATE = `
setTimeout(() => {
  document.getElementById("root").textContent = "Here at last"
  window.cooperate.panel.ready()
}, 20_000)
`
/** The first failure is loaded again by the app itself (window-loading-status.spec.ts); the second is shown. */
const WORKS_ON_THIRD_LOAD = `
const cate = window.cooperate
const load = Number(localStorage.getItem("loads") ?? 0) + 1
localStorage.setItem("loads", String(load))
if (load < 3) throw new Error("The first two loads fail")
document.getElementById("root").textContent = "Third load"
cate.panel.ready()
`

const WORKS = `
document.getElementById("root").textContent = "Here"
window.cooperate.panel.ready()
`

const broken = (panel: string) => frame(f.page, panel).locator('[data-extension-state="broken"]')
const pageText = (panel: string) => frame(f.page, panel).locator('webview').evaluate(
  view => (view as HTMLElement & { executeJavaScript(code: string): Promise<string> }).executeJavaScript('document.getElementById("root").textContent')).catch(() => null)

async function openExtension(main: string): Promise<string> {
  const folder = writeFixtureExtension(f.home, 'broken-fixture')
  writeFileSync(path.join(folder, 'main.jsx'), main)
  await installFromTerminal(f, folder)
  const before = await extensionPanels(f.page)
  await cateJson(f, f.terminal, 'data', 'new', 'broken-fixture', 'Thing')
  return newPanel(f.page, before)
}

test('AUX-extension-load-recovery-1 an extension that is ready after 15 seconds shows that it didn\'t load, then shows its page by itself', async () => {
  test.setTimeout(180_000)
  const panel = await openExtension(READY_LATE)
  await expect(broken(panel)).toBeVisible({ timeout: 40_000 })
  await expect(broken(panel)).toContainText(en.states.broken.title)
  await expect(broken(panel)).toHaveCount(0, { timeout: 30_000 })
  expect(await pageText(panel)).toBe('Here at last')
})

test('AUX-extension-load-recovery-2 Reload on the page that says an extension didn\'t load loads it again', async () => {
  test.setTimeout(180_000)
  const panel = await openExtension(WORKS_ON_THIRD_LOAD)
  await expect(broken(panel)).toBeVisible({ timeout: 40_000 })
  await focusPanel(f, panel)
  await broken(panel).getByRole('button', { name: en.states.broken.reload, exact: true }).click()
  await expect(broken(panel)).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(() => pageText(panel), { timeout: 30_000 }).toBe('Third load')
})

test('AUX-extension-load-recovery-3 an extension restored while its item can\'t be read yet shows its page once it can', async () => {
  test.setTimeout(180_000)
  const panel = await openExtension(WORKS)
  await expect.poll(() => pageText(panel), { timeout: 30_000 }).toBe('Here')
  // As at launch, before the workspace has its folder: the first reads fail.
  await f.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const read = handlers.get('extension:item')!
    const failUntil = Date.now() + 4_000
    ipcMain.removeHandler('extension:item')
    ipcMain.handle('extension:item', (...args) => { if (Date.now() < failUntil) throw new Error('This workspace has no folder'); return read(...args) })
  })
  await f.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  await expect(frame(f.page, panel)).toHaveAttribute('data-extension-mode', 'pending')
  await expect(frame(f.page, panel)).toHaveAttribute('data-extension-mode', 'content', { timeout: 15_000 })
  await expect.poll(() => pageText(panel), { timeout: 30_000 }).toBe('Here')
})
