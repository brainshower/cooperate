// Open existing workspace — launch, creation handoff and joining by folder — Phase 23.4 (REQ-002, REQ-003, REQ-004)
// Test Plan: open-existing-workspace §2
// The system dialog returns a disposable folder. The server and joining copy communicate over loopback.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test as base, expect } from './fixtures/server-pair'
import { chooserProfile, historyEntry, launchCopy, seedProfile, windowWorkspaces } from './fixtures/workspace-chooser'
import { closeApp } from './fixtures/electron-app'
import { BRAND } from '../src/shared/brand'

const marker = path.join(BRAND.pinned.projectDirName, 'workspace.json')
const joinTimeout = 30_000
const host = 'cate-e2e-loopback'

function saveWorkspace(folder: string, name: string) {
  mkdirSync(path.join(folder, BRAND.pinned.projectDirName), { recursive: true })
  writeFileSync(path.join(folder, marker), JSON.stringify({ version: 1, name, color: '' }))
}

const test = base.extend<{ ordinary: boolean; local: { page: Page; folder: string } }>({
  ordinary: [false, { option: true }],
  local: async ({ ordinary }, runFixture) => {
    const profile = chooserProfile()
    const folder = profile.folder('projects')
    const history = ordinary ? [historyEntry(profile.folder('other'), 1)] : []
    if (!ordinary) saveWorkspace(folder, 'Research')
    seedProfile(profile.userDataDir, { history, trusted: [folder] })
    const { app, page } = await launchCopy(profile, 'chooser')
    try {
      await app.evaluate(({ dialog }, chosen) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof dialog.showOpenDialog
      }, folder)
      await runFixture({ page, folder })
    } finally {
      await closeApp(app)
      profile.remove()
    }
  },
})

test('T-E-23.4.90 first launch opens an unlisted local workspace and remembers it', {
  annotation: { type: 'requirement', description: 'REQ-002: When an existing local folder is chosen on first launch, the app shall open its saved workspace and record it in history.' },
}, async ({ local: { page, folder } }) => {
  await test.step('Choose the folder through the system dialog', async () => {
    await page.getByTestId('workspace-chooser-existing').click()
    await page.getByTestId('chooser-choose').click()
    await expect(page.getByTestId('chooser-folder')).toHaveText(folder)
  })

  await page.getByTestId('chooser-create').click()
  await expect(page.getByTestId('workspace-header-toggle')).toContainText('Research')
  await expect.poll(() => windowWorkspaces(page)).toStrictEqual({ roots: [folder], shown: folder })
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.chooserData()).history.map(row => row.rootPath))).toContain(folder)
})

test.describe('With prior history', () => {
  test.use({ ordinary: true })

  test('T-E-23.4.91 an ordinary folder becomes a workspace only after explicit confirmation', {
    annotation: { type: 'requirement', description: 'REQ-004: When the user switches from opening to creating, the app shall wait for confirmation before creating in the selected folder.' },
  }, async ({ local: { page, folder } }) => {
    await test.step('Choose a folder without a saved workspace', async () => {
      await page.getByTestId('workspace-chooser-existing').click()
      await page.getByTestId('chooser-choose').click()
      await page.getByTestId('chooser-create-here').click()
      await expect(page.getByTestId('workspace-chooser-new-step')).toBeVisible()
      await expect(page.getByTestId('chooser-folder')).toHaveText(folder)
      expect(existsSync(path.join(folder, marker))).toBe(false)
    })

    await page.getByTestId('chooser-create').click()
    await expect(page.getByTestId('workspace-header-toggle')).toContainText('projects')
    expect(existsSync(path.join(folder, marker))).toBe(true)
  })
})

test('T-E-23.4.92 mid-session opening joins an unlisted workspace on the selected server', {
  annotation: { type: 'requirement', description: 'REQ-003: When an unlisted server workspace is chosen mid-session, the app shall join it with its saved name intact and remember the server folder.' },
}, async ({ serverPair: { server, joining } }) => {
  // Arrange a saved server and a folder absent from both histories.
  const { page } = joining
  const folder = path.join(server.home, 'field-notes')
  saveWorkspace(folder, 'Field notes')
  const serverId = readFileSync(path.join(server.serveRoot, 'server-id'), 'utf8').trim()
  writeFileSync(path.join(joining.userData, 'server-records.json'), JSON.stringify({
    converted: true,
    records: [{ id: 'srv-e2e', serverId, user: 'e2e', addresses: [{ host }], signIn: {}, runtimeIds: [] }],
  }))

  await test.step('Open the chooser and browse the saved server', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await page.getByTestId('workspace-chooser-existing').click()
    await page.getByTestId('chooser-where').click()
    await page.getByTestId('chooser-where-item').filter({ hasText: host }).click()
    await page.getByTestId('chooser-choose').click()
    await page.getByTestId('server-folder-row').filter({ hasText: 'field-notes' }).click()
    await page.getByTestId('server-folder-choose').click()
    await expect(page.getByTestId('chooser-folder')).toHaveText(folder)
  })

  const opened = await test.step('Open it in a window of its own and trust it', async () => {
    const window = joining.app.waitForEvent('window', { predicate: candidate => candidate.url().includes('type=main'), timeout: joinTimeout })
    await page.getByTestId('chooser-create').click()
    const next = await window
    await next.getByTestId('workspace-trust-open').click()
    return next
  })
  await expect(opened.getByTestId('workspace-header-toggle')).toContainText('Field notes', { timeout: joinTimeout })
  await expect(page.getByTestId('workspace-header-toggle')).not.toContainText('Field notes')
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.chooserData()).history
    .filter(row => row.connection?.kind === 'server').map(row => row.connection?.serverFolder ?? row.connection?.remotePath)), { timeout: joinTimeout }).toContain(folder)
  expect(JSON.parse(readFileSync(path.join(folder, marker), 'utf8')).name).toBe('Field notes')
})
