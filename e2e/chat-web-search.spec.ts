// Agent chat web search — a web search row names what was searched and its provider as the adapter does, and "Search the web yourself" opens the query in the browser panels' search engine — Phase: none, Agent Activity Rows (REQ-008)
// Test Plan: agent-activity-rows §4.1
// The row shipped in 1a3a86da; 884c2a44 made it follow Phase 1 Reading and Search's provider rule (providers named only by their adapters, T-U-063).
// One app per test. The chat's history, including a `cooperate search` tool result, is
// seeded through the harness (seedCateAgentChat), so no model or network runs. The
// provider comes from the registry. The system browser is stubbed; the opened browser
// panel's tab URL is read through the harness, since the page itself needs the network.
import { expect, test, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { focusPanel, openPiGate } from './fixtures/context-app'
import { bringNodeIntoView, closeApp, launchApp } from './fixtures/electron-app'
import type { CodingMessage } from '../src/agent/renderer/codingStore'
import { SEARCH_PROVIDERS } from '../src/shared/search/providers'
import { makeTestTemp } from '../src/test/testTempFolder'

const PROVIDER = SEARCH_PROVIDERS[1]
let app: ElectronApplication, page: Page, workspace: string, userData: string

test.beforeEach(async () => {
  userData = makeTestTemp('web-search-user-')
  workspace = realpathSync(makeTestTemp('web-search-workspace-'))
  const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  app = launched.electronApp; page = launched.mainWindow
  const native = await app.browserWindow(page)
  await native.evaluate(win => win.setBounds({ width: 1600, height: 1000 })); await native.dispose()
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
  await openPiGate(app)
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  for (const folder of [workspace, userData]) if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('T-E-010 a web search row names what was searched and its provider, and Search the web yourself opens the query in the browser search engine', async () => {
  await page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await page.evaluate(() => window.__cateE2E!.setVoiceSettings({ agentCollapseFinishedWork: false, browserSearchEngine: 'duckDuckGo' }))
  const result = `provider: ${PROVIDER.id}\nqueries: 1\n\n1. How small firms put agents to work\n   https://hbr.org/2026/09/small-firms-agents\n   Survey of 400 firms.`
  const messages: CodingMessage[] = [
    { type: 'user', id: 'u', text: 'Find agent research' },
    { type: 'tool', id: 'web', toolCallId: 'web', name: 'bash', args: { command: 'cooperate search "agents at work" --limit 5' }, status: 'success', result },
    { type: 'assistant', id: 'a', text: 'Found one.', streaming: false },
  ]
  const seeded = await page.evaluate(messages => window.__cateE2E!.seedCateAgentChat({ x: 300, y: 180 }, messages), messages)
  await bringNodeIntoView(page, seeded.nodeId, { x: 320, y: 160 }); await focusPanel(page, seeded.panelId)
  const card = page.locator(`[data-panel-host="${seeded.panelId}"] [data-web-search]`)
  const yourself = card.locator('[data-web-search-yourself]')

  await test.step('the folded row says what was searched, how many results, and the provider', async () => {
    // .activity-row: the shared activity row's summary line (ActivityRow.tsx); it has no role.
    await expect(card.locator('.activity-row')).toHaveText(`Searched web“agents at work”1 result · ${PROVIDER.label}`)
    await card.getByRole('button', { name: 'Expand details', exact: true }).click()
    await expect(yourself).toHaveAttribute('href', 'https://duckduckgo.com/?q=agents%20at%20work')
    await card.screenshot({ path: test.info().outputPath('web-search-row.png') })
  })

  await test.step('Search the web yourself opens the query in a browser panel of the person\'s own', async () => {
    // Never reach the real system browser from a test.
    await app.evaluate(({ shell }) => { shell.openExternal = async () => {} })
    await yourself.click()
    // The user picks where the new browser panel goes; Enter takes the suggested spot.
    await expect(page.locator('[data-ghost-candidate]').first()).toBeVisible()
    await page.keyboard.press('Enter')
    // A browser panel of the user's own opens on the query (the page itself needs the network).
    await expect.poll(() => page.evaluate(() => {
      const h = window.__cateE2E!
      const ids = [...document.querySelectorAll('[data-panel-host]')].map(host => host.getAttribute('data-panel-host')!)
      return ids.flatMap(id => h.browserTabs(id)?.tabs ?? []).map(tab => tab.url)
    }), { timeout: 15_000 }).toContain('https://duckduckgo.com/?q=agents%20at%20work')
  })
})
