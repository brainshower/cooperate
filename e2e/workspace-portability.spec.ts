// Workspace portability — existing folder upgrade — Phase workspace-portability (REQ-010, REQ-013)
// Test Plan: workspace-portability §2
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { simpleGit } from 'simple-git'
import { CATE_GITIGNORE_CONTENT } from '../src/main/projectStateGitignore'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test as base, expect } from './fixtures/server-pair'
import { chooserProfile, launchCopy, seedProfile, windowWorkspaces } from './fixtures/workspace-chooser'
import { closeApp } from './fixtures/electron-app'
import { BRAND } from '../src/shared/brand'

const marker = path.join(BRAND.pinned.projectDirName, 'workspace.json')


function saveWorkspace(folder: string, name: string) {
  mkdirSync(path.join(folder, BRAND.pinned.projectDirName), { recursive: true })
  writeFileSync(path.join(folder, marker), JSON.stringify({ version: 1, name, color: '' }))
}

const test = base.extend<{ legacyGit: boolean; local: { page: Page; folder: string } }>({
  legacyGit: [false, { option: true }],
  local: async ({ legacyGit }, runFixture) => {
    const profile = chooserProfile()
    const folder = profile.folder('projects')
    saveWorkspace(folder, 'Research')
    if (legacyGit) {
      await simpleGit(profile.workDir).init()
      writeFileSync(path.join(profile.workDir, '.gitignore'), 'local-only\n')
      writeFileSync(path.join(folder, BRAND.pinned.projectDirName, '.gitignore'), CATE_GITIGNORE_CONTENT)
    }
    seedProfile(profile.userDataDir, { trusted: [folder] })
    const { app, page } = await launchCopy(profile, 'chooser')
    try {
      await app.evaluate(({ dialog }, chosen) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof dialog.showOpenDialog
      }, folder)
      if (legacyGit) await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      })
      await runFixture({ page, folder })
    } finally {
      await closeApp(app)
      profile.remove()
    }
  },
})

test('T-E-901 opening an existing workspace upgrades it without losing its name', {
  annotation: { type: 'requirement', description: 'REQ-010: When a trusted legacy folder opens, the app shall upgrade it while preserving its name.' },
}, async ({ local: { page, folder } }) => {
  await test.step('Choose the folder through the system dialog', async () => {
    await page.getByTestId('workspace-chooser-existing').click()
    await page.getByTestId('chooser-choose').click()
    await expect(page.getByTestId('chooser-folder')).toHaveText(folder)
  })

  await page.getByTestId('chooser-create').click()
  await expect(page.getByTestId('workspace-header-toggle')).toContainText('Research')
  await expect.poll(() => windowWorkspaces(page)).toStrictEqual({ roots: [folder], shown: folder })
  const format = path.join(folder, BRAND.pinned.projectDirName, 'format.json')
  await expect.poll(() => existsSync(format) ? JSON.parse(readFileSync(format, 'utf8')).formatVersion : undefined).toBe(2)
})

test('T-E-902 opening a legacy workspace reports the upgrade without a blocking dialog', {
  annotation: { type: 'requirement', description: 'REQ-010: When an upgrade succeeds, the app shall show a nonblocking format notice.' },
}, async ({ local: { page } }) => {
  await page.getByTestId('workspace-chooser-existing').click()
  await page.getByTestId('chooser-choose').click()
  await page.getByTestId('chooser-create').click()
  await expect(page.getByTestId('transient-notice')).toContainText('format 2')
})

test.describe('Nested repository', () => {
  test.use({ legacyGit: true })

  test('T-E-903 adopting portable rules only changes the nested workspace policy', {
    annotation: { type: 'requirement', description: 'REQ-013: When the owner adopts portable defaults, the app shall preserve parent Git rules.' },
  }, async ({ local: { page, folder } }) => {
    await page.getByTestId('workspace-chooser-existing').click()
    await page.getByTestId('chooser-choose').click()
    await page.getByTestId('chooser-create').click()
    await expect(page.getByTestId('workspace-header-toggle')).toContainText('Research')
    await expect.poll(() => readFileSync(path.join(folder, BRAND.pinned.projectDirName, '.gitignore'), 'utf8')).toContain('!/chats.json')
    expect(readFileSync(path.join(folder, '..', '.gitignore'), 'utf8')).toBe('local-only\n')
  })
})

test('T-E-904 a partial transfer names missing resources and keeps the workspace usable', {
  annotation: { type: 'requirement', description: 'REQ-001: When a managed file is missing, the chooser shall identify it without blocking the layout.' },
}, async ({ local: { page, folder } }) => {
  writeFileSync(path.join(folder, marker), JSON.stringify({ version: 1, name: 'Research', color: '', panels: { t: { type: 'terminal', workingDirectory: 'absent-folder' } } }))
  await page.getByTestId('workspace-chooser-existing').click()
  await page.getByTestId('chooser-choose').click()
  await expect(page.getByTestId('chooser-folder')).toHaveText(folder)
  await page.getByTestId('chooser-create').click()
  await expect(page.getByTestId('workspace-header-toggle')).toContainText('Research')
  await expect(page.getByTestId('transient-notice')).toContainText('absent-folder')
})
