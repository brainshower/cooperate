// Agent-created map — a map an agent creates opens beside it, outlives its panel, and still informs — Phase 5B.2 (REQ-046)
// Test Plan: map-panel §4.2.28
// The map fixture (fixtures/map-test.ts), one app per test. The creating agent is the fixture's
// actor terminal "Map Owner" running `cooperate map create`. Placement is read from the canvas
// harness (node origin and size); focus from the map window's unfocused overlay, which takes
// pointer events while the window is not focused. The inform is the Phase 4 record in
// cate-agent/interrupts.json.

import { panelTitle } from './fixtures/window-tabs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures/map-test'
import { bringNodeIntoView } from './fixtures/electron-app'

test('T-E-5B.2.20 created map lands immediately right of creator at Levels 2 without stealing focus', async ({
  mapFixture: f,
}) => {
  const source = await f.page.evaluate(
    (id) => window.__cateE2E!.nodes().find((n) => n.id === id)!,
    f.terminal,
  )
  await f.create()
  await expect(f.mapPanel()).toBeVisible()
  const id = await f
    .mapPanel()
    .evaluate(
      (el) => el.closest('[data-node-id]')!.getAttribute('data-node-id')!,
    )
  const map = await f.page.evaluate(
    (id) => window.__cateE2E!.nodes().find((n) => n.id === id)!,
    id,
  )
  expect(map.origin.y).toBe(source.origin.y)
  expect(map.origin.x).toBeGreaterThan(source.origin.x + source.size.width)
  expect(map.origin.x).toBeLessThanOrEqual(
    source.origin.x + source.size.width + 40,
  )
  await expect(
    panelTitle(f.mapPanel()).locator('[aria-label="Levels"] [aria-pressed="true"]'),
  ).toHaveText('2')
  expect(
    await f.page
      .locator(`[data-node-id="${id}"] [data-unfocused-overlay]`)
      .evaluate((el) => getComputedStyle(el).pointerEvents),
  ).not.toBe('none')
})

test('T-E-5B.2.21 closing creator panel leaves the map open', async ({
  mapFixture: f,
}) => {
  await f.create()
  await f.add('Plan', 'Independent thought')
  await expect(f.mapPanel()).toBeVisible()
  await bringNodeIntoView(f.page, f.terminal, { x: 360, y: 150 })
  f.page.on('dialog', (dialog) => dialog.accept())
  await f.page
    .locator(`[data-node-id="${f.terminal}"]`)
    .getByTestId('window-close')
    .click({ position: { x: 2, y: 16 } })
  await expect(f.page.locator(`[data-node-id="${f.terminal}"]`)).toHaveCount(0)
  await expect(f.mapPanel()).toHaveCount(1)
  await f.showPanel()
  await expect(f.mapPanel()).toContainText('Independent thought')
})

test('T-E-5B.2.22 Phase 4 inform persists even though a map panel opened', async ({
  mapFixture: f,
}) => {
  await f.create('Informed map')
  await expect(f.mapPanel()).toBeVisible()
  const records = () =>
    JSON.parse(
      readFileSync(path.join(f.userData, 'agent/interrupts.json'), 'utf8'),
    )
  await expect
    .poll(records)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'inform',
          source: 'notify',
          narrative: 'Created map Informed map',
          actor: expect.objectContaining({ id: f.actor.id }),
        }),
      ]),
    )
})
