// Board handoff — the pending strip, Release and Review on a board — Phase 5B (REQ-048); Phase 18.2 Artifacts (REQ-029)
// Test Plans: map-panel §4.3.3, artifacts §4.7.2
// The board's side of the shared pending strip, through a real owner agent (scripted faux
// provider) and the CLI. The map's side is map-handoff.spec.ts (T-E-5B.3.01, .03, .04, .05, .07).
// One app per test (the handoff fixture), closed in afterEach so a failure keeps its evidence.

import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from '@playwright/test'
import { handoffFixture } from './fixtures/handoff'

let fixture: Awaited<ReturnType<typeof handoffFixture>> | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

test('T-E-5B.3.02 a board\'s pending strip counts the changes, and release and review complete the handoff', { annotation: { type: 'covers', description: 'T-E-034' } }, async () => {
  const f = fixture = await handoffFixture('board')
  const outgoing = f.panel().locator('[data-pending-strip="outgoing"]')

  await test.step('ten human comments show in the outgoing strip, and nothing reaches the agent', async () => {
    for (let i = 0; i < 10; i++) await f.comment(f.ids[i % 3], `Human comment ${i}`)
    await expect(outgoing).toContainText('10 changes')
    // T-E-034 (Artifacts INV-08): the board's strip is as it was: the count with its hint, Review, the caret and the breakdown.
    await expect(outgoing.locator('[data-pending-summary]')).toHaveText('10 changes since Handoff Owner last looked · 10 repliesReviewRelease')
    await expect(outgoing.getByRole('button', { name: 'Review', exact: true })).toBeVisible()
    await expect(outgoing.getByRole('button', { name: 'Release', exact: true })).toBeVisible()
    expect(await f.prompt()).toBe('')
    expect((await f.history()).filter(event => event.action === 'handoff-released')).toHaveLength(0)
  })

  await test.step('expanding the strip lists each of the ten changes', async () => {
    await expect(outgoing.locator('[data-pending-breakdown]')).toHaveCount(0)
    await outgoing.getByRole('button', { name: 'Expand outgoing changes' }).click()
    const changes = outgoing.locator('[data-pending-verb]')
    await expect(changes).toHaveCount(10)
    expect(await changes.evaluateAll(rows => rows.map(row => row.getAttribute('data-pending-verb')))).toEqual(Array(10).fill('commented'))
  })

  await test.step('Escape in the release note cancels the release and leaves the board usable', async () => {
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await expect(f.panel().getByRole('textbox', { name: 'Release note' })).toBeFocused()
    await expect(f.page.getByRole('dialog')).toHaveCount(0)
    await f.page.keyboard.press('Escape')
    await expect(f.panel().getByRole('textbox', { name: 'Release note' })).toHaveCount(0)
    await expect(f.panel().getByRole('complementary', { name: 'Card details' })).toBeVisible()
    await expect.poll(() => f.panel().evaluate(panel => {
      const overlay = panel.closest('[data-node-id]')?.querySelector('[data-unfocused-overlay]')
      return !overlay || getComputedStyle(overlay).pointerEvents === 'none'
    })).toBe(true)
    expect((await f.history()).filter(event => event.action === 'handoff-released')).toHaveLength(0)
  })

  await test.step('Release with a note sends the brief to the owner and clears the strip', async () => {
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await f.panel().getByRole('textbox', { name: 'Release note' }).fill('Check the evidence')
    await f.page.keyboard.press('Enter')
    await expect(outgoing).toHaveCount(0)
    await expect.poll(() => f.prompt()).toContain('Check the evidence')
    // The brief the agent reads is the same one, behind the line that keeps it out of the chat (REQ-029.8).
    expect(await f.prompt()).toMatch(new RegExp(`^<cate-release-brief kind="board" id="${f.record.id}"/>\\nreview-released\\nboard: `))
    expect(await f.prompt()).toMatch(/^changes:\s+10 commented$/m)
    expect(await f.prompt()).toMatch(/^next:\s+board_changes\(/m)
    await expect.poll(async () => (await f.history()).filter(event => event.action === 'handoff-released' && event.delivery === 'sent').length).toBe(1)
  })

  await test.step('the agent\'s replies arrive as an incoming strip that Review steps through card by card', async () => {
    await f.apply()
    await f.showPanel()
    const incoming = f.panel().locator('[data-pending-strip="incoming"]')
    await expect(incoming).toBeVisible()
    await expect(panelTitle(f.panel()).getByRole('button', { name: 'Needs You', exact: true })).toBeVisible()
    await expect.poll(() => f.panel().evaluate(panel => panel.closest('[data-node-id]')?.classList.contains('interrupt-await'))).toBe(true)
    await expect(f.page.locator('[data-interrupt-id]').filter({ hasText: 'changes ready to review' })).toHaveCount(0)
    await expect(f.panel().locator('[data-card-id][data-handoff-accent="true"]')).toHaveCount(3)
    for (const title of ['Alpha', 'Beta', 'Gamma']) {
      await incoming.getByRole('button', { name: 'Review', exact: true }).click()
      await expect(f.panel().getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title)
    }
    await expect(incoming).toHaveCount(0)
    await expect(f.panel().locator('[data-handoff-accent="true"]')).toHaveCount(0)
    await expect(f.panel().locator('[data-thread-marker]').first()).toBeVisible()
  })

  await test.step('a second release without a note sends only the new change', async () => {
    await f.comment(f.ids[0], 'One more pass')
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await f.page.keyboard.press('Enter')
    await expect(outgoing).toHaveCount(0)
    await expect.poll(async () => (await f.history()).filter(event => event.action === 'handoff-released' && event.delivery === 'sent').length).toBe(2)
    await expect.poll(() => f.prompt()).toMatch(/changes:\s+1 commented/)
    expect(await f.prompt()).not.toMatch(/^note:/m)
  })
})
