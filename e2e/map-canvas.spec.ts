// Map canvas — Levels, expand and drill, resize and scroll, back after a lateral jump, and what a close, a hide and a remount keep — Phase 5B.2 (REQ-016, REQ-017, REQ-019, REQ-020, REQ-021, REQ-023, REQ-025)
// Test Plan: map-panel §4.2.8, §4.2.9, §4.2.11, §4.2.12, §4.2.13, §4.2.15, §4.2.16
// One app per test (mapFixture, closed after the test so a failure keeps its evidence). Most
// tests seed the ragged five-tier map of fixtures/map-app.ts `tree()` (Alpha › Beta › Gamma ›
// Delta › Epsilon, Other › Lateral › Target, Loose) and open it with `cooperate map open`; gestures
// are real pointer and keyboard input on the panel. `view()` reads the breadcrumb, the pressed
// Levels button and every face's chrome, selection and caret state.
// The last three tests are T-E-5B.2.23 (REQ-023 AC 5): a hidden map (offscreen, another canvas
// tab, another workspace) keeps its view and unsent drafts until it is closed.

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures/map-test'
import { panelTitle } from './fixtures/window-tabs'
import { tree, face, level, view, reopen, mapPath, chooseMapControl, type MapFixture } from './fixtures/map-app'
import { readMapFiles } from './fixtures/map'
import { bringNodeIntoView } from './fixtures/electron-app'
import { runCate } from './fixtures/workspace-cli-terminal'

test('T-E-5B.2.01 Levels 2 to 3 to 2 restores the exact reading view', async ({
  mapFixture: f,
}) => {
  await tree(f)
  const before = await view(f)
  await level(f, 3)
  await expect(face(f, 'Gamma')).toBeVisible()
  await level(f, 2)
  await expect.poll(() => view(f)).toEqual(before)
})

test('T-E-5B.2.02 expansion leaves the column being read fixed', async ({
  mapFixture: f,
}) => {
  await tree(f)
  const before = await face(f, 'Other').boundingBox()
  const width = (await face(f, 'Beta').boundingBox())!.width
  await f
    .mapPanel()
    .getByRole('button', { name: 'Expand Beta', exact: true })
    .click()
  await expect(face(f, 'Gamma')).toBeVisible()
  expect(await face(f, 'Other').boundingBox()).toEqual(before)
  expect((await face(f, 'Beta').boundingBox())!.width).toBe(width)
})

test('T-E-5B.2.03 caret and drill gestures remain distinct', async ({
  mapFixture: f,
}) => {
  await tree(f)
  const breadcrumb = mapPath(f)
  const initial = await breadcrumb.textContent()
  await f
    .mapPanel()
    .getByRole('button', { name: 'Expand Beta', exact: true })
    .click()
  await expect(face(f, 'Gamma')).toBeVisible()
  await expect(breadcrumb).toHaveText(initial ?? '')
  await expect(
    panelTitle(f.mapPanel()).getByRole('button', { name: 'Back', exact: true, includeHidden: true }),
  ).toHaveCount(0)
  await face(f, 'Beta').dblclick()
  await expect(breadcrumb).toContainText('Beta')
  await expect(face(f, 'Beta')).toHaveCount(0)
  await expect(face(f, 'Gamma')).toHaveAttribute('data-chrome', 'section')
  await expect(face(f, 'Delta')).toBeVisible()
  await expect(face(f, 'Epsilon')).toHaveCount(0)
})

