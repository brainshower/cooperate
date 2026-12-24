// Map search selects and reveals a match, closes details, and returns keyboard focus — Phase 5B (REQ-024).
// Test Plan: map-panel §4.1.8
// The map fixture seeds two nodes through the CLI. The user opens search with its shortcut,
// clicks a result and opens the selected node with Enter.
import { test, expect } from './fixtures/map-test'

test('AUX-map-search-parity map search selects and reveals a result without opening details', async ({ mapFixture: f }) => {
  const map = await f.create()
  const source = await f.add(map.id, 'Source')
  const destination = await f.add(map.id, 'Search destination')
  const { nodeId, panelId } = await f.showPanel()
  const panel = f.mapPanel()
  await panel.locator(`[data-node-id="${source.id}"]`).click()
  await expect(f.page.getByRole('complementary', { name: 'Node details' })).toBeVisible()
  await panel.press('ControlOrMeta+f')
  await f.page.getByRole('textbox', { name: 'Search cards', exact: true }).fill('Search destination')
  await f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option').filter({ hasText: 'Search destination' }).click()
  await expect(f.page.getByRole('listbox', { name: 'Search results' })).toHaveCount(0)
  await expect(f.page.getByRole('complementary', { name: 'Node details' })).toHaveCount(0)
  const target = panel.locator(`[data-node-id="${destination.id}"]`)
  await expect(target).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => target.evaluate(element => {
    const card = element.getBoundingClientRect()
    const container = element.closest('[data-map-scroll]')!.getBoundingClientRect()
    return card.bottom > container.top && card.top < container.bottom && card.right > container.left && card.left < container.right
  })).toBe(true)
  await expect(panel).toBeFocused()
  await expect(f.page.locator(`[data-node-id="${nodeId}"][data-node-active]`)).toHaveAttribute('data-node-active', 'true')
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(panelId)
  await f.page.keyboard.press('Enter')
  await expect(f.page.getByRole('complementary', { name: 'Node details' })
    .getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Search destination')
})
