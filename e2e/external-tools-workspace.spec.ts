// External tools — each workspace can turn a global tool off independently — Phase 21a (REQ-016)
// Test Plan: external-tools §4.3.7
// Two isolated workspace folders and an app profile. The saved tool remains a local fixture.

import path from 'node:path'
import fs from 'node:fs/promises'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { expect, test, openWorkspaceFolder, saveLocalTool, startFakeHttpMcp } from './fixtures/mcp-servers'

test('T-E-21a.3.06 switching off an inherited tool affects only that workspace', async ({ toolsApp }) => {
  const { page, userData } = toolsApp
  const mcp = await startFakeHttpMcp()
  try {
    const first = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    await saveLocalTool(page, mcp.url)
    const secondRoot = await fs.mkdtemp(path.join(userData, 'workspace-b-'))
    const second = await page.evaluate(() => window.__cateE2E!.addWorkspace('Workspace B'))
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), second)
    await openWorkspaceFolder(page, secondRoot)
    await page.evaluate(async id => {
      await window.__cateE2E!.selectWorkspace(id)
      window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId: id, section: 'external-tools' })
    }, first)

    const toggle = page.getByRole('switch', { name: 'Use Sample' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await page.keyboard.press('Escape')

    const answer = `context => fauxAssistantMessage(getCurrentTools(context.messages).some(tool => tool.name === 'sample_read_sample') ? 'Sample is available.' : 'Sample is absent.')`
    await installFauxResponder(toolsApp, answer)
    const off = await startPiPanel(toolsApp, { x: 160, y: 160 }, 'Check this workspace’s tools')
    await expect(off.surface.getByText('Sample is absent.', { exact: true })).toBeVisible()

    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), second)
    const other = { ...toolsApp, workspace: secondRoot }
    await installFauxResponder(other, answer)
    await page.evaluate(id => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId: id, section: 'external-tools' }), second)
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    const on = await startPiPanel(other, { x: 160, y: 160 }, 'Check this other workspace’s tools')
    await expect(on.surface.getByText('Sample is available.', { exact: true })).toBeVisible()
  } finally { await mcp.close() }
})