test('T-E-5B.2.04 Levels reset hand-open branches while drill survives', async ({
  mapFixture: f,
}) => {
  await tree(f)
  await f
    .mapPanel()
    .getByRole('button', { name: 'Expand Beta', exact: true })
    .click()
  await level(f, 1)
  await expect(face(f, 'Gamma')).toHaveCount(0)
  await level(f, 2)
  // Levels 2 is drawn first, so the hand-opened Beta would already show Gamma if it were kept.
  await expect(
    panelTitle(f.mapPanel()).locator('[aria-label="Levels"]').getByRole('button', { name: '2', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(face(f, 'Gamma')).toHaveCount(0)
  await expect(face(f, 'Alpha')).toBeVisible()
  await expect(face(f, 'Beta')).toBeVisible()
  await f
    .mapPanel()
    .getByRole('button', { name: 'Expand Beta', exact: true })
    .click()
  await expect(face(f, 'Gamma')).toBeVisible()
  await face(f, 'Alpha').dblclick()
  const breadcrumb = mapPath(f)
  await expect(breadcrumb).toContainText('Alpha')
  await f
    .mapPanel()
    .getByRole('button', { name: 'Expand Gamma', exact: true })
    .click()
  await expect(face(f, 'Delta')).toBeVisible()
  await level(f, 3)
  await level(f, 2)
  await expect(breadcrumb).toContainText('Alpha')
  await expect(
    panelTitle(f.mapPanel()).getByRole('button', { name: 'Back', exact: true, includeHidden: true }),
  ).toHaveCount(1)
  await expect(face(f, 'Delta')).toHaveCount(0)
})

test('T-E-5B.2.05 canvas panel resizes and scrolls both axes', async ({
  mapFixture: f,
}) => {
  await tree(f, true)
  const { nodeId } = await f.showPanel()
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  const before = (await node.boundingBox())!
  const handle = f.page.locator(
    `[data-resize-frame-for="${nodeId}"] [data-resize-overlay="bottomRight"]`,
  )
  const h = (await handle.boundingBox())!
  await f.page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await f.page.mouse.down()
  await f.page.mouse.move(h.x - 140, h.y - 80, { steps: 12 })
  await f.page.mouse.up()
  await expect
    .poll(async () => (await node.boundingBox())!.width)
    .toBeLessThan(before.width - 100)
  await f.showPanel()
  const scroll = f.mapPanel().locator('[data-map-scroll]')
  await scroll.hover()
  await f.page.mouse.wheel(300, 350)
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0)
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0)
})

test('T-E-5B.2.06 back after lateral search returns to actual previous view', async ({
  mapFixture: f,
}) => {
  await tree(f)
  await face(f, 'Alpha').dblclick()
  await expect(mapPath(f)).toContainText('Alpha')
  const before = await view(f)
  await f.mapPanel().press('ControlOrMeta+f')
  await f.page.getByRole('textbox', { name: 'Search cards', exact: true }).fill('Target')
  await f.page.getByRole('listbox', { name: 'Search results' }).getByRole('option').filter({ hasText: 'Target' }).click()
  await expect(mapPath(f)).toContainText('Other')
  await chooseMapControl(f, 'Back')
  await expect.poll(() => view(f)).toEqual(before)
})

test('T-E-5B.2.09 close and reopen reset Levels, the view root, hand-opened branches, the open pane and the strip\'s expansion', async ({
  mapFixture: f,
}) => {
  const { folder } = await tree(f)
  // A comment from the CLI gives the person an incoming strip (as in T-E-5B.2.10); its
  // expansion is component state (PendingStrip.tsx:71), so only the close can reset it.
  await runCate(f.page, f.terminal, 'map', 'comment', 'nod_000006', 'Strip expansion')
  const incoming = f.mapPanel().locator('[data-pending-strip="incoming"]')
  await incoming.getByRole('button', { name: 'Expand incoming changes', exact: true }).click()
  await expect(incoming.locator('[data-pending-breakdown]')).toBeVisible()
  // Levels first: choosing a level clears hand-opened branches (REQ-016 AC 6), so the
  // branches are opened after it and only the close can reset them.
  await level(f, 1)
  await f
    .mapPanel()
    .getByRole('button', { name: 'Expand Alpha', exact: true })
    .click()
  await f
    .mapPanel()
    .getByRole('button', { name: 'Expand Beta', exact: true })
    .click()
  await expect(face(f, 'Gamma')).toBeVisible()
  await face(f, 'Alpha').dblclick()
  await expect(
    mapPath(f),
  ).toContainText('Alpha')
  await face(f, 'Beta').click()
  await expect(f.mapPanel().locator('[data-created-line]')).toContainText('Created')
  await reopen(f, folder)
  const state = await view(f)
  expect(state.levels).toBe('2')
  expect(state.path).toBe('Knowledge (3 children)')
  await expect(face(f, 'Gamma')).toHaveCount(0)
  await expect(
    f.page.getByRole('complementary', { name: 'Node details' }),
  ).toHaveCount(0)
  // The comment is still unreviewed, so the strip is back, collapsed.
  await expect(incoming).toBeVisible()
  await expect(incoming.locator('[data-pending-breakdown]')).toHaveCount(0)
})

test('T-E-5B.2.10 durable seen marks survive the same panel remount', async ({
  mapFixture: f,
}) => {
  const map = await f.create()
  const node = await f.add(map.id, 'Unread thread')
  const folder = path.join(f.workspace, map.path)
  await runCate(
    f.page,
    f.terminal,
    'map',
    'comment',
    node.id,
    'First unread comment',
  )
  await f.showPanel()
  await expect(
    face(f, 'Unread thread').getByLabel('Unread comments'),
  ).toBeVisible()
  await face(f, 'Unread thread').click()
  const marks = () => {
    try {
      return readdirSync(path.join(folder, '.seen')).map((name) =>
        readFileSync(path.join(folder, '.seen', name), 'utf8'),
      )
    } catch {
      return []
    }
  }
  await expect.poll(marks).toEqual([JSON.stringify({ [node.id]: 0 })])
  const before = marks()
  await reopen(f, folder)
  expect(marks()).toEqual(before)
  // Read bubbles follow durable thread marks; handoff accents remain until Review.
  await expect(face(f, 'Unread thread').getByLabel('Comments', { exact: true })).toBeVisible()
  await expect(face(f, 'Unread thread')).toHaveAttribute('data-handoff-accent', 'true')
  await f.mapPanel().getByRole('button', { name: 'Review', exact: true }).click()
  await expect(face(f, 'Unread thread')).not.toHaveAttribute('data-handoff-accent', 'true')
  await expect(
    face(f, 'Unread thread').getByLabel('Comments', { exact: true }),
  ).toBeVisible()
  await expect(
    face(f, 'Unread thread').getByLabel('Unread comments'),
  ).toHaveCount(0)
})

test('T-E-5B.2.24 an empty sibling title committed in the panel is written to disk and shows as Untitled', async ({ mapFixture: f }) => {
  const { folder } = await tree(f)
  await f.mapPanel().getByRole('button', { name: 'Add a sibling of Beta', exact: true }).click()
  await f.mapPanel().getByRole('textbox', { name: 'New node title' }).press('ControlOrMeta+Enter')
  await expect.poll(async () => (await readMapFiles(folder)).nodes.length).toBe(10)
  const disk = await readMapFiles(folder)
  const empty = disk.nodes.find(node => node.frontmatter.title === '')!
  expect(empty).toBeTruthy()
  expect(empty.frontmatter.parent).toBe('nod_000001')
  const id = empty.frontmatter.id as string
  await expect(f.mapPanel().locator(`[data-node-face][data-node-id="${id}"]`)).toContainText('Untitled')
  expect(disk.history).toContainEqual(expect.objectContaining({ action: 'node-created', node: id }))
})

test('T-E-5B.2.23 a map hidden offscreen keeps its reading view and unsent drafts until it is closed', async ({ mapFixture: f }) => {
  const { folder } = await tree(f)
  await face(f, 'Alpha').dblclick()
  await level(f, 3)
  await f.mapPanel().getByRole('button', { name: 'Collapse Gamma', exact: true }).click()
  await face(f, 'Beta').click()
  await f.mapPanel().getByRole('textbox', { name: 'Comment', exact: true }).fill('Unsent comment')
  await f.mapPanel().getByRole('button', { name: 'Add a sibling of Beta', exact: true }).click()
  await f.mapPanel().getByRole('textbox', { name: 'New node title' }).fill('Unsent child')
  await f.mapPanel().locator('[data-body-preview]').click()
  await f.mapPanel().getByRole('textbox', { name: 'Description', exact: true }).fill('Body saved on leaving')
  const before = await view(f)
  await bringNodeIntoView(f.page, f.terminal, { x: 360, y: 150 })
  // Clicking the terminal moves focus out of the description, which saves it (EditableBody.tsx:43-45),
  // so the body is not a draft here; the comment and the new node's title are.
  await f.page.locator(`[data-node-id="${f.terminal}"] [data-dock-panel-id]`).first().click()
  await expect.poll(async () => (await readMapFiles(folder)).nodes.find(n => n.frontmatter.id === 'nod_000002')?.raw).toContain('Body saved on leaving')
  const disk = await readMapFiles(folder)
  await f.page.evaluate(() => window.__cateE2E!.setViewport({ x: -100000, y: -100000 }))
  // Panning publishes the viewport cull at once (src/renderer/stores/canvasStore.ts:426-428),
  // and nothing marks a node that was kept rather than culled; 200 ms lets any unmount land.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- no signal for "still mounted"
  await f.page.waitForTimeout(200)
  await expect(f.mapPanel()).toHaveCount(1)
  await f.page.evaluate(() => window.__cateE2E!.resetViewport())
  await f.showPanel()
  expect(await view(f)).toEqual(before)
  await expect(panelTitle(f.mapPanel()).getByRole('button', { name: 'Back', exact: true, includeHidden: true })).toHaveCount(1)
  await expect(f.mapPanel().locator('[data-body-preview]')).toContainText('Body saved on leaving')
  await expect(f.mapPanel().getByRole('textbox', { name: 'Comment', exact: true })).toHaveValue('Unsent comment')
  await expect(f.mapPanel().getByRole('textbox', { name: 'New node title', exact: true })).toHaveValue('Unsent child')
  expect(await readMapFiles(folder)).toEqual(disk)
  await reopen(f, folder)
  expect((await view(f)).levels).toBe('2')
  await expect(panelTitle(f.mapPanel()).getByRole('button', { name: 'Back', exact: true, includeHidden: true })).toHaveCount(0)
  await expect(f.mapPanel().getByRole('textbox', { name: 'New node title' })).toHaveCount(0)
  expect(await readMapFiles(folder)).toEqual(disk)
})

// Each boundary hides the map's whole canvas, so the map panel unmounts, and then comes back.
const leave = {
  'canvas tab': async (f: MapFixture) => {
    await f.page.evaluate(() => window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
  },
  workspace: async (f: MapFixture) => {
    const second = await f.page.evaluate(() => window.__cateE2E!.addWorkspace('Lifetime second workspace'))
    await f.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), second)
  },
}
const comeBack = {
  'canvas tab': async (f: MapFixture, ids: { canvasId: string | null; workspaceId: string }) => {
    await f.page.locator(`.dock-tab-bar [data-tab-panel-id="${ids.canvasId}"]`).click()
  },
  workspace: async (f: MapFixture, ids: { canvasId: string | null; workspaceId: string }) => {
    await f.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), ids.workspaceId)
  },
}

