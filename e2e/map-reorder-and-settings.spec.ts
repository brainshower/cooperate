// Map reorder and settings — dragging columns across the top band (reorder, promote, demote), the map's expanded changes strip, and renaming and archiving a map from its settings sheet — Phase 5B (REQ-027, REQ-028, REQ-048), Phase 15a (REQ-019, REQ-024)
// Test Plans: map-panel §4.2.18, §4.3.3, panel-consistency §4.5.4
// The map fixture (fixtures/map-test.ts), one app per test. The drag tests seed the ragged
// five-tier map (tree()) and drag faces with real Playwright mouse input, which Chromium turns
// into HTML5 drag events. File checks read the map folder.

import path from 'node:path'
import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from './fixtures/map-test'
import { tree, face, level, type MapFixture } from './fixtures/map-app'
import { readMapFiles } from './fixtures/map'

type Point = { x: number; y: number }

/** Presses on a face and nudges it, which starts an HTML5 drag (as map-manipulation.spec.ts does). */
async function pickUp(f: MapFixture, title: string) {
  const b = (await face(f, title).boundingBox())!
  await f.page.mouse.move(b.x + 60, b.y + b.height / 2)
  await f.page.mouse.down()
  await f.page.mouse.move(b.x + 70, b.y + b.height / 2 + 5, { steps: 5 })
}

/** Moves the dragged face to a point in steps, then one pixel more so the last dragover lands there. */
async function moveTo(f: MapFixture, { x, y }: Point) {
  await f.page.mouse.move(x, y, { steps: 12 })
  await f.page.mouse.move(x + 1, y)
}

/** The level-1 column headers, left to right. */
async function headers(f: MapFixture) {
  return f.mapPanel().locator('[data-map-columns] > [data-map-column]')
    .evaluateAll(columns => columns.map(column => column.querySelector('[data-node-title]')?.textContent))
}

const parentOnDisk = async (folder: string, id: string) =>
  (await readMapFiles(folder)).nodes.find(n => n.frontmatter.id === id)?.frontmatter.parent

/** The ids of the node files whose text differs between two reads of the map folder. */
function changedFiles(before: Awaited<ReturnType<typeof readMapFiles>>, after: Awaited<ReturnType<typeof readMapFiles>>) {
  return after.nodes.filter(n => before.nodes.find(b => b.frontmatter.id === n.frontmatter.id)?.raw !== n.raw).map(n => n.frontmatter.id)
}

test('T-E-5B.2.27 over the top band a real drag reorders a column, promotes a branch to a column and demotes one only from a header\'s central third', async ({ mapFixture: f }) => {
  const { folder } = await tree(f)
  await level(f, 3)
  const line = f.mapPanel().locator('[data-drop-indicator]')
  await expect.poll(() => headers(f)).toEqual(['Alpha', 'Other', 'Loose'])

  await test.step('dragging a column, the line is vertical over the band, horizontal inside a column, and the drop reorders the column', async () => {
    const before = await readMapFiles(folder)
    const alpha = (await face(f, 'Alpha').boundingBox())!
    // Gamma's gap, a row below Beta, is clear of the band, which spans the tallest header's height.
    const gapAboveGamma = face(f, 'Gamma').locator('xpath=../preceding-sibling::*[@data-drop-gap]')
    const gap = (await gapAboveGamma.boundingBox())!
    const firstSlot = { x: alpha.x + 10, y: alpha.y + alpha.height / 2 }
    await pickUp(f, 'Loose')
    await moveTo(f, firstSlot)
    await expect(line).toHaveAttribute('data-drop-orientation', 'vertical')
    await expect(line.locator('[data-drop-cap]')).toHaveCount(1)
    // Down into Alpha's column the line rotates to the horizontal insertion line in a gap.
    await moveTo(f, { x: gap.x + 20, y: gap.y + gap.height / 2 })
    await expect(gapAboveGamma.locator('[data-drop-indicator]')).toBeVisible()
    await expect(line).toHaveCount(1)
    await expect(line).not.toHaveAttribute('data-drop-orientation')
    // Back over the band it is vertical again.
    await moveTo(f, firstSlot)
    await expect(line).toHaveAttribute('data-drop-orientation', 'vertical')
    await f.page.mouse.up()
    await expect.poll(() => headers(f)).toEqual(['Loose', 'Alpha', 'Other'])
    const after = await readMapFiles(folder)
    expect(changedFiles(before, after)).toEqual(['nod_000009'])
    expect(after.nodes.find(n => n.frontmatter.id === 'nod_000009')?.frontmatter.parent).toBeNull()
  })

  await test.step('a level-3 branch dropped in the gap between two columns becomes a column, writing one file, with its descendants still under it', async () => {
    const before = await readMapFiles(folder)
    const alpha = (await face(f, 'Alpha').boundingBox())!, other = (await face(f, 'Other').boundingBox())!
    await pickUp(f, 'Gamma')
    await moveTo(f, { x: (alpha.x + alpha.width + other.x) / 2, y: alpha.y + 3 })
    await expect(line).toHaveAttribute('data-drop-orientation', 'vertical')
    await f.page.mouse.up()
    await expect.poll(() => parentOnDisk(folder, 'nod_000003')).toBeNull()
    await expect.poll(() => headers(f)).toEqual(['Loose', 'Alpha', 'Gamma', 'Other'])
    const after = await readMapFiles(folder)
    expect(changedFiles(before, after)).toEqual(['nod_000003'])
    expect(after.nodes.find(n => n.frontmatter.id === 'nod_000004')?.frontmatter.parent).toBe('nod_000003')
  })

  await test.step('over a header outside its central third the line stays; in it the header lights and the drop makes the column its child', async () => {
    const target = (await face(f, 'Other').boundingBox())!
    // The "drop into" state has no attribute; it is drawn as a --panel-map border (NodeFace.tsx:20).
    const accent = await face(f, 'Other').evaluate(el => {
      const probe = document.createElement('span'); probe.style.color = 'var(--panel-map)'; el.append(probe)
      const value = getComputedStyle(probe).color; probe.remove(); return value
    })
    await pickUp(f, 'Gamma')
    await moveTo(f, { x: target.x + 10, y: target.y + target.height / 2 })
    await expect(line).toHaveAttribute('data-drop-orientation', 'vertical')
    await expect(face(f, 'Other')).not.toHaveCSS('border-left-color', accent)
    await moveTo(f, { x: target.x + target.width / 2, y: target.y + target.height / 2 })
    await expect(line).toHaveCount(0)
    await expect(face(f, 'Other')).toHaveCSS('border-left-color', accent)
    await f.page.mouse.up()
    await expect.poll(() => parentOnDisk(folder, 'nod_000003')).toBe('nod_000006')
    await expect.poll(() => headers(f)).toEqual(['Loose', 'Alpha', 'Other'])
  })
})

