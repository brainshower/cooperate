// Made cards — opening a document and a changed map — Phase 26a (REQ-009)
// Test Plan: agent-ui-redesign §4.1.9
// A scripted provider runs the real workspace tools in a fresh workspace.
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

test('T-E-26.1.07 an answer omits the path and opens the written document and updated map from two cards', async () => {
  // Arrange a new map and a subsequent change to it in the same turn.
  f = await launchBoardFixture()
  await installFauxResponder(f, `context => {
    const n = context.messages.filter(m => m.role === 'toolResult').length
    const calls = [
      ['write', { path: 'Brief.md', content: '# Launch plan' }],
      ['map_create', { name: 'Milestones' }],
      ['map_apply', { map: 'Milestones', ops: [{ op:'add', parent:null, title:'Ship in June' }] }]
    ]
    if (n === calls.length) return fauxAssistantMessage('Your plan is ready.\\n\\nUpdated file:\\n\\nBrief.md')
    return fauxAssistantMessage([fauxToolCall(...calls[n], { id: 'made-' + n })])
  }`)
  const { surface, panelId } = await startPiPanel(f, { x: 40, y: 80 }, 'Plan the launch')

  await test.step('read the answer and its two Open controls', async () => {
    const answer = surface.locator('[data-message-role="assistant"]').filter({ hasText: 'Your plan is ready.' })
    await expect(answer).toBeVisible({ timeout: E2E_TIMEOUT_30000_MS })
    await expect(surface.locator('[data-made-card]')).toHaveCount(2)
    await expect(answer).not.toContainText('Brief.md')
    await expect(answer).not.toContainText('Updated file:')
  })

  await test.step('open the document', async () => {
    await surface.getByRole('button', { name: 'Open Brief.md' }).click()
    await expect(f.page.locator('[data-markdown-preview]')).toContainText('Launch plan')
  })

  await test.step('return to chat and open the map', async () => {
    await focusPanel(f, panelId)
    // Wait for both the canvas and the shared window registry to drop the
    // closed panel so the card must place a fresh one.
    const map = await f.page.evaluate(() => {
      const api = window.__cateE2E!
      const id = api.panelIdsOfType('map')[0]
      api.closePanel(id)
      return id
    })
    expect(map).toBeTruthy()
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.windowPanelRoutes()
      .some(route => route.panelId === id), map)).toBe(false)
    await expect(f.page.getByRole("region",{name:"Map",exact:true})).toHaveCount(0)
    await surface.getByRole('button', { name: 'Open Milestones' }).click()
    await expect(f.page.locator('[data-ghost-candidate]').first()).toBeVisible()
    await f.page.keyboard.press('Enter')
    await expect(f.page.getByRole('region', { name: 'Map', exact: true })).toContainText('Ship in June')
  })
})
