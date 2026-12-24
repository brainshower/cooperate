// Page reads — opening a page title hit at the tool call — Phase 25 (REQ-010)
// Test Plan: provenance-foundations §4.3.4
// One scripted browser tool result in a scratch workspace.
import { expect, test, type Page, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeApp, launchApp } from './fixtures/electron-app'
import { lines, SESSIONS_DIR, user, pageRead } from '../src/runtime/workspaceSearch/chatTranscripts.test-support'

let app: ElectronApplication, page: Page, root: string

test.beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orbit-recall-')))
  mkdirSync(path.join(root, SESSIONS_DIR), { recursive: true })
  const sessionFile = path.join(root, SESSIONS_DIR, 'orbit.jsonl')
  writeFileSync(sessionFile, lines([user('Which page?'), ...pageRead('browser_read')]))
  writeFileSync(path.join(root, '.cooperate/chats.json'), JSON.stringify({ version: 1, chats: [
    { id: 'orbit', title: 'Moon research', createdAt: 1, updatedAt: 2, sessionFile },
  ] }))
  ;({ electronApp: app, mainWindow: page } = await launchApp({ start: root, env: { PI_OFFLINE: '1' } }))
})

test.afterEach(async () => { if (app) await closeApp(app); rmSync(root, { recursive: true, force: true }) })

test('T-E-25.1.05 searching a page title opens the outlined browser read', async () => {
  await page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const overlay = page.getByTestId('workspace-search-overlay')
  await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('Berylmoon'))
  await overlay.getByRole('button', { name: 'Ranked mode' }).click()
  await overlay.locator('[data-search-query]').press('Enter')
  const hit = overlay.getByTestId('search-document').filter({ hasText: 'Moon research' })
  await expect(hit.getByText(/Page read/)).toBeVisible()
  await hit.getByText('Moon research').dblclick()
  await expect(page.locator('[data-entry-id="result1"][data-tool-call-id="mooncall"][data-jump-highlight]')).toBeVisible()
})
