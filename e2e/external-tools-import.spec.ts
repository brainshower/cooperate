// External tools — one-time import — Phase 21b (REQ-043)
// Test Plan: external-tools §4.8.2
// An isolated home supplies local fixtures, including an unreadable configuration.

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { captureMcpSignIn, expect, openExternalTools, test as base } from './fixtures/mcp-servers'

const name = 'cooperate-import-fixture-'
const claude = JSON.stringify({ mcpServers: { 'Sample Search': {
  url: 'https://example.invalid/mcp', headers: { 'X-API-Key': 'fixture-import-key' },
} } })
const codex = '[mcp_servers."Sample Issues"]\nurl = "https://issues.example.invalid/mcp"\nbearer_token_env_var = "ISSUES_KEY"\n'

const test = base.extend<{ importHome: string }>({
  // eslint-disable-next-line no-empty-pattern
  importHome: async ({}, runFixture) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), name))
    try {
      await fs.mkdir(path.join(home, '.codex'))
      await fs.mkdir(path.join(home, '.cursor'))
      await fs.writeFile(path.join(home, '.claude.json'), claude)
      await fs.writeFile(path.join(home, '.codex', 'config.toml'), codex)
      await fs.writeFile(path.join(home, '.cursor', 'mcp.json'), '{')
      await runFixture(home)
    } finally { await fs.rm(home, { force: true, recursive: true }) }
  },
  toolsEnv: async ({ importHome }, runFixture) => { await runFixture({ CATE_E2E_EXTERNAL_TOOLS_HOME: importHome }) },
})

test('T-E-21b.4.02 Settings copies selected tools and keeps the source files unchanged', async ({ toolsApp, importHome }) => {
  const { app, page, userData, workspace } = toolsApp
  await captureMcpSignIn(app)
  await fs.writeFile(path.join(workspace, '.mcp.json'), JSON.stringify({ mcpServers: { 'Project Only': { command: 'node' } } }))

  await test.step('Open the banner and review the eligible tools and the unreadable file', async () => {
    await openExternalTools(page)
    await expect(page.getByText('Found 2 tools already set up in Claude Code and Codex.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Import…' }).click()
    await expect(page.getByRole('heading', { name: 'Import tools from other apps' })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Sample Search' })).toBeChecked()
    await expect(page.getByRole('checkbox', { name: 'Sample Issues' })).toBeChecked()
    await expect(page.getByRole('checkbox', { name: 'Project Only' })).toHaveCount(0)
    await expect(page.getByText("Couldn't read mcp.json.")).toBeVisible()
    await expect(page.getByText('key found', { exact: true })).toBeVisible()
  })

  await test.step('Import both tools and show the missing-key fix', async () => {
    await page.getByRole('button', { name: 'Import 2 tools' }).click()
    await expect(page.getByRole('status').getByText('Imported 2 tools', { exact: true })).toBeVisible()
    await expect(page.getByText('Not tried yet', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Test', exact: true })).toBeVisible()
    await expect(page.getByText('Needs a key', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add key' })).toBeVisible()
  })

  await test.step('Return to the tools list after importing every eligible tool', async () => {
    await page.getByRole('status').getByRole('button', { name: 'Back to External tools' }).click()
    await expect(page.getByText("Couldn't read the tool settings in Cursor.")).toBeVisible()
    await expect(page.getByText('Found 2 tools already set up in Claude Code and Codex.', { exact: true })).toHaveCount(0)
  })

  await test.step('Verify only the isolated profile received an encrypted copy', async () => {
    expect(await fs.readFile(path.join(importHome, '.claude.json'), 'utf8')).toBe(claude)
    expect(await fs.readFile(path.join(importHome, '.codex', 'config.toml'), 'utf8')).toBe(codex)
    expect(await fs.readFile(path.join(importHome, '.cursor', 'mcp.json'), 'utf8')).toBe('{')
    expect(await fs.readFile(path.join(userData, 'external-tools.json'), 'utf8')).not.toContain('fixture-import-key')
    const secrets = path.join(userData, 'external-tools-secrets.json')
    expect(await fs.readFile(secrets, 'utf8')).not.toContain('fixture-import-key')
    const permissions = (await fs.stat(secrets)).mode & 0o777
    expect(process.platform === 'win32' || permissions === 0o600).toBe(true)
  })
})
