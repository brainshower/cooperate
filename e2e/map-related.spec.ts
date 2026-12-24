// Map related jump — following a related row re-roots at the target's grandparent, selects it, and Back returns — Phase 5B.2 (REQ-033, REQ-021)
// Test Plan: map-panel §4.2.19
// One app (mapFixture) with the seeded map of fixtures/map-app.ts `tree()`; the link Beta ↔
// Target is made with `cooperate map link`, then followed from Beta's details pane with the mouse.

import { test, expect } from './fixtures/map-test'
import { chooseMapControl, mapPath, tree, face, view } from './fixtures/map-app'
import { runCate } from './fixtures/workspace-cli-terminal'

test('T-E-5B.2.15 related jump reveals target at grandparent and pushes actual view', async ({
  mapFixture: f,
}) => {
  await tree(f)
  await runCate(f.page, f.terminal, 'map', 'link', 'nod_000002', 'nod_000008')
  await face(f, 'Alpha').dblclick()
  await expect(mapPath(f)).toContainText('Alpha')
  const before = await view(f)
  await face(f, 'Beta').click()
  await f
    .mapPanel()
    .locator('[data-related-row]')
    .getByRole('button', { name: 'Target', exact: true })
    .click()
  await expect(mapPath(f)).toContainText('Other')
  await expect(face(f, 'Target')).toHaveAttribute('aria-selected', 'true')
  await expect(face(f, 'Lateral')).toHaveAttribute('data-chrome', 'section')
  await chooseMapControl(f, 'Back')
  await expect.poll(() => view(f)).toEqual({
    ...before,
    nodes: before.nodes.map((n) => ({
      ...n,
      selected: n.id === 'nod_000002' ? 'true' : 'false',
    })),
  })
})
