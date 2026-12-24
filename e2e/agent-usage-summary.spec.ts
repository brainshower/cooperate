// Pi Agent Panel — usage summaries — Phase 9.3 (REQ-045, REQ-046)
// Test Plan: pi-agent-panel §4.3.9
// Each test starts one scripted real Pi chat (faux provider, fixtures/faux-pi.ts) on
// the board fixture and reads the chat's saved events from its session sidecar
// (<session>.events.jsonl). "Stopped for cleanup" is agentDispose with the
// app-quit cause plus a renderer reload, not a real app restart. The legacy group's
// display rules are unit-tested (LegacySnapshotGroup.test.tsx).

import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import fs from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel } from './fixtures/faux-pi'
import { parseLocator } from '../src/shared/runtimeLocator'
import type { ChatEventEntry } from '../src/shared/chatEvents'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

/** Starts one chat that has replied and gone idle, and finds its saved events. */
async function startUsageChat() {
  f = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(f, `() => fauxAssistantMessage('Usage fixture response.')`)
  const chat = await startPiPanel(f, { x: 900, y: 80 }, 'Check usage persistence')
  await expect(chat.surface).toContainText('Usage fixture response.', { timeout: E2E_TIMEOUT_30000_MS })
  await expect.poll(async () => (await overviewOf(f, chat.actorId))?.status).toBe('idle')
  const sessionKey = `cate-direct:${chat.chatId}`
  const session = await f.page.evaluate(key => window.electronAPI.agentGetState(key), sessionKey)
  const sidecar = `${parseLocator(session!.sessionFile!).path}.events.jsonl`
  const events = async (): Promise<ChatEventEntry[]> => (await fs.readFile(sidecar, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return ''
    throw error
  })).split('\n').filter(Boolean).map(line => JSON.parse(line))
  const total = (await overviewOf(f, chat.actorId))!.stats.tokens!.total
  return { chat, sessionKey, sidecar, events, total }
}

test('T-E-035 stopping the agent process for cleanup writes no end summary and keeps the usage', { annotation: { type: 'requirement', description: 'REQ-035: When the user stops the agent process for cleanup, the system shall write no end summary and keep the usage.' } }, async () => {
  const { chat, sessionKey, events, total } = await startUsageChat()

  for (const cycle of [1, 2]) {
    await test.step(`cleanup stop ${cycle}: no end summary, and the same usage after a reload`, async () => {
      await f.page.evaluate(key => window.electronAPI.agentDispose(key, { cause: 'app-quit' }), sessionKey)
      expect((await events()).filter(row => row.data.kind === 'snapshot' && row.data.trigger === 'final')).toHaveLength(0)
      await f.page.reload()
      await f.page.waitForFunction(id => !!window.__cateE2E?.nodeForPanel(id), chat.panelId)
      await focusPanel(f, chat.panelId)
      await expect.poll(async () => (await overviewOf(f, chat.actorId))?.stats.tokens?.total).toBe(total)
    })
  }
})

test('T-E-036 identical saved legacy summaries show as one expandable group, and the saved records are never rewritten', { annotation: { type: 'requirement', description: 'REQ-036: When identical saved legacy summaries exist, the system shall show them as one expandable group, and the saved records are never rewritten.' } }, async () => {
  const { chat, sidecar, events, total } = await startUsageChat()
  // Arrange: three identical legacy end summaries, as an older Cate saved them.
  const stats = (await overviewOf(f, chat.actorId))!.stats
  const saved = await events()
  const repeated: ChatEventEntry[] = [0, 1, 2].map(index => ({
    type: 'custom', customType: 'cate.chatEvent', id: `legacy-${index}`, timestamp: `2026-11-03T10:0${index}:00Z`,
    data: { kind: 'snapshot', trigger: 'final', outcome: 'stopped', at: `2026-11-03T10:0${index}:00Z`, stats, tree: { tokens: total, subAgents: 0, notMetered: 0 } },
  }))
  await fs.writeFile(sidecar, [...saved, ...repeated].map(row => JSON.stringify(row)).join('\n') + '\n')

  await test.step('after a reload the three show as one collapsed group', async () => {
    await f.page.reload()
    await f.page.waitForFunction(id => !!window.__cateE2E?.nodeForPanel(id), chat.panelId)
    const surface = await focusPanel(f, chat.panelId)
    const group = surface.getByTestId('legacy-snapshot-group')
    await expect(group).toHaveCount(1)
    await expect(group.locator(':scope > button')).toContainText('Usage unchanged · 3 saved snapshots')
    await expect(group.locator('[data-snapshot-trigger="final"]:visible')).toHaveCount(0)
  })

  await test.step('expanding the group shows the three saved summaries', async () => {
    const group = f.page.locator(`[data-panel-host="${chat.panelId}"] [data-legacy-snapshot-group]`)
    await group.locator(':scope > button').click()
    await expect(group.locator('[data-snapshot-trigger="final"]:visible')).toHaveCount(3)
    await expect(group).toContainText('Saved usage snapshot · recorded as stopped')
  })

  // Saved records are never rewritten (REQ-046 c4).
  expect((await events()).filter(row => row.id.startsWith('legacy-'))).toStrictEqual(repeated)
})

test('T-E-037 ending the agent writes an end summary that says why, reachable from the stat line', { annotation: { type: 'requirement', description: 'REQ-037: When the user ends the agent, the system shall write an end summary that says why, reachable from the stat line.' } }, async () => {
  const { chat } = await startUsageChat()
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())

  await test.step('the user ends the agent: the end summary says who ended it', async () => {
    await f.page.evaluate(() => window.__cateE2E!.actorConfirmResponseSet(true))
    const terminated = await f.page.evaluate(({ workspaceId, actorId }) => window.electronAPI.actorTerminate(workspaceId!, actorId), { workspaceId, actorId: chat.actorId })
    expect(terminated).toMatchObject({ ok: true, alreadyTerminated: false })
    const ending = chat.surface.locator('[data-snapshot-trigger="final"]').last()
    await expect(ending).toContainText('Agent ended by you')
    await expect(ending).toContainText('tokens total')
    await expect(ending).not.toContainText('automatic')
  })

  await test.step('View usage summary on the stat line jumps to it', async () => {
    await chat.surface.getByRole('button', { name: 'View usage summary', exact: true }).click()
    await expect(chat.surface.locator('[data-jump-highlight]')).toContainText('Agent ended by you')
  })
})
