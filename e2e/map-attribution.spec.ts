// Map attribution — who created a node, named in its details and never on the cards, after another actor edits it — Phase 5B.2 (REQ-022)
// Test Plan: map-panel §4.2.14
// The map fixture (fixtures/map-test.ts), one app per test, with the actor terminal "Map Owner",
// which creates the map and its nodes; the person then edits one. Since bfc9a3df the creator
// is shown in the node details pane, never on the card face (REQ-022, revised 2026-11-15).

import { test, expect } from './fixtures/map-test'
import { face } from './fixtures/map-app'
import { runCate } from './fixtures/workspace-cli-terminal'

test('T-E-5B.2.08 after the person edits an agent\'s node, no card shows attribution and the details name the agent as creator', async ({
  mapFixture: f,
}) => {
  const map = await f.create()
  await f.add(map.id, 'First claim')
  await f.add(map.id, 'Second claim')
  await f.showPanel()
  const panel = f.mapPanel()
  const details = panel.getByRole('complementary', { name: 'Node details' })

  await test.step('the agent\'s cards show no attribution', async () => {
    await expect(panel.locator('[data-node-face]')).toHaveCount(2)
    await expect(panel.locator('[data-attribution]')).toHaveCount(0)
  })

  await test.step('inviting a reader who writes nothing adds no attribution to the cards and leaves the creator in the details', async () => {
    const guest = await f.terminalActor('Reader')
    await runCate(
      f.page,
      f.terminal,
      'map',
      'invite',
      map.id,
      '--actor',
      guest.actor.id,
    )
    await f.showPanel()
    await expect(panel.locator('[data-node-face] [data-attribution]')).toHaveCount(0)
    await face(f, 'Second claim').click()
    await expect(details.locator('[data-attribution]')).toHaveText('Created by Map Owner')
  })

  await test.step('the person renames a node from its details', async () => {
    await face(f, 'First claim').click()
    const title = details.getByRole('textbox', { name: 'Title', exact: true })
    await expect(title).toHaveValue('First claim')
    await title.fill('Human revision')
    await title.press('ControlOrMeta+Enter')
    await expect(face(f, 'Human revision')).toBeVisible()
  })

  await test.step('no card shows attribution, and the details still name the agent as creator', async () => {
    // bfc9a3df moved creator attribution off map cards and into the node details pane.
    await expect(panel.locator('[data-node-face] [data-attribution]')).toHaveCount(0)
    // The creator stays the agent that created the node, not the person who edited it.
    await expect(details.locator('[data-attribution]')).toHaveText('Created by Map Owner')
  })
})
