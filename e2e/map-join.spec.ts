// Map join and the question slideout — an agent's join request is non-blocking and answered in the slideout, and the map's panes stay usable beside a question — Phase 5B.2 (REQ-044), Phase 15d (REQ-030, REQ-043)
// Test Plans: map-panel §4.2.27, panel-consistency §4.6.1
// The map fixture (fixtures/map-test.ts), one app per test, with the actor terminal "Map Owner";
// the joining agent is a second terminal ("Guest"). Agent work is real `cooperate` CLI runs (runCate
// fails on a non-zero exit). The board's join is kanban.spec.ts (T-E-5.1.06, covers T-E-039).

import { panelTitle } from './fixtures/window-tabs'
import path from 'node:path'
import { test, expect } from './fixtures/map-test'
import { face, tree } from './fixtures/map-app'
import { readMapFiles } from './fixtures/map'
import { runCate, runInCateTerminal, cate } from './fixtures/workspace-cli-terminal'

test('T-E-5B.2.19 an agent\'s map join waits in Needs Input without blocking it, and Accept in the slideout lets it write', async ({
  mapFixture: f,
}) => {
  const guest = await f.terminalActor('Guest')
  const map = await f.create('Shared map', ['--visibility', 'workspace'])
  const request = JSON.parse(
    await runCate(
      f.page,
      guest.terminal,
      'map',
      'join',
      map.id,
      '--narrative',
      'I can verify the evidence',
      '--json',
    ),
  )
  const row = f.page
    .getByRole('region', { name: 'Needs Input', exact: true })
    .locator(`[data-interrupt-id="${request.interruptId}"]`)
  await expect(row).toContainText('I can verify the evidence')
  expect(
    JSON.parse(
      await runCate(f.page, guest.terminal, 'agent', 'whoami', '--json'),
    ).id,
  ).toBe(guest.actor.id)
  await row.getByRole('button', { name: /Reveal/ }).click()
  const form = f.page
    .getByRole('dialog')
    .filter({ hasText: 'I can verify the evidence' })
  await expect(form).toHaveAttribute('data-question-slideout', /.+/)
  await expect(f.page.locator('[data-participation-request]')).toHaveCount(0)
  await expect(
    form.getByRole('button', { name: 'Accept', exact: true }),
  ).toBeVisible()
  await form.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(row).toHaveCount(0)
  await expect
    .poll(
      async () =>
        (await readMapFiles(path.join(f.workspace, map.path))).map.participants,
    )
    .toContain(guest.actor.id)
  await runCate(
    f.page,
    guest.terminal,
    'map',
    'add',
    '--map',
    map.id,
    '--parent',
    'root',
    '--title',
    'Joined successfully',
  )
  // The accepted guest's write lands in the map (runCate above also requires exit 0).
  await expect
    .poll(async () => (await readMapFiles(path.join(f.workspace, map.path))).nodes.map((n) => n.frontmatter.title))
    .toContain('Joined successfully')
})

test('T-E-053 a map\'s node details and settings sheet open beside its question slideout, and answering leaves the sheet open', async ({
  mapFixture: f,
}) => {
  // The slideout opens beside the map only with room for it: a full-width canvas.
  await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', true))
  // Record the panels the window reports, so the ask below waits until the map is reported.
  await f.page.evaluate(() => {
    const state = window as unknown as { __reportedPanels: string[] }
    state.__reportedPanels = []
    window.electronAPI.onWindowPanelsChanged((panels) => {
      state.__reportedPanels = panels.map((p) => p.panelId)
    })
  })
  await tree(f)
  const panel = f.mapPanel()
  const panelId = await panel.evaluate(
    (el) => el.closest('[data-panel-host]')!.getAttribute('data-panel-host')!,
  )
  await f.page.evaluate(
    ({ panelId, terminal }) => {
      const h = window.__cateE2E!
      h.resetViewport()
      h.moveNode(h.nodeForPanel(panelId)!, { x: 320, y: 100 })
      h.resizeNode(h.nodeForPanel(panelId)!, { width: 640, height: 500 })
      h.moveNode(terminal, { x: 320, y: 700 })
    },
    { panelId, terminal: f.terminal },
  )
  await f.page.waitForFunction(
    (id) =>
      (window as unknown as { __reportedPanels: string[] }).__reportedPanels.includes(id),
    panelId,
  )

  // The agent asks about the map; its question opens in the slideout, outside the map.
  let earlyResult: unknown
  const asking = runInCateTerminal(
    f.page,
    f.terminal,
    cate('ask', 'Review this map', '--panel', panelId),
    60000,
  )
  void asking.then(
    (result) => {
      earlyResult = result
    },
    (error) => {
      earlyResult = String(error)
    },
  )
  const sheet = f.page.locator('[data-question-slideout]')
  // An ask that ends before the slideout shows is reported here instead of a bare timeout.
  await expect
    .poll(async () => earlyResult ?? (await sheet.count()) > 0)
    .toBe(true)
  await expect(sheet).toHaveAttribute('data-placement', 'outside')
  const before = await panel.boundingBox()

  await test.step('node details open and close beside the slideout', async () => {
    await face(f, 'Beta').click()
    await expect(
      panel.getByRole('complementary', { name: 'Node details' }),
    ).toBeVisible()
    await expect(sheet).toBeVisible()
    expect(await panel.boundingBox()).toEqual(before)
    await panel.getByRole('button', { name: 'Close node details' }).click()
    await expect(
      panel.getByRole('complementary', { name: 'Node details' }),
    ).toHaveCount(0)
  })

  await test.step('the settings sheet opens beside the slideout, and the map keeps its box', async () => {
    await panelTitle(panel).getByRole('button', { name: 'Map settings', exact: true }).click()
    await expect(panel.locator('[data-settings-sheet]')).toBeVisible()
    await expect(sheet).toBeVisible()
    expect(await panel.boundingBox()).toEqual(before)
  })

  await test.step('answering closes the slideout and leaves the settings sheet open', async () => {
    await sheet.getByRole('textbox').fill('Keep the sources')
    await sheet.getByRole('button', { name: 'Send', exact: true }).click()
    expect((await asking).output).toContain('Keep the sources')
    await expect(sheet).toHaveCount(0)
    await expect(panel.locator('[data-settings-sheet]')).toBeVisible()
  })
})
