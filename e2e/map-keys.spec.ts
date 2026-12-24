// Map keys — no forward on Cmd/Ctrl+], and the two-press release shortcut on the map and the board — Phase 5B.2 (REQ-021), Phase 5B.3 (REQ-051)
// Test Plan: map-panel §4.2.13, §4.3.6
// T-E-5B.2.07 uses mapFixture with the seeded map of fixtures/map-app.ts `tree()`. T-E-5B.3.06
// runs once per panel kind on the handoff fixture (fixtures/handoff.ts: a map or board owned by
// a faux-provider agent); its app is closed in afterEach so a failure keeps its evidence. Keys
// are real Playwright key presses on the panel.

import { test as handoffTest } from '@playwright/test'
import { test, expect } from './fixtures/map-test'
import { panelTitle } from './fixtures/window-tabs'
import { chooseMapControl, mapPath, tree, face, view } from './fixtures/map-app'
import type { handoffFixture as HandoffFixture } from './fixtures/handoff'

let handoff: Awaited<ReturnType<typeof HandoffFixture>> | undefined

handoffTest.afterEach(async () => { await handoff?.close(); handoff = undefined })

test('T-E-5B.2.07 Cmd/Ctrl+] has no forward behavior', async ({
  mapFixture: f,
}) => {
  await tree(f)
  await face(f, 'Alpha').dblclick()
  await chooseMapControl(f, 'Back')
  await expect(panelTitle(f.mapPanel()).locator('[aria-label="Back"]')).toHaveCount(0)
  const before = await view(f)
  await f.mapPanel().press('Meta+]')
  expect(await view(f)).toEqual(before)
  await f.mapPanel().press('Control+]')
  expect(await view(f)).toEqual(before)
  // A key with a visible effect, pressed after both: once Levels 3 shows, anything `]` did has
  // rendered too. The drilled view (Alpha) is still not back, and Back is still absent.
  await f.mapPanel().press('3')
  await expect(
    panelTitle(f.mapPanel()).locator('[aria-label="Levels"]').getByRole('button', { name: '3', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(mapPath(f)).toHaveText(before.path ?? '')
  await expect(panelTitle(f.mapPanel()).locator('[aria-label="Back"]')).toHaveCount(0)
})

for (const kind of ['map', 'board'] as const) {
  handoffTest(`T-E-5B.3.06 ${kind}: Cmd/Ctrl+Shift+Enter opens the release row and a second press sends`, async () => {
    const { handoffFixture } = await import('./fixtures/handoff')
    const f = handoff = await handoffFixture(kind)
    await f.comment(f.ids[0], 'Keyboard handoff')
    await f.panel().press('Meta+Shift+Enter')
    await expect(f.panel().getByRole('textbox', { name: 'Release note' })).toBeFocused()
    expect((await f.history()).filter(event => event.action === 'handoff-released')).toHaveLength(0)
    await f.page.keyboard.press('Meta+Shift+Enter')
    await expect(f.panel().locator('[data-pending-strip="outgoing"]')).toHaveCount(0)
    await expect.poll(async () => (await f.history()).filter(event => event.action === 'handoff-released' && event.delivery === 'sent').length).toBe(1)
    await f.comment(f.ids[1], 'Control shortcut handoff')
    await f.panel().press('Control+Shift+Enter')
    await expect(f.panel().getByRole('textbox', { name: 'Release note' })).toBeFocused()
    expect((await f.history()).filter(event => event.action === 'handoff-released' && event.delivery === 'sent')).toHaveLength(1)
    await f.page.keyboard.press('Control+Shift+Enter')
    await expect(f.panel().locator('[data-pending-strip="outgoing"]')).toHaveCount(0)
    await expect.poll(async () => (await f.history()).filter(event => event.action === 'handoff-released' && event.delivery === 'sent').length).toBe(2)
  })
}
