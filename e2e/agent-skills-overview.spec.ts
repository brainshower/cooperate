// Pi Agent Panel — the Skills section — Phase 9.2 (REQ-051)
// Test Plan: pi-agent-panel §4.2.13
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) on the skills fixture reads
// skill files and runs a /skill command. The test checks the overview's skills, the
// slide-out's Skills section and its preview link, the list after a restart (Cate is
// quit and must exit 0, fixtures/skills-app.ts restart()), and the section in the voice
// flyout. The flyout is given its overview by the test: a voice chat's own skill loads
// are not driven here, so the flyout step proves rendering and the row's open, not
// recording. What counts as a load is unit-tested (agentSkillRecording.test.ts,
// SkillsSection.test.tsx).

import { E2E_TIMEOUT_150000_MS, E2E_TIMEOUT_15000_MS, E2E_TIMEOUT_20000_MS, E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_45000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import path from 'node:path'
import { launchSkillsApp } from './fixtures/skills-app'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { readyVoice } from './fixtures/voice-mode'
import type { BoardFixture } from './fixtures/board'

let f: Awaited<ReturnType<typeof launchSkillsApp>>

test.afterEach(async () => { await f?.close() })

test('T-E-041 skills accumulate from real Pi loads, open in preview, survive restart and render in the voice flyout', { annotation: { type: 'requirement', description: 'REQ-051: When the agent loads skills, the system shall accumulate them from real Pi loads, open them in preview, survive restart and render them in the voice flyout.' } }, async () => {
  test.setTimeout(E2E_TIMEOUT_150000_MS)
  f = await launchSkillsApp()
  const firstFile = await f.skill(path.join(f.workspace, '.agents/skills'), 'research')
  const secondFile = await f.skill(path.join(f.workspace, '.agents/skills'), 'writing')
  await f.skill(path.join(f.workspace, '.agents/skills'), 'unused')
  await installFauxResponder(f, `(context) => {
    const results = context.messages.filter(message => message.role === 'toolResult')
    if (results.length < 2) return fauxAssistantMessage([fauxToolCall('read', { path: ${JSON.stringify(firstFile)} }, { id: 'read-' + results.length })])
    if (results.length === 2) return fauxAssistantMessage([fauxToolCall('read', { path: ${JSON.stringify(path.join(f.workspace, '.agents/skills/missing/SKILL.md'))} }, { id: 'missing' })])
    return fauxAssistantMessage('Skills loaded.')
  }`)
  const pi = await startPiPanel(f, { x: 180, y: 80 }, 'Load the research skill twice')
  const snapshot = () => f.page.evaluate(id => window.__cateE2E!.agentOverview(id), pi.actorId)

  await test.step('reading one skill twice and a missing one records one skill', async () => {
    await expect.poll(async () => (await snapshot())?.skills, { timeout: E2E_TIMEOUT_45000_MS }).toStrictEqual([expect.objectContaining({ name: 'research', path: firstFile })])
    await expect(pi.surface.getByText('Skills loaded.', { exact: true })).toBeVisible({ timeout: E2E_TIMEOUT_30000_MS })
  })

  await test.step('a /skill command adds the second skill, newest first', async () => {
    const composer = pi.surface.locator('textarea').first()
    await composer.fill('/skill:writing ')
    await composer.press('Enter')
    await expect(composer).toHaveValue('')
    await expect.poll(async () => (await snapshot())?.skills?.map(skill => skill.name), { timeout: E2E_TIMEOUT_20000_MS }).toStrictEqual(['writing', 'research'])
  })

  await test.step('the slide-out lists both skills and a row opens the skill in preview', async () => {
    const node = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), pi.panelId)
    await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 850, height: 650 }), node)
    await focusPanel(f as unknown as BoardFixture, pi.panelId, { x: 350, y: 100 })
    await pi.surface.getByTestId('slideout-button').click()
    const section = pi.surface.locator('[data-section="skills"]')
    await expect(section.getByTestId('section-count')).toHaveText('2')
    await expect(section.getByTestId('skill-name')).toHaveText(['writing', 'research'])
    await section.getByTestId('skill-row').first().click()
    await expect(f.page.getByTestId('markdown-preview').filter({ hasText: 'Body for writing' })).toBeVisible({ timeout: E2E_TIMEOUT_15000_MS })
  })

  const saved = await test.step('the skills survive a restart', async () => {
    await f.restart()
    await expect.poll(async () => (await snapshot())?.skills?.map(skill => skill.name), { timeout: E2E_TIMEOUT_20000_MS }).toStrictEqual(['writing', 'research'])
    const restored = (await snapshot())!
    expect(restored.skills?.[0].path).toBe(secondFile)
    return restored
  })

  await test.step('the voice flyout renders a given skills overview, and its row makes the existing preview active', async () => {
    await readyVoice(f)
    await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
    await f.page.getByTestId('voice-plus').click()
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.voiceWatchedChatId())).toBeTruthy()
    const chatId = await f.page.evaluate(() => window.__cateE2E!.voiceWatchedChatId())
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    // The voice chat's overview is built from the restored one and broadcast by the
    // test, with main's own overview broadcasts held back so it stays: this step
    // checks the flyout's rendering and its row's open, not a voice chat's skill loads.
    const voice = { ...saved, actor: { ...saved.actor, id: `cate-agent:${workspaceId}:cate-direct:${chatId}`, panelId: undefined }, subAgents: [], resources: [], files: [] }
    await f.app.evaluate(({ BrowserWindow }, data) => {
      for (const win of BrowserWindow.getAllWindows()) {
        const send = win.webContents.send.bind(win.webContents)
        win.webContents.send = (channel, ...args) => { if (channel !== 'agentOverview:changed') send(channel, ...args) }
        send('agentOverview:changed', data)
      }
    }, { workspaceId, overviews: [saved, voice] })
    const flyout = f.page.locator('[data-slideout="flyout"]')
    await expect(flyout.locator('[data-section="skills"]')).toBeVisible({ timeout: E2E_TIMEOUT_15000_MS })
    await expect(flyout.getByTestId('skill-name')).toHaveText(['writing', 'research'])
    await expect(flyout.getByTestId('section')).toHaveCount(1)
    // The restart restored the writing preview opened from the slide-out; nothing is focused.
    const editorsBefore = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor'))
    expect(editorsBefore).toHaveLength(1)
    await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).not.toBe(editorsBefore[0])
    await flyout.getByTestId('skill-row').first().click()
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(editorsBefore[0])
    await expect(f.page.locator(`[data-panel-host="${editorsBefore[0]}"] [data-markdown-preview]`)).toContainText('Body for writing')
    expect(await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor'))).toStrictEqual(editorsBefore)
  })
})
