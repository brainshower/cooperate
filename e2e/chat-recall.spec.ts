// Chat recall — archived quick chats in workspace search — Phase 25 (REQ-004, REQ-020)
// Test Plan: provenance-foundations §4.2.2
// Seed a closed quick chat and a live match in the same scratch workspace.
import { expect, test, type Page, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeApp, launchApp } from './fixtures/electron-app'
import { lines, SESSIONS_DIR, user } from '../src/runtime/workspaceSearch/chatTranscripts.test-support'

let app: ElectronApplication, page: Page, root: string

test.beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orbit-recall-')))
  mkdirSync(path.join(root, SESSIONS_DIR), { recursive: true })
  const sessionFile = path.join(root, SESSIONS_DIR, 'orbit.jsonl')
  writeFileSync(sessionFile, lines([user('Indigo moon', undefined, 'a1000001')]))
  writeFileSync(path.join(root, '.cooperate/chats.json'), JSON.stringify({ version: 1, chats: [
    { id: 'orbit', title: 'Older question', createdAt: 1, updatedAt: 2, sessionFile, quick: true, archivedAt: 3 },
    { id: 'sky', title: 'Indigo sky', createdAt: 1, updatedAt: 2 },
  ] }))
  ;({ electronApp: app, mainWindow: page } = await launchApp({ start: root, env: { PI_OFFLINE: '1' } }))
})

test.afterEach(async () => { if (app) await closeApp(app); rmSync(root, { recursive: true, force: true }) })

test('T-E-25.1.02 Include archived reveals a closed quick chat and opens its outlined message in the read-only panel', { annotation: [
  { type: 'requirement', description: 'REQ-004: When Include archived is checked, the search results shall reveal the previously excluded quick chat marked Archived.' },
  { type: 'requirement', description: 'REQ-020: When the user opens the result, the quick chat panel shall outline the matching message and show the archived bar without Restore.' },
] }, async () => {
  const overlay = page.getByTestId('workspace-search-overlay')
  const query = overlay.getByTestId('search-query')
  const old = overlay.getByTestId('search-document').filter({ hasText: 'Older question' })
  await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('Indigo'))

  await test.step('Search live chats', async () => {
    await overlay.getByTestId('search-ranked-mode').click()
    await query.press('Enter')
    await expect(overlay.getByTestId('search-document').filter({ hasText: 'Indigo sky' })).toBeVisible()
    await expect(old).toHaveCount(0)
  })

  await test.step('Include archived and open the match', async () => {
    await overlay.getByTestId('search-options').click()
    await overlay.getByTestId('search-include-archived').check()
    await query.press('Enter')
    await expect(old.getByTestId('search-headline')).toContainText('Archived')
    await old.getByTestId('search-headline').dblclick()
    const panel = page.getByTestId('quick-chat-floating')
    const message = panel.getByTestId('message-role-user')
    await expect(message).toHaveAttribute('data-jump-highlight', 'true')
    await expect(message).toHaveAttribute('data-entry-id', 'a1000001')
    await expect(message).toContainText('Indigo moon')
    await expect(panel.getByTestId('archived-bar')).toHaveText('This is an archived quick chat.')
    await expect(panel.getByTestId('archived-restore-chat')).toHaveCount(0)
    await expect(panel.getByTestId('chat-composer-input')).toHaveCount(0)
    await expect(panel).not.toContainText('Connect an AI model to start chatting.')
  })
})
