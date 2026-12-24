// Agent chat sign-in — a chat whose provider sign-in has expired still shows its conversation; only the sign-in banner with Reconnect and the disabled composer warn — Phase 17 (REQ-031)
// Test Plan: settings-reorg §4.4.2
// Shipped as a fix in 75053703 (the window had replaced the whole chat with "Connect a provider" when a sign-in expired).
// One app per test. The sign-in state is arranged in main (auth:status connected,
// auth:verify needsReauth) and the chat's history is seeded through the harness
// (seedCateAgentChat), so no model runs.
import { expect, test, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { focusPanel } from './fixtures/context-app'
import { bringNodeIntoView, closeApp, launchApp } from './fixtures/electron-app'
import type { CodingMessage } from '../src/agent/renderer/codingStore'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication, page: Page, workspace: string, userData: string

/** The seeded chat's provider is connected, but its sign-in was refused. */
async function signInExpired(): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('auth:status')
    ipcMain.handle('auth:status', () => [{ id: 'scroll-fixture', connected: true }])
    ipcMain.removeHandler('auth:verify')
    ipcMain.handle('auth:verify', () => ({ id: 'scroll-fixture', health: 'needsReauth' }))
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  })
}

test.beforeEach(async () => {
  userData = makeTestTemp('signed-out-user-')
  workspace = realpathSync(makeTestTemp('signed-out-workspace-'))
  const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  app = launched.electronApp; page = launched.mainWindow
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
  await signInExpired()
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  for (const folder of [workspace, userData]) if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('T-E-029 a chat whose sign-in has expired shows its history, and only the sign-in banner and the disabled composer warn', async () => {
  const messages: CodingMessage[] = [
    { type: 'user', id: 'u', text: 'Research how Jev is used outside coding' },
    { type: 'assistant', id: 'a', text: 'Here is what I found so far.', streaming: false },
  ]
  const seeded = await page.evaluate(messages => window.__cateE2E!.seedCateAgentChat({ x: 300, y: 180 }, messages, { provider: 'scroll-fixture', model: 'fixture' }), messages)
  await bringNodeIntoView(page, seeded.nodeId, { x: 320, y: 160 }); await focusPanel(page, seeded.panelId)
  const panel = page.locator(`[data-panel-host="${seeded.panelId}"]`)
  await expect(panel.getByText('Research how Jev is used outside coding')).toBeVisible()
  await expect(panel.getByText('Here is what I found so far.')).toBeVisible()
  await expect(panel.getByText(/sign-in has expired\. Reconnect to keep using the agent\./)).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Reconnect', exact: true })).toBeVisible()
  // The composer is the window's only textarea; it has no accessible name.
  await expect(panel.locator('textarea').first()).toBeDisabled()
  await panel.screenshot({ path: test.info().outputPath('chat-signed-out.png') })
})
