// Workspace Files — per-workspace excluded folders/files hidden from that
// workspace's tree and search only — Phase 17 (REQ-026)
// Test Plan: settings-reorg §4.3.6
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

/** Give the selected workspace (or a new one called `name`) a folder, through the trust prompt. */
async function openFolder(page: Page, root: string, name?: string): Promise<string> {
  if (name) {
    const id = await page.evaluate(name => window.__cateE2E!.addWorkspace(name), name)
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), id)
  }
  const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), root)
  await page.getByRole('button', { name: 'Trust and open', exact: true }).click({ timeout: 10000 }).catch(() => {})
  expect(await opening).toBe(true)
  return page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
}

test('T-E-016 build/ excluded in one workspace hides it from that workspace\'s tree and search '
  + 'only, and Restore defaults shows it again', async () => {
  test.setTimeout(180_000)
  const temp = await fs.realpath(makeTestTemp('workspace-files-'))
  const alpha = path.join(temp, 'alpha'), beta = path.join(temp, 'beta')
  for (const root of [alpha, beta]) {
    await fs.mkdir(path.join(root, 'build'), { recursive: true })
    await fs.writeFile(path.join(root, 'build/output.txt'), 'buildneedle\n')
    await fs.writeFile(path.join(root, 'notes.txt'), 'notesneedle\n')
  }
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: path.join(temp, 'userData'), env: { PI_OFFLINE: '1' },
  })
  try {
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60000 })
      .toMatchObject({ phase: 'connected' })
    // Both workspaces are local, so they share the one local runtime.
    const alphaId = await openFolder(page, alpha)
    const betaId = await openFolder(page, beta, 'Beta')
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), alphaId)

    const files = page.locator('[data-nav-section-body="files"]')
    const showFiles = () => page.evaluate(() => {
      window.__cateE2E!.setSidebarHidden('left', false)
      window.__cateE2E!.showNavSection('files')
    })
    const searchHits = (workspaceId: string, query: string) => page.evaluate(
      async ({ workspaceId, query }) => (await window.electronAPI.workspaceSearch(
        workspaceId, { query, mode: 'literal' },
      )).hits.map(hit => hit.path),
      { workspaceId, query },
    )
    const openFilesSection = async () => {
      await page.evaluate(
        workspaceId => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId, section: 'files' }),
        alphaId,
      )
      await expect(page.locator('[data-section-id]')).toHaveAttribute('data-section-id', 'files')
    }
    const config = path.join(alpha, '.cooperate/workspace-config.json')
    const excluded = async () => JSON.parse(await fs.readFile(config, 'utf8').catch(() => '{}')).files?.excluded

    // Exclude build/ in Alpha only.
    await openFilesSection()
    const field = page.locator('[data-anchor="excluded-folders-and-files"] input')
    await field.fill('build'); await field.press('Enter')
    await expect.poll(excluded).toContain('build')
    await page.evaluate(() => window.__cateE2E!.closeSettings())

    await showFiles()
    await expect(files.locator(`[data-filepath="${alpha}/notes.txt"]`)).toBeVisible({ timeout: 20000 })
    await expect(files.locator(`[data-filepath="${alpha}/build"]`)).toHaveCount(0)
    await expect.poll(() => searchHits(alphaId, 'notesneedle'), { timeout: 30000 })
      .toEqual([path.join(alpha, 'notes.txt')])
    expect(await searchHits(alphaId, 'buildneedle')).toEqual([])

    // Beta keeps the built-in list, so it still shows build/.
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), betaId)
    await showFiles()
    await expect(files.locator(`[data-filepath="${beta}/build"]`)).toBeVisible({ timeout: 20000 })
    await expect.poll(() => searchHits(betaId, 'buildneedle'), { timeout: 30000 })
      .toEqual([path.join(beta, 'build/output.txt')])

    // Restore defaults in Alpha: build/ is shown and searched again.
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), alphaId)
    await openFilesSection()
    await page.getByRole('button', { name: 'Restore defaults', exact: true }).click()
    await expect.poll(excluded).not.toContain('build')
    await page.evaluate(() => window.__cateE2E!.closeSettings())
    await showFiles()
    await expect(files.locator(`[data-filepath="${alpha}/build"]`)).toBeVisible({ timeout: 20000 })
    await expect.poll(() => searchHits(alphaId, 'buildneedle'), { timeout: 30000 })
      .toEqual([path.join(alpha, 'build/output.txt')])
  } finally {
    await closeApp(app)
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