for (const boundary of ['canvas tab', 'workspace'] as const) {
  test(`T-E-5B.2.23 a map hidden by a ${boundary} switch keeps its reading view and unsent drafts until it is closed`, async ({ mapFixture: f }) => {
    const { folder } = await tree(f)
    await runCate(f.page, f.terminal, 'map', 'comment', 'nod_000002', 'Lifetime read mark')
    const original = await f.showPanel()
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const canvasId = await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await f.mapPanel().getByRole('button', { name: 'Expand Beta', exact: true }).click()
    await face(f, 'Alpha').dblclick()
    await level(f, 3)
    await f.mapPanel().getByRole('button', { name: 'Collapse Gamma', exact: true }).click()
    await face(f, 'Beta').click()
    await f.mapPanel().getByRole('textbox', { name: 'Comment', exact: true }).fill('Ancestor comment draft')
    await f.mapPanel().getByRole('button', { name: 'Add a sibling of Beta', exact: true }).click()
    await f.mapPanel().getByRole('textbox', { name: 'New node title' }).fill('Ancestor child draft')
    // The description goes last and keeps focus: leaving its editor would save it (EditableBody.tsx:43-45).
    await f.mapPanel().locator('[data-body-preview]').click()
    await f.mapPanel().getByRole('textbox', { name: 'Description', exact: true }).fill('Ancestor body draft')
    const marks = () => { try { return readdirSync(path.join(folder, '.seen')).map(name => readFileSync(path.join(folder, '.seen', name), 'utf8')) } catch { return [] } }
    await expect.poll(marks).toEqual([JSON.stringify({ nod_000002: 0 })])
    const seen = marks()
    const before = await view(f)
    const disk = await readMapFiles(folder)
    await leave[boundary](f)
    await expect(f.mapPanel()).toHaveCount(0)
    await comeBack[boundary](f, { canvasId, workspaceId })
    expect(await f.showPanel()).toEqual(original)
    expect(await view(f)).toEqual(before)
    await expect(panelTitle(f.mapPanel()).getByRole('button', { name: 'Back', exact: true, includeHidden: true })).toHaveCount(1)
    await expect(f.mapPanel().getByRole('textbox', { name: 'Comment', exact: true })).toHaveValue('Ancestor comment draft')
    await expect(f.mapPanel().getByRole('textbox', { name: 'New node title', exact: true })).toHaveValue('Ancestor child draft')
    await expect(f.mapPanel().getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Ancestor body draft')
    expect(await readMapFiles(folder)).toEqual(disk)
    expect(marks()).toEqual(seen)
    await reopen(f, folder)
    expect((await view(f)).levels).toBe('2')
    await expect(panelTitle(f.mapPanel()).getByRole('button', { name: 'Back', exact: true, includeHidden: true })).toHaveCount(0)
    await expect(f.mapPanel().getByRole('textbox', { name: 'New node title' })).toHaveCount(0)
    expect(marks()).toEqual(seen)
    // Closing the map leaves the description editor, which saves it; no other node file changes.
    const after = await readMapFiles(folder)
    expect(after.nodes.find(n => n.frontmatter.id === 'nod_000002')?.raw).toContain('Ancestor body draft')
    expect(after.nodes.filter(n => n.frontmatter.id !== 'nod_000002')).toEqual(disk.nodes.filter(n => n.frontmatter.id !== 'nod_000002'))
  })
}
