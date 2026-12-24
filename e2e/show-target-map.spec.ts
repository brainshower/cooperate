// Show target — an agent shows a map item in the running app.
// NO-TRACE: contract test for the requested agent show-target capability.

import { test, expect } from './fixtures/map-test'
import { runCate } from './fixtures/workspace-cli-terminal'

test('AUX-show-target-02 an agent brings a map item into view and selects it', async ({ mapFixture: f }) => {
  const map = await f.create()
  const node = await f.add(map.id, 'Show this map item')
  await f.showPanel()

  const result = JSON.parse(await runCate(f.page, f.terminal, 'show', 'map', map.id, node.id, '--json')) as { panelShown: boolean; targetShown: boolean }
  expect(result).toMatchObject({ panelShown: true, targetShown: true })
  // data-node-face and data-node-id are the map's stable item identity attributes.
  const face = f.mapPanel().locator(`[data-node-face][data-node-id="${node.id}"]`)
  await expect(face).toHaveAttribute('aria-selected', 'true')
  await expect(face).toBeInViewport()
})

test('AUX-show-target-05 an item added after the map was last open is shown and selected when the map reopens', async ({ mapFixture: f }) => {
  // Arrange: the map was shown once and closed; the window keeps its copy of the map as it was then.
  const map = await f.create()
  await f.add(map.id, 'Already there')
  const first = await f.showPanel()
  await f.page.evaluate(panelId => window.__cateE2E!.closePanel(panelId), first.panelId)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('map'))).toEqual([])
  // The CLI routes show through main's panel inventory.
  await expect.poll(() => f.page.evaluate(panelId =>
    window.__cateE2E!.windowPanelRoutes().some(panel => panel.panelId === panelId), first.panelId)).toBe(false)
  const added = await f.add(map.id, 'Added while closed')

  const result = JSON.parse(await runCate(f.page, f.terminal, 'show', 'map', map.id, added.id, '--json')) as { panelShown: boolean; targetShown: boolean }
  expect(result).toMatchObject({ panelShown: true, targetShown: true })
  await expect(f.mapPanel().locator(`[data-node-face][data-node-id="${added.id}"]`)).toHaveAttribute('aria-selected', 'true')
})
