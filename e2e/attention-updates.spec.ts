// Board and Map attention — an agent's unsolicited changes show a quiet "Updated" signal; an agent's reply to the person's comment needs attention until the person opens it, independently of Mark seen — Phase 15 (REQ-045)
// Test Plan: panel-consistency §4.3.5
// Shipped in 13bd729b ("Separate actionable attention from Board and Map updates"); the requirement was added after the phase.
// One handoff fixture per surface (fixtures/handoff.ts, a board or a map owned by a faux-Pi
// agent); the same journey runs once for the board and once for the map. Agent changes are
// written through the fixture terminal's `cooperate` CLI (`apply`); the person's comment is
// typed in the details pane. The canvas glow is read from the window's `interrupt-await`
// class, sidebar signals from the Windows section rows.

import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from '@playwright/test'
import { handoffFixture } from './fixtures/handoff'

let f: Awaited<ReturnType<typeof handoffFixture>> | undefined

test.afterEach(async () => { await f?.close(); f = undefined })

for (const kind of ['board', 'map'] as const) {
  test(`T-E-046 ${kind}: updates stay quiet; replies need attention independently of Mark seen`, async () => {
    f = await handoffFixture(kind)
    const fixture = f
    const panel = fixture.panel()
    const updated = panelTitle(panel).getByRole('button', { name: 'Updated', exact: true })
    const needsYou = panelTitle(panel).getByRole('button', { name: 'Needs You', exact: true })
    const glowing = () => panel.evaluate(element => element.closest('[data-node-id]')?.classList.contains('interrupt-await'))
    const closeDetails = panel.getByRole('button', { name: kind === 'board' ? 'Close card details' : 'Close node details' })
    const markSeen = panel.locator('[data-pending-strip="incoming"]').getByRole('button', { name: 'Mark seen' })

    await test.step('unsolicited agent comments show Updated, not Needs You, in the window and the sidebar', async () => {
      await fixture.apply()
      await fixture.showPanel()
      await expect(updated).toBeVisible()
      await expect(needsYou).toHaveCount(0)
      await expect.poll(glowing).toBe(false)
      // Window rows live in the sidebar's Windows section.
      await fixture.page.evaluate(() => window.__cateE2E!.showNavSection('windows'))
      await expect(fixture.page.locator('[data-workspace-contents] [data-panel-updated]')).toBeVisible()
    })

    await test.step('Updated opens the details pane, and Mark seen clears it', async () => {
      await updated.click()
      await expect(panel.getByRole('complementary', { name: kind === 'board' ? 'Card details' : 'Node details' })).toBeVisible()
      await closeDetails.click()
      await markSeen.click()
      await expect(updated).toHaveCount(0)
    })

    await test.step('an agent reply to the person\'s comment lights Needs You, the glow and the sidebar status', async () => {
      await fixture.comment(fixture.ids[0], 'Please review this finding')
      await closeDetails.click()
      await fixture.apply()
      await fixture.showPanel()
      await expect(needsYou).toBeVisible()
      await expect.poll(glowing).toBe(true)
      await expect(fixture.page.locator('[data-workspace-contents] [data-agent-status="needs-input"]')).toBeVisible()
    })

    await test.step('Mark seen leaves Needs You on', async () => {
      await markSeen.click()
      await expect(markSeen).toHaveCount(0)
      await expect(needsYou).toBeVisible()
    })

    await test.step('Needs You opens the replied-to item and clears every attention signal', async () => {
      await needsYou.click()
      await expect(panel.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Alpha')
      await expect(needsYou).toHaveCount(0)
      await expect.poll(glowing).toBe(false)
      await expect(fixture.page.locator('[data-workspace-contents] [data-agent-status="needs-input"]')).toHaveCount(0)
    })
  })
}