/** Drags one face onto the centre of another (a drop into it) and waits for the move on disk. */
async function dropInto(f: MapFixture, folder: string, title: string, id: string, target: string, targetId: string) {
  await test.step(`the person drags ${title} into ${target}`, async () => {
    const b = (await face(f, target).boundingBox())!
    await pickUp(f, title)
    await moveTo(f, { x: b.x + b.width / 2, y: b.y + b.height / 2 })
    await f.page.mouse.up()
    await expect.poll(() => parentOnDisk(folder, id)).toBe(targetId)
  }, { box: true })
}

test('T-E-5B.3.15 on a map the expanded strip lists every change and a row opens its node', async ({ mapFixture: f }) => {
  const { folder } = await tree(f)
  await level(f, 3)
  // Three moves by the person leave three outgoing changes; Gamma's is the newest.
  await dropInto(f, folder, 'Loose', 'nod_000009', 'Other', 'nod_000006')
  await dropInto(f, folder, 'Lateral', 'nod_000007', 'Alpha', 'nod_000001')
  await dropInto(f, folder, 'Gamma', 'nod_000003', 'Other', 'nod_000006')
  const strip = f.mapPanel().locator('[data-pending-strip="outgoing"]')
  const rows = strip.locator('[data-pending-change]')

  await test.step('the expanded strip lists the three changes, newest first', async () => {
    await strip.getByRole('button', { name: 'Expand outgoing changes' }).click()
    await expect(rows).toHaveCount(3)
    await expect(rows.first()).toHaveAttribute('data-pending-change', 'nod_000003')
  })

  await test.step('clicking a row opens its node in the pane, marked as changed, with Archive in its state row', async () => {
    await rows.first().click()
    const details = f.mapPanel().getByRole('complementary', { name: 'Node details' })
    await expect(details.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Gamma')
    await expect(details).toHaveAttribute('data-handoff-accent', 'true')
    await expect(face(f, 'Gamma')).toHaveAttribute('data-handoff-accent', 'true')
    // A move changes no pane section, so no section is marked.
    await expect(f.mapPanel().locator('[data-changed-section]')).toHaveCount(0)
    const state = details.locator('[data-pane-row="state"]')
    await expect(state.getByRole('button', { name: 'Archive', exact: true })).toBeVisible()
    await expect(state).not.toContainText('related')
  })
})

test('T-E-020 the map settings sheet closes the node pane, renames the map, sets its description and archives it', async ({ mapFixture: f }) => {
  const map = await f.create('Sheet map'); await f.add(map.id, 'Detail node'); await f.showPanel()
  const panel = f.mapPanel()
  await face(f, 'Detail node').click()
  await expect(panel.getByRole('complementary', { name: 'Node details' })).toBeVisible()
  await panelTitle(panel).getByRole('button', { name: 'Map settings', exact: true }).click()
  await expect(panel.getByRole('complementary', { name: 'Node details' })).toHaveCount(0)
  await panel.getByRole('textbox', { name: 'Description', exact: true }).fill('A shared description')
  await panel.getByRole('textbox', { name: 'Description', exact: true }).press('Tab')
  await expect.poll(async () => (await readMapFiles(path.join(f.workspace, map.path))).map.description).toBe('A shared description')
  await panel.getByRole('textbox', { name: 'Map name', exact: true }).fill('Renamed map')
  await panel.getByRole('textbox', { name: 'Map name', exact: true }).press('Tab')
  await expect(panelTitle(panel).locator('[data-window-title]')).toContainText('Renamed map')
  // A new map lives in scratch storage, so its manager is offered relocation (b296fb31).
  await expect(panel.getByRole('button', { name: 'Move to project…' })).toBeVisible()
  await panel.getByRole('button', { name: 'Archive map', exact: true }).click()
  await expect(panel.locator('[data-settings-sheet]')).toContainText('Archived')
  await expect(panel.getByRole('button', { name: 'Archive map', exact: true })).toHaveCount(0)
})
