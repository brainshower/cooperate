// Map handoff — nothing reaches the owner until Release, the release row's three gestures, the full review loop, and an ended owner — Phase 5B.3 (REQ-047, REQ-051, REQ-052, REQ-053)
// Test Plan: map-panel §4.3.2, §4.3.6, §4.3.7, §4.3.8
// The map's side of the shared pending strip, through a real owner agent (scripted faux
// provider, fixtures/handoff.ts) and the CLI. The board's side is board-handoff.spec.ts
// (T-E-5B.3.02). One app per test, closed in afterEach so a failure keeps its evidence.
// Set CATE_HANDOFF_EVIDENCE to a folder to save the strip's screenshots (local evidence only).

import fs from 'node:fs/promises'
import path from 'node:path'
import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from '@playwright/test'
import { handoffFixture } from './fixtures/handoff'

let fixture: Awaited<ReturnType<typeof handoffFixture>> | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

async function capture(f: NonNullable<typeof fixture>, name: string) {
  const folder = process.env.CATE_HANDOFF_EVIDENCE
  if (!folder) return
  await fs.mkdir(folder, { recursive: true })
  await f.panel().screenshot({ path: path.join(folder, `${name}.png`) })
}

test('T-E-5B.3.07 map release and review complete the handoff', { annotation: { type: 'covers', description: 'T-E-5B.3.01, T-E-5B.3.03, T-E-5B.3.04, T-E-5B.3.05' } }, async () => {
  const f = fixture = await handoffFixture('map')
  const outgoing = f.panel().locator('[data-pending-strip="outgoing"]')

  await test.step('ten human comments accumulate in the strip, and nothing reaches the agent', async () => {
    for (let i = 0; i < 10; i++) await f.comment(f.ids[i % 3], `Human comment ${i}`)
    await expect(outgoing).toContainText('10 changes')
    expect(await f.prompt()).toBe('')
    expect((await f.history()).filter(event => event.action === 'handoff-released')).toHaveLength(0)
    await expect(outgoing.locator('[data-pending-breakdown]')).toHaveCount(0)
    await outgoing.getByRole('button', { name: 'Expand outgoing changes' }).click()
    await expect(outgoing.locator('[data-pending-verb]')).toHaveCount(10)
    expect(await outgoing.locator('[data-pending-verb]').evaluateAll(rows => rows.map(row => row.getAttribute('data-pending-verb')))).toEqual(Array(10).fill('commented'))
    await capture(f, '01-map-outgoing-expanded')
  })

  await test.step('Release then Escape closes the row and sends nothing', async () => {
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await expect(f.panel().getByRole('textbox', { name: 'Release note' })).toBeFocused()
    await expect(f.page.getByRole('dialog')).toHaveCount(0)
    await f.page.keyboard.press('Escape')
    await expect(f.panel().getByRole('textbox', { name: 'Release note' })).toHaveCount(0)
    await expect(f.panel().getByRole('complementary', { name: 'Node details' })).toBeVisible()
    await expect.poll(() => f.panel().evaluate(panel => {
      const overlay = panel.closest('[data-node-id]')?.querySelector('[data-unfocused-overlay]')
      return !overlay || getComputedStyle(overlay).pointerEvents === 'none'
    })).toBe(true)
    expect((await f.history()).filter(event => event.action === 'handoff-released')).toHaveLength(0)
  })

  await test.step('Release, a note and Enter send the release with the note', async () => {
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await f.panel().getByRole('textbox', { name: 'Release note' }).fill('Check the evidence')
    await capture(f, '02-map-release-note')
    await f.page.keyboard.press('Enter')
    await expect(outgoing).toHaveCount(0)
    await expect.poll(() => f.prompt()).toContain('Check the evidence')
    await expect.poll(async () => (await f.history()).filter(event => event.action === 'handoff-released' && event.delivery === 'sent').length).toBe(1)
  })

  await test.step('the agent\'s changeset marks three nodes, and Review walks and clears them', async () => {
    await f.apply()
    await f.showPanel()
    const incoming = f.panel().locator('[data-pending-strip="incoming"]')
    await expect(incoming).toBeVisible()
    await expect(panelTitle(f.panel()).getByRole('button', { name: 'Needs You', exact: true })).toBeVisible()
    await expect.poll(() => f.panel().evaluate(panel => panel.closest('[data-node-id]')?.classList.contains('interrupt-await'))).toBe(true)
    await expect(f.page.locator('[data-interrupt-id]').filter({ hasText: 'changes ready to review' })).toHaveCount(0)
    await expect(f.panel().locator('[data-node-face][data-handoff-accent="true"]')).toHaveCount(3)
    await expect(incoming.locator('[data-pending-breakdown]')).toHaveCount(0)
    await incoming.getByRole('button', { name: 'Expand incoming changes' }).click()
    await capture(f, '03-map-incoming-expanded')
    for (const title of ['Alpha', 'Beta', 'Gamma']) {
      await incoming.getByRole('button', { name: 'Review', exact: true }).click()
      await expect(f.panel().getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title)
    }
    await expect(incoming).toHaveCount(0)
    await expect(f.panel().locator('[data-handoff-accent="true"]')).toHaveCount(0)
    await expect(f.panel().locator('[data-thread-marker]').first()).toBeVisible()
    await capture(f, '04-map-review-cleared')
  })

  await test.step('Release then Enter sends with no note', async () => {
    await f.comment(f.ids[0], 'One more pass')
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await f.page.keyboard.press('Enter')
    await expect(outgoing).toHaveCount(0)
    await expect.poll(async () => (await f.history()).filter(event => event.action === 'handoff-released' && event.delivery === 'sent').length).toBe(2)
    await expect.poll(() => f.prompt()).toMatch(/changes:\s+1 commented/)
    expect(await f.prompt()).not.toMatch(/^note:/m)
  })
})

test('T-E-5B.3.08 ended map owner without spawn configuration asks the human and preserves the release on Escape', async () => {
  const f = fixture = await handoffFixture('map')
  await f.comment(f.ids[0], 'Review after the owner ends')
  const configPath = path.join(f.workspace, 'handoff/map.yaml')
  const { parse } = await import('yaml')
  const config = parse(await fs.readFile(configPath, 'utf8'))
  expect(config.owner_role ?? null).toBeNull(); expect(config.owner_model ?? null).toBeNull()
  expect(await f.page.evaluate(async id => (await window.electronAPI.actorList()).some(actor => actor.id === id), config.owner)).toBe(true)
  await f.page.evaluate(() => window.electronAPI.agentDispose('handoff-owner'))
  // actorList exposes active actors only; disposal ends and removes this owner.
  await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.actorList()).some(actor => actor.id === id), config.owner)).toBe(false)
  const outgoing = f.panel().locator('[data-pending-strip="outgoing"]')
  await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
  await f.panel().getByRole('textbox', { name: 'Release note' }).press('Enter')
  const form = f.page.getByRole('form', { name: 'Choose release owner' })
  await expect(form).toBeVisible()
  await expect(f.page.getByRole('alert')).toHaveCount(0)
  await expect(form.getByRole('combobox', { name: 'Owner role' })).toBeVisible()
  await form.getByRole('combobox', { name: 'Owner role' }).press('Escape')
  await expect(form).toHaveCount(0)
  await expect(outgoing).toContainText('1 change')
  expect((await f.history()).filter(event => event.action === 'handoff-released')).toHaveLength(0)
})
