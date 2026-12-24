// Map archived matches — a human search says how many archived nodes also match — Phase 5B.2 (REQ-040)
// Test Plan: map-panel §4.2.23
// The map fixture (fixtures/map-test.ts), one app per test, with the actor terminal "Map Owner".
// The nodes are added and archived with the real `cooperate map` CLI; the search is the panel's own
// (Cmd/Ctrl+F). Showing archived nodes in place is unit-tested (T-U-5B.2.103).

import { test, expect } from './fixtures/map-test'
import { runCate } from './fixtures/workspace-cli-terminal'

test('T-E-5B.2.18 human search reports archived matches beside live results', async ({
  mapFixture: f,
}) => {
  const map = await f.create()
  await f.add(map.id, 'Matching live')
  const hidden = await f.add(map.id, 'Matching archived')
  await runCate(f.page, f.terminal, 'map', 'archive', hidden.id)
  await f.showPanel()
  await f.mapPanel().press('ControlOrMeta+f')
  await f.page.getByRole('textbox', { name: 'Search cards', exact: true }).fill('Matching')
  // The hint is the paragraph under the results that holds its Show button (SearchField.tsx).
  const archivedHint = f.page.getByRole('listbox', { name: 'Search results' }).locator('p').filter({ hasText: '1 archived also match' })
  await expect(archivedHint).toContainText('1 archived also match')
  await expect(archivedHint.getByRole('button', { name: 'Show', exact: true })).toBeVisible()
  await expect(f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
  await expect(f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toContainText('Matching live')
})
