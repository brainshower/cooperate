// Workspace chats — navigation to a standalone agent window and dismissal after its window leaves the inventory — Navigation Consolidation (REQ-001)
// Test Plan: navigation-consolidation
// NO-TRACE: adjacent workspace navigation and dismissal contracts, using the board fixture and a scripted provider.
import { test, expect } from '@playwright/test'
import { windowTab } from './fixtures/window-tabs'
import { launchBoardFixture } from './fixtures/board'
import { installFauxResponder, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'

// A standalone Pi chat is a chat row in the sidebar (Navigation Consolidation,
// phase 3). Its goal and status live on its Pi window; clicking the row brings
// that window forward.
test('AUX-workspace-agent-navigation the workspace lists a standalone chat and its row opens the goal-titled window', async () => {
  test.setTimeout(120_000)
  const f = await launchBoardFixture()
  const { page, actor: terminalAgent } = f
  await page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  try {
    await installFauxResponder(f, `() => fauxAssistantMessage('Ready.')`)
    const { actorId, chatId, panelId, surface } = await startPiPanel(f, { x: 800, y: 80 }, 'Research standalone agent navigation')
    await expect(surface.locator('[data-pi-transcript]')).toContainText('Ready.', { timeout: 45_000 })
    await page.evaluate(async actorId => {
      window.__cateE2E!.setSidebarHidden('left', false)
      await window.electronAPI.agentSetGoal(actorId, 'Research standalone agent navigation')
      await window.electronAPI.actorActivitySet(actorId, 'active')
    }, actorId)
    const workspaceId = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const backend = await page.evaluate(id => window.electronAPI.teamState(id), workspaceId)
    expect(backend.roots.find(node => node.actor.id === actorId)?.children).toEqual([])
    const row = page.locator(`[data-chat-row="${chatId}"]`)
    await expect(row).toBeVisible()
    const title = await page.evaluate(id => window.__cateE2E!.chatList().find(chat => chat.id === id)?.title, chatId)
    expect(title).toBeTruthy()
    await expect(row).toContainText(title!)
    // Standalone: no workers under it. The terminal agent is a Windows row, not a chat row.
    await expect(row.locator('[data-chat-workers]')).toHaveCount(0)
    await expect(page.locator('[data-nav-chats] [data-chat-row]')).toHaveCount(1)
    expect(terminalAgent.kind).toBe('agent')
    // Details are on its Pi window.
    await expect(windowTab(f.page, panelId)).toContainText('Research standalone agent navigation')
    await expect(surface.locator('[data-status-chip]')).toBeVisible()
    // Clicking the row brings its window forward.
    await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBeNull()
    await row.click()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(panelId)
    expect(await page.evaluate(id => window.__cateE2E!.chatList().find(chat => chat.id === id)?.hostPanelId, chatId)).toBe(panelId)
    await page.evaluate(actorId => window.electronAPI.actorActivitySet(actorId, 'idle'), actorId)
    await expect(row).toBeVisible()
  } finally {
    await f.close()
  }
})

test('AUX-workspace-agent-dismiss a chat row dismisses its question after its panel leaves the window inventory', async () => {
  test.setTimeout(150_000)
  const f = await launchBoardFixture()
  try {
    await writeRole(f, 'dismiss-worker', 'report_outcome')
    await installFauxResponder(f, `(context) => {
      const user = JSON.stringify(context.messages.find(message => message.role === 'user') ?? '')
      if (user.includes('DISMISS_CHILD')) return fauxAssistantMessage([fauxToolCall('report_outcome', { outcome: 'done', summary: 'Finished checking.' }, { id: 'done' })])
      if (!context.messages.some(message => message.role === 'toolResult')) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [
        { name: 'Dismiss worker', role: 'dismiss-worker', goal: 'Check the source', task: 'DISMISS_CHILD' }
      ] }, { id: 'spawn' })])
      return fauxAssistantMessage('The check is complete. Would you like another check?')
    }`)
    const { actorId, chatId, panelId } = await startPiPanel(f, { x: 400, y: 80 }, 'Run the dismissal check', async id => {
      await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), id)
    })
    await expect.poll(async () => {
      const own = await overviewOf(f, actorId)
      return { status: own?.status, children: own?.subAgents.map(child => child.status) }
    }, { timeout: 60_000 }).toEqual({ status: 'needs-input', children: ['closed'] })
    await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
    // Model a vanished panel report without ending the live actor or replying.
    // The backend overview and the actual dismissal IPC remain unmocked.
    await f.app.evaluate(({ ipcMain }, missingPanel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const report = handlers.get('window:panelsReport')!
      ipcMain.removeHandler('window:panelsReport')
      ipcMain.handle('window:panelsReport', (event, panels: Array<{ panelId: string }>) =>
        report(event, panels.filter(panel => panel.panelId !== missingPanel)))
    }, panelId)
    await f.page.evaluate(() => window.electronAPI.reportWindowPanels([]))
    await expect.poll(async () => (await overviewOf(f, actorId))?.windowOpen).toBe(false)
    expect((await overviewOf(f, actorId))?.actor.panelId).toBeUndefined()
    const row = f.page.locator(`[data-chat-row="${chatId}"]`)
    const chip = row.locator('[data-needs-you]')
    await expect(chip).toBeVisible()
    await row.hover()
    await row.locator('[data-needs-you-dismiss]').click()
    await expect(chip).toHaveCount(0)
    await expect(row.locator('[data-chat-tone="needs-you"]')).toHaveCount(0)
    await expect.poll(async () => (await overviewOf(f, actorId))?.status).toBe('idle')
    expect((await overviewOf(f, actorId))?.windowOpen).toBe(false)
    await expect(row).toBeVisible()
  } finally {
    await f.close()
  }
})
