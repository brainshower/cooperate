// Pi Agent Panel — stats snapshots from the header stat line — Phase 9.3 (REQ-045, REQ-046, REQ-047)
// Test Plan: pi-agent-panel §4.3.9
// Drives a real Pi chat with a faux provider. T-E-021 clicks and keys the stat line
// (REQ-045 c8) to take snapshots, checks repeated activation without new activity
// adds none (REQ-046 c1), the "+N since" change (c2), the expanded tiles and the data
// palette in all four themes (c3, c8), that the composer's stats popover is gone
// (REQ-047) and that the cards survive a reload, collapsed (c6). The second test
// forces a compaction on the first turn and checks the automatic "Before compaction"
// snapshot lands before the live "Context compacted." notice and survives a reload
// (c4, c5), T-E-034; the real-Pi harness case is T-I-018 (team.harness.test.ts).

import { E2E_TIMEOUT_120000_MS, E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'

// REQ-046 c8: the token-mix data palette by theme kind (dark / light).
const DARK = { Input: 'rgb(57, 135, 229)', Output: 'rgb(213, 81, 129)', Cache: 'rgb(144, 133, 233)' }
const LIGHT = { Input: 'rgb(42, 120, 214)', Output: 'rgb(213, 81, 129)', Cache: 'rgb(74, 58, 167)' }
const PALETTES = { 'dark-cold': DARK, 'dark-warm': DARK, 'clay-light': LIGHT, 'one-light': LIGHT }

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

test('T-E-021 the stat line takes a snapshot by click, Enter or Space, adds none without new activity, and its cards survive a reload', { annotation: { type: 'requirement', description: 'REQ-045: When the user clicks, presses Enter or Space on the stat line, the system shall take a snapshot. REQ-046: When there is no new activity, the system shall add no snapshot. REQ-047: When the user views the stat line, the system shall show the composer\'s stats popover as gone.' } }, async () => {
  test.setTimeout(E2E_TIMEOUT_120000_MS)
  f = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(f, `() => fauxAssistantMessage('A measured reply with enough tokens for a visible context figure. '.repeat(6))`, 1000)
  const parent = await startPiPanel(f, { x: 1000, y: 80 }, 'Measure this conversation')
  await f.page.evaluate(id => { const node = window.__cateE2E!.nodeForPanel(id); window.__cateE2E!.resizeNode(node!, { width: 820, height: 760 }) }, parent.panelId)
  await focusPanel(f, parent.panelId)
  const stats = parent.surface.locator('[data-stat-line]')
  const snapshots = parent.surface.getByTestId('chat-event-snapshot')
  await expect(stats).toBeVisible({ timeout: E2E_TIMEOUT_30000_MS })
  await expect(snapshots).toHaveCount(0)

  await test.step('a click takes one snapshot; Enter and Space with no new activity add none and highlight it', async () => {
    await stats.click()
    await expect(snapshots).toHaveCount(1)
    await stats.focus(); await stats.press('Enter'); await stats.press('Space')
    // Passes at once; a late duplicate from these keys would break the exact counts below.
    await expect(snapshots).toHaveCount(1)
    await expect(parent.surface.locator('[data-jump-highlight]')).toHaveCount(1)
  })

  await test.step('after another turn Enter takes a second snapshot', async () => {
    await parent.surface.locator('textarea').first().fill('A second measured turn')
    await parent.surface.locator('textarea').first().press('Enter')
    await expect(parent.surface.locator('[data-message-role="assistant"]')).toHaveCount(2)
    await expect(parent.surface.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    await stats.press('Enter')
    await expect(snapshots).toHaveCount(2)
  })

  await test.step('after a third turn Space takes a third snapshot and a repeat adds none', async () => {
    await parent.surface.locator('textarea').first().fill('A third measured turn')
    await parent.surface.locator('textarea').first().press('Enter')
    await expect(parent.surface.locator('[data-message-role="assistant"]')).toHaveCount(3)
    await expect(parent.surface.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    await stats.press('Space')
    await expect(snapshots).toHaveCount(3)
    await stats.press('Space')
    // Passes at once; a late duplicate would break the exact count after the reload.
    await expect(snapshots).toHaveCount(3)
  })

  const last = snapshots.last()

  await test.step('the latest snapshot shows the change since the previous one', async () => {
    await expect(last).toContainText(/\+\S+ since /)
    await expect(last).not.toContainText('since start')
  })

  await test.step('expanded, it shows the tiles and the token mix; the composer has no stats popover', async () => {
    await last.getByRole('button').click()
    await expect(last.getByTestId('token-mix')).toHaveCSS('height', '10px')
    await expect(last.locator('[data-stats-tile="Tokens"]')).toBeVisible()
    await expect(parent.surface.getByRole('button', { name: 'Conversation stats' })).toHaveCount(0)
  })

  for (const [theme, palette] of Object.entries(PALETTES)) {
    await test.step(`the token mix uses the data palette in ${theme}`, async () => {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      for (const [segment, expected] of Object.entries(palette)) {
        await expect(last.getByTestId('token-segment-' + String(segment))).toHaveCSS('background-color', expected)
      }
    })
  }

  await test.step('after a reload the three cards are back, collapsed', async () => {
    await f.page.reload()
    await f.page.waitForFunction(id => !!window.__cateE2E?.nodeForPanel(id), parent.panelId)
    const restored = await focusPanel(f, parent.panelId)
    await expect(restored.getByTestId('chat-event-snapshot')).toHaveCount(3)
    await expect(restored.locator('[data-chat-event="snapshot"][data-expanded]')).toHaveCount(0)
  })
})

test('T-E-034 cold-start live compaction has an automatic snapshot before its notice', { annotation: { type: 'requirement', description: 'REQ-045: When the agent forces a compaction on the first turn, the system shall have an automatic snapshot before its notice and survive a reload.' } }, async () => {
  test.setTimeout(E2E_TIMEOUT_120000_MS)
  f = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(f, `() => fauxAssistantMessage(globalThis.__statsHistorySent ? 'Short retained summary.' : (globalThis.__statsHistorySent = true, 'history '.repeat(2000)))`, 100000)
  await fs.writeFile(path.join(f.workspace, '.cooperate/agent/settings.json'), JSON.stringify({ compaction: { enabled: true, reserveTokens: 127000, keepRecentTokens: 100 } }))
  const parent = await startPiPanel(f, { x: 1000, y: 80 }, 'Generate compaction history')
  const before = parent.surface.locator('[data-snapshot-trigger="before-compaction"]')
  await expect(before).toHaveCount(1, { timeout: E2E_TIMEOUT_30000_MS })
  await expect(before).toContainText('automatic')
  await expect(before).toContainText('after')
  await expect(parent.surface.getByText('Context compacted.', { exact: true })).toHaveCount(1)
  const order = await parent.surface.locator('[data-message-id]').evaluateAll(rows => rows.map(row => row.textContent))
  const snapshotIndex = order.findIndex(text => text?.includes('Before compaction'))
  expect(snapshotIndex, 'the Before compaction snapshot is a chat row').toBeGreaterThanOrEqual(0)
  expect(snapshotIndex).toBeLessThan(order.findIndex(text => text === 'Context compacted.'))
  await expect(parent.surface.getByRole('button', { name: 'Conversation stats' })).toHaveCount(0)
  await f.page.reload()
  await f.page.waitForFunction(id => !!window.__cateE2E?.nodeForPanel(id), parent.panelId)
  const restored = await focusPanel(f, parent.panelId)
  await expect(restored.locator('[data-snapshot-trigger="before-compaction"]')).toHaveCount(1)
  await expect(restored.getByText('Context compacted.', { exact: true })).toHaveCount(1)
})
