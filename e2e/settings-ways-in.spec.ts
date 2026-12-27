// Ways into Settings from notices and the workspace sidebar — Phase 17 (REQ-004, REQ-030, REQ-031)
// Test Plan: settings-reorg §4.4
// Entries are driven through real gestures — a workspace name’s right-click menu item and notice buttons — from hidden windows.
import { expect } from '@playwright/test'
import { test } from './fixtures/workspace-navigation-app'
import fs from 'node:fs/promises'
import path from 'node:path'
import {launchApp,closeApp,seedTerminal} from './fixtures/electron-app'
import {readyTerminal} from './fixtures/workspace-cli-terminal'
import { openInNewWindow } from './fixtures/workspace-switch'
import { makeTestTemp } from '../src/test/testTempFolder'

test('T-E-018 the workspace menu configures its own window\'s workspace while another is open', {
  annotation: { type: 'requirement', description: 'REQ-030: When the user chooses configuration from a workspace’s menu, settings shall open for that workspace.' },
}, async ({ navigationApp: { app, page, profile } }) => {
  const current = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const other = await openInNewWindow(app, page, profile.folder('Other settings workspace'))
  await expect(other.getByTestId('workspace-header-toggle')).toContainText('Other settings workspace')
  await page.getByTestId('workspace-header-toggle').click({ button: 'right' })
  await page.getByTestId('workspace-action-configuration').click()
  const settings = page.getByRole('dialog')
  await expect(settings).toContainText('Workspace Configuration:')
  await expect(settings).not.toContainText('Other settings workspace')
  await expect(page.getByTestId('workspace-actions')).toHaveCount(0)
  expect(await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(current)
})

test('T-E-019 the terminal status link and a chat\'s E-6 notice land on their highlighted '
  + 'Settings groups', async () => {
  test.setTimeout(180_000)
  const temp = await fs.realpath(makeTestTemp('ways-in-'))
  const root = path.join(temp, 'project'), bin = path.join(temp, 'bin')
  await fs.mkdir(root); await fs.mkdir(bin)
  // A stand-in `claude` process: the activity scan names it by its executable's name.
  const claude = path.join(bin, 'claude')
  await fs.symlink('/bin/sleep', claude)
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: path.join(temp, 'userData'),
    env: { PI_OFFLINE: '1', CATE_E2E_AUTH_FILE: '', ZDOTDIR: '/tmp/emptyzdot' },
  })
  try {
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60000 })
      .toMatchObject({ phase: 'connected' })
    const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), root)
    await page.getByRole('button', { name: 'Trust and open', exact: true }).click({ timeout: 10000 }).catch(() => {})
    expect(await opening).toBe(true)
    const workspaceId = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    // Claude Code runs in a terminal of a workspace where it has no status file: the header link shows.
    const terminal = await readyTerminal(page, seedTerminal, { x: 80, y: 80 })
    await page.evaluate(
      ({ nodeId, command }) => window.__cateE2E!.writeTerminal(nodeId, command),
      { nodeId: terminal, command: `'${claude}' 600\r` },
    )
    const notice = page.locator(`[data-node-id="${terminal}"] [data-terminal-setup-notice]`)
    await expect(notice).toBeVisible({ timeout: 20000 })
    await notice.getByRole('button', { name: 'Set up', exact: true }).click()
    const dialog = page.locator('[data-settings-dialog]')
    await expect(dialog).toHaveAttribute('data-settings-screen', 'workspace')
    await expect(dialog.locator('[data-section-id]')).toHaveAttribute('data-section-id', 'terminal-agents')
    expect(await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(workspaceId)
    await expect(dialog.locator('[data-anchor="claude-code"]'))
      .toHaveAttribute('data-settings-highlight', '', { timeout: 2000 })
    await page.evaluate(() => window.__cateE2E!.closeSettings())
    // A new Pi chat with no AI connection shows the E-6 notice; its button lands on AI models.
    const panelId = await page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 700, y: 120 }))
    const chat = page.locator(`[data-panel-host="${panelId}"]`)
    await expect(chat.getByText('Connect an AI model to start chatting.', { exact: true })).toBeVisible({ timeout: 20000 })
    await chat.getByRole('button', { name: 'Set up in Connections', exact: true }).click()
    await expect(dialog).toHaveAttribute('data-settings-screen', 'global')
    await expect(dialog.locator('[data-section-id]')).toHaveAttribute('data-section-id', 'connections')
    await expect(dialog.locator('[data-anchor="ai-models"]'))
      .toHaveAttribute('data-settings-highlight', '', { timeout: 2000 })
  } finally {
    await closeApp(app)
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
