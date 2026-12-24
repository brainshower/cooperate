// Narrow Panels, Map — node details and the archive box in a 360 px map — Smaller feature, Phase A (REQ-003, REQ-007)
// Test Plan: narrow-panels §4.3
// The map fixture (fixtures/map-test.ts), one app, on the shared seeded tree (map-app.ts). The map
// is sized with the harness. Box positions are compared in the page because the layout is the objective.

import { test, expect } from './fixtures/map-test'
import { tree } from './fixtures/map-app'

test('T-E-002 a 360 px map fills with node details, keeps its place, shows a child, and archives from a box inside the panel', {
  annotation: [
    { type: 'requirement', description: 'REQ-003: When the user opens node details in a 360 px map, the map shall fill its content area with details.' },
    { type: 'requirement', description: 'REQ-003: When the user presses Escape from node details, the map shall return to the tree with its previous scroll position.' },
    { type: 'requirement', description: 'REQ-003: When the user chooses a child from node details, the map shall return to the tree with that child revealed and selected.' },
    { type: 'requirement', description: 'REQ-007: When the user requests to archive a node with children in a narrow map, the map shall show the confirmation inside the panel.' },
    { type: 'requirement', description: 'REQ-007: When the user cancels the archive confirmation, the map shall keep the node in the tree.' },
    { type: 'requirement', description: 'REQ-007: When the user confirms the archive, the map shall move the node out of the tree into the archive.' },
  ],
}, async ({ mapFixture: f }) => {
  await tree(f)
  const { nodeId } = await f.showPanel()
  const panel = f.page.getByTestId('map-panel')
  await f.page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 360, height: 580 }), nodeId)
  const scroll = panel.getByTestId('map-scroll')
  const pane = panel.getByTestId('map-node-details')
  const face = (title: string) => panel.getByTestId('node-face')
    .filter({ has: f.page.getByTestId('node-title').filter({ hasText: new RegExp(`^${title}$`) }) })
  const archive = () => pane.getByTestId('map-node-archive-action')
  const box = panel.getByTestId('map-archive-dialog')

  await test.step('details cover the map; Escape returns to the same place', async () => {
    await scroll.evaluate(element => { element.scrollLeft = 200 })
    await face('Other').click()
    await expect(pane).toBeVisible()
    const place = await scroll.evaluate(element => element.scrollLeft)
    expect(place).toBeGreaterThan(0)
    expect(await pane.boundingBox()).toStrictEqual(await scroll.boundingBox())
    await f.page.keyboard.press('Escape')
    await expect(pane).toHaveCount(0)
    expect(await scroll.evaluate(element => element.scrollLeft)).toBe(place)
    await expect(face('Other')).toHaveAttribute('aria-selected', 'true')
    await expect(panel).toBeFocused()
  })

  await test.step('choosing a child closes details and shows it', async () => {
    // Escape also steps out to the canvas, at any width; click back into the map.
    await f.showPanel()
    await face('Alpha').click()
    await pane.getByTestId('map-node-child').filter({ hasText: 'Beta' }).click()
    await expect(pane).toHaveCount(0)
    await expect(face('Beta')).toHaveAttribute('aria-selected', 'true')
    await expect(face('Beta')).toBeInViewport()
  })

  await test.step('the archive box opens over the details, inside the panel; Cancel keeps both', async () => {
    await face('Alpha').click()
    await archive().click()
    await expect(box).toBeVisible()
    const [inside, area] = await Promise.all([box.boundingBox(), scroll.boundingBox()])
    expect(inside!.y).toBeGreaterThan(area!.y)
    expect(inside!.x).toBeCloseTo(area!.x + 12, 0)
    expect(inside!.x + inside!.width).toBeCloseTo(area!.x + area!.width - 12, 0)
    expect(inside!.y + inside!.height).toBeCloseTo(area!.y + area!.height - 12, 0)
    await box.getByTestId('map-archive-cancel').click()
    await expect(box).toHaveCount(0)
    await expect(pane).toBeFocused()
    await expect(face('Alpha')).toHaveAttribute('aria-selected', 'true')
  })

  await test.step('confirming archives the node', async () => {
    await archive().click()
    await box.getByTestId('map-archive-confirm').click()
    await expect(face('Alpha')).toHaveCount(0)
    // Archived details stay open and offer Restore, at any width.
    await expect(pane.getByTestId('map-node-archive-action')).toHaveAccessibleName('Restore')
  })
})
