// Workspace About — existing chats reload changed project context — Phase 17 (REQ-023)
// Test Plan: settings-reorg §4
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchSkillsApp } from './fixtures/skills-app'
import { installFauxResponder, startPiPanel, focusPanel } from './fixtures/faux-pi'

test('T-E-013 About is included in real Pi context and an existing idle chat reloads a changed description', async () => {
  const f = await launchSkillsApp()
  try {
    await installFauxResponder(f, '() => fauxAssistantMessage([fauxText("Ready")])')
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const owned = path.join(f.workspace, '.cooperate/agent/AGENTS.md')
    const setAbout = async (text: string) => {
      await f.page.evaluate(workspaceId => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId, section: 'about' }), workspaceId)
      const field = f.page.locator('[data-anchor=workspace-description] textarea')
      await field.fill(text); await field.blur()
      await expect.poll(() => fs.readFile(owned, 'utf8').catch(() => '')).toBe(text)
      await f.page.evaluate(() => window.__cateE2E!.closeSettings())
    }
    await setAbout('PHASE17_FIRST_DESCRIPTION: run project checks.')
    const chat = await startPiPanel(f, { x: 200, y: 180 }, 'Say ready')
    await expect(chat.surface.getByText('Ready', { exact: true })).toBeVisible({ timeout: 20000 })
    const prompt = path.join(f.userData, '.header-provider/faux-system-prompt.txt')
    await expect.poll(() => fs.readFile(prompt, 'utf8'), { timeout: 20000 }).toContain('PHASE17_FIRST_DESCRIPTION')
    await setAbout('PHASE17_UPDATED_DESCRIPTION: use the new instructions.')
    const surface = await focusPanel(f, chat.panelId)
    await surface.locator('textarea').first().fill('Say ready again')
    await surface.locator('textarea').first().press('Enter')
    await expect.poll(() => fs.readFile(prompt, 'utf8'), { timeout: 20000 }).toContain('PHASE17_UPDATED_DESCRIPTION')
    expect(await fs.readFile(prompt, 'utf8')).not.toContain('PHASE17_FIRST_DESCRIPTION')
  } finally { await f.close() }
})
