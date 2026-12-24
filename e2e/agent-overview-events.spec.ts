// Pi Agent Panel — live agent overview — Phase 9.1 (REQ-010, REQ-020)
// Test Plan: pi-agent-panel §4.1.10
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) holds its turn open on a gate
// file. The overview must reach the renderer by itself (the agentOverview:changed
// broadcast, no overview:get) for pausing, the stall flag, idle, a streamed reply and a
// question. The stall is reached by advancing main's Date.now only, across the real
// five-minute threshold (Test Plan §3). What the overview shows is checked where a
// person sees it too: the chat's row in the sidebar and the stall chip in the header.
// Pi counts a reply's tokens when the message ends (the metering in main reads Pi's
// session stats, which sum finished messages), so the rise is checked after the turn.

import { E2E_TIMEOUT_20000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, expandWorkspaceTree, type BoardFixture } from './fixtures/board'
import { installFauxResponder, overviewOf, startPiPanel } from './fixtures/faux-pi'

let f: BoardFixture

test.afterEach(async () => {
  if (!f) return
  // Release a turn still held on the gate and restore main's clock before closing.
  await fs.writeFile(path.join(f.workspace, 'release-response'), 'release').catch(() => {})
  await f.app.evaluate(() => {
    const g = globalThis as { __idleOriginalNow?: () => number }
    if (g.__idleOriginalNow) { Date.now = g.__idleOriginalNow; delete g.__idleOriginalNow }
  }).catch(() => {})
  await f.close()
})

test('T-E-033 a working agent quiet past five minutes is marked stalled with no request, and the overview follows pausing, idle, a streamed reply and a question by itself', { annotation: [
  { type: 'requirement', description: 'REQ-010: When a working agent without a tool in flight has been quiet for five minutes, the system shall mark it stalled without creating an interrupt.' },
  { type: 'requirement', description: 'REQ-020: When the agent’s status or activity changes, the system shall push the updated overview to the renderer without a new overview request.' }
] }, async () => {
  f = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const gate = path.join(f.workspace, 'release-response')
  await installFauxResponder(f, `async context => {
    const user = JSON.stringify([...context.messages].reverse().find(message => message.role === 'user'))
    if (user.includes('HOLD')) {
      const fs = await import('node:fs/promises')
      while (!await fs.stat(${JSON.stringify(gate)}).catch(() => null)) await new Promise(resolve => setTimeout(resolve, 100))
    }
    return fauxAssistantMessage(user.includes('QUESTION') ? 'Which source should I use?' : user.includes('STREAM') ? 'Streaming the source analysis. '.repeat(100) : 'The source check is complete.')
  }`)
  const agent = await startPiPanel(f, { x: 500, y: 200 }, 'HOLD the source check')
  await expandWorkspaceTree(f.page)
  // The chat's row in the sidebar chat list.
  const row = f.page.getByTestId('chat-row-' + String(agent.chatId))
  const workingMark = () => row.getByTestId('chat-tone').filter({ has: f.page.getByTestId(/^agent-status-working$/) })

  await test.step('a started agent shows working, then pausing, then not paused once resumed', async () => {
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ status: 'working', stalled: false })
    await expect(workingMark()).toBeVisible()
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    await f.page.evaluate(async ({ workspaceId, actorId }) => window.electronAPI.pauseSet({ workspaceId, scope: { actor: actorId }, paused: true }), { workspaceId, actorId: agent.actorId })
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ pause: 'pausing' })
    await f.page.evaluate(async ({ workspaceId, actorId }) => window.electronAPI.pauseSet({ workspaceId, scope: { actor: actorId }, paused: false }), { workspaceId, actorId: agent.actorId })
    await expect.poll(async () => (await overviewOf(f, agent.actorId))?.pause).toBeUndefined()
  })

  await test.step('a working agent quiet past five minutes is marked stalled with no request', async () => {
    const stallChip = agent.surface.getByTestId('stall-chip')
    await expect(stallChip).toHaveCount(0)
    // Advance only the main wall clock across the real five-minute threshold.
    // No producer notification or overview:get follows: the active clock must
    // deliver the stalled state to the renderer on its own.
    await f.app.evaluate(() => {
      const g = globalThis as { __idleOriginalNow?: () => number }
      g.__idleOriginalNow = Date.now
      Date.now = () => g.__idleOriginalNow!() + 300001
    })
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ stalled: true })
    // The header's stall chip: the renderer's own clock did not move, so it reads "quiet now".
    await expect(stallChip).toBeVisible()
    await expect(stallChip).toContainText('quiet')
    // overviewOf reads the renderer cache. Check interrupts separately for this actor.
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ status: 'working', stalled: true })
    const pending = await f.page.evaluate(() => window.electronAPI.interruptState())
    expect(pending.pending.filter(interrupt => interrupt.actor.id === agent.actorId)).toStrictEqual([])
    await f.app.evaluate(() => {
      const g = globalThis as { __idleOriginalNow?: () => number }
      Date.now = g.__idleOriginalNow!
      delete g.__idleOriginalNow
    })
  })

  await test.step('finishing the turn makes it idle and not stalled, with tokens counted', async () => {
    await fs.writeFile(gate, 'release')
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ status: 'idle', stalled: false })
    await expect(agent.surface.getByTestId('stall-chip')).toHaveCount(0)
    await expect(row.getByTestId('chat-tone')).toHaveCount(0)
    await expect.poll(async () => (await overviewOf(f, agent.actorId))?.stats.tokens?.total ?? 0).toBeGreaterThan(0)
  })

  await test.step('a streamed reply shows Writing reply, and its tokens are counted once it ends', async () => {
    const beforeTokens = (await overviewOf(f, agent.actorId))!.stats.tokens!.total
    await f.page.evaluate(chatId => window.electronAPI.agentPrompt(`cate-direct:${chatId}`, 'STREAM the analysis'), agent.chatId)
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ status: 'working', activity: 'Writing reply' })
    await expect(workingMark()).toBeVisible()
    await expect.poll(() => overviewOf(f, agent.actorId), { timeout: E2E_TIMEOUT_20000_MS }).toMatchObject({ status: 'idle' })
    await expect.poll(async () => (await overviewOf(f, agent.actorId))!.stats.tokens!.total).toBeGreaterThan(beforeTokens)
  })

  await test.step('a question shows needs input with its text, and an answer returns it to idle', async () => {
    await f.page.evaluate(chatId => window.electronAPI.agentPrompt(`cate-direct:${chatId}`, 'QUESTION about the source'), agent.chatId)
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ status: 'needs-input', activity: 'Which source should I use?' })
    await expect(row.getByTestId('needs-you')).toBeVisible()
    await f.page.evaluate(chatId => window.electronAPI.agentPrompt(`cate-direct:${chatId}`, 'Use the first source.'), agent.chatId)
    await expect.poll(() => overviewOf(f, agent.actorId)).toMatchObject({ status: 'idle' })
    await expect(row.getByTestId('needs-you')).toHaveCount(0)
  })
})
