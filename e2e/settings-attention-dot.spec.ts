// External tools — Settings attention and acknowledgement — Phase 21b (REQ-040–REQ-041)
// Test Plans: external-tools §4.7.3–§4.7.4, hotkey-review §4.2.3
// A loopback server changes its list of tools. The real Settings gear and rows show and clear the notice.

import { expect, saveLocalTool, startFakeHttpMcp, test } from './fixtures/mcp-servers'

test('T-E-21b.3.04 the dotted gear opens External tools and Got it clears the notice', { annotation: [{ type: 'requirement', description: 'REQ-041: When the user acknowledges a changed tool list, the Settings gear shall clear its notice.' }, { type: 'requirement', description: 'REQ-014: When the user opens the Settings menu, the gear menu shall show the keys for Global Settings and Workspace Configuration.' }] }, async ({ toolsApp }) => {
  const { page } = toolsApp
  const actions = [{ name: 'read_sample', inputSchema: { type: 'object' as const } }]
  const server = await startFakeHttpMcp({ tools: actions })
  try {
    // Initial discovery establishes a baseline. A fresh listing adds a send action.
    await saveLocalTool(page, server.url, 'sample', 'Sample')
    const gear = page.locator('[data-nav-settings-menu]')
    await expect(gear.locator('[data-settings-attention-dot]')).toHaveCount(0)
    actions.push({ name: 'send_notice', inputSchema: { type: 'object' } })
    await page.evaluate(async () => {
      const api = window.electronAPI.externalTools
      const tool = (await api.get('sample'))!
      await api.test(tool, undefined, true)
    })

    await expect(gear.locator('[data-settings-attention-dot="gear"]')).toBeVisible()
    await expect(gear).toHaveAccessibleName('Settings · External tools needs attention')
    await gear.click()
    const menu = page.getByRole('menu', { name: 'Settings' })
    await expect(menu.getByRole('menuitem', { name: process.platform === 'darwin' ? 'Global Settings… ⌘,' : 'Global Settings… Ctrl+,', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: process.platform === 'darwin' ? 'Workspace Configuration ⌥⌘,' : 'Workspace Configuration Ctrl+Alt+,', exact: true })).toBeVisible()
    await menu.getByRole('menuitem', { name: 'External tools needs attention' }).click()
    const nav = page.getByRole('button', { name: 'External tools', exact: true })
    await expect(nav).toHaveAttribute('aria-current', 'page')
    await expect(nav.locator('[data-settings-attention-dot="nav"]')).toBeVisible()

    await page.getByRole('button', { name: /^Sample/ }).click()
    const row = page.getByRole('group', { name: 'send_notice' })
    await expect(row.getByText('New', { exact: true })).toBeVisible()
    await expect(row.getByRole('button', { name: 'Ask first' })).toHaveAttribute('aria-pressed', 'true')

    const note = page.locator('[data-settings-attention-note="new-actions"]')
    await expect(note.locator('[data-settings-attention-dot="item"]')).toBeVisible()
    await note.getByRole('button', { name: 'Got it' }).click()

    await expect(note).toHaveCount(0)
    await expect(nav.locator('[data-settings-attention-dot]')).toHaveCount(0)
    await expect(row.getByText('New', { exact: true })).toHaveCount(0)
    await expect(gear.locator('[data-settings-attention-dot]')).toHaveCount(0)
  } finally { await server.close() }
})
