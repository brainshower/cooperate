// Drag and drop in an extension panel — a drop saved with one cate.data.edit of the moved record, a drag released outside the panel, what is stored shown live, and a refused save put back — Phase 18, stage 4 (REQ-004)
// Test Plan: drag-and-drop §4.1.4
// The drag fixture's panel uses dnd-kit from the UI kit.
//
// The pointer is Playwright's mouse on the app's own page, at the place the
// panel is drawn, as in artifact-drag.spec.ts. What the panel shows is read
// from its own page; what was saved is read from the record files.
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
// Each test starts from the same seed: Group 1 holds Things 1–3 (orders 1, 2, 3),
// Group 2 holds Thing 4 (order 0, the lowest allowed) and Thing 5 (order 1), Group 3 is empty.
import { test, expect } from '@playwright/test'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { focusPanel } from './fixtures/faux-pi'
import {
  cateJson, centreOnPage, extensionPanels, frame, inPanel, installFixture, launchExtensionFixture, newPanel, panelData, panelLoaded,
  type ExtensionFixture, type Point,
} from './fixtures/extensions'

let f: ExtensionFixture
let item = ''
let panelId = ''
/** Record ids by name ("Group 1", "Thing 1"), fresh for each test. */
let ids: Record<string, string> = {}

const SEEDED = { 'Group 1': ['Thing 1', 'Thing 2', 'Thing 3'], 'Group 2': ['Thing 4', 'Thing 5'], 'Group 3': [] }

const recordsFolder = () => path.join(f.workspace, '.cooperate', 'extensions', 'drag-fixture', item, 'records')
const recordFile = (name: string) => path.join(recordsFolder(), `${ids[name]}.md`)
/** Every record file's text, by file name. */
const recordFiles = (): Record<string, string> => Object.fromEntries(readdirSync(recordsFolder()).sort().map(name => [name, readFileSync(path.join(recordsFolder(), name), 'utf8')]))
/** A record file's own fields (not when or by whom it was last saved). */
function fieldsOf(text: string): Record<string, string> {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)![1]
  return Object.fromEntries(head.split('\n').filter(line => /^[a-z]+: /.test(line) && !/^(created|updated|updatedBy):/.test(line)).map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]))
}
const stored = (name: string) => fieldsOf(readFileSync(recordFile(name), 'utf8'))
/** Every record file but one. */
const except = (files: Record<string, string>, name: string) => Object.fromEntries(Object.entries(files).filter(([file]) => file !== name))

const inside = <T>(code: string) => inPanel<T>(f.app, f.page, panelId, code)
/** The things each group shows, by name, top to bottom. */
const shown = () => inside<Record<string, string[]>>(
  'Object.fromEntries([...document.querySelectorAll("[data-group]")].map(group => [group.dataset.name, [...group.querySelectorAll("[data-thing]")].map(thing => thing.dataset.name)]))')
const attributes = async () => (await panelData(f.app, f.page, panelId))!
/** Drags the panel has finished (dropped or cancelled), saved or not. */
const drops = async () => Number((await attributes()).drops)
const dragging = () => inside<number>('document.querySelectorAll("[data-dragging]").length')
const centre = (selector: string) => centreOnPage(f, panelId, selector)
const thing = (name: string) => `[data-thing="${ids[name]}"]`
const group = (name: string) => `[data-group="${ids[name]}"]`

/** Press, move in steps through a midpoint, release: dnd-kit needs the moves in between. */
async function drag(from: Point, to: Point): Promise<void> {
  await f.page.mouse.move(from.x, from.y)
  await f.page.mouse.down()
  await f.page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 10 })
  await f.page.mouse.move(to.x, to.y, { steps: 10 })
  await f.page.mouse.up()
}

async function add(kind: 'group' | 'thing', name: string, set: Record<string, string | number>): Promise<void> {
  const args = Object.entries({ name, ...set }).flatMap(([field, value]) => ['--set', `${field}=${value}`])
  ids[name] = (await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', item, kind, ...args)).record.id
}

/** Move a thing from the terminal (an agent's edit), as a test's own arrange. */
const move = (name: string, set: Record<string, string | number>) =>
  cateJson(f, f.terminal, 'data', 'edit', item, ids[name], ...Object.entries(set).flatMap(([field, value]) => ['--set', `${field}=${value}`]))

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  ids = {}
  await installFixture(f, 'drag-fixture')
  const before = await extensionPanels(f.page)
  item = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'drag-fixture', 'Things')).item.id
  panelId = await newPanel(f.page, before)
  await add('group', 'Group 1', { order: 1 })
  await add('group', 'Group 2', { order: 2 })
  await add('group', 'Group 3', { order: 3 })
  await add('thing', 'Thing 1', { group: ids['Group 1'], order: 1 })
  await add('thing', 'Thing 2', { group: ids['Group 1'], order: 2 })
  await add('thing', 'Thing 3', { group: ids['Group 1'], order: 3 })
  // Group 2's first thing is at 0, the lowest order the declaration allows.
  await add('thing', 'Thing 4', { group: ids['Group 2'], order: 0 })
  await add('thing', 'Thing 5', { group: ids['Group 2'], order: 1 })
  await panelLoaded(f.app, f.page, panelId)
  await expect.poll(shown, { timeout: 15_000 }).toEqual(SEEDED)
  await focusPanel(f, panelId)
})

test.afterEach(async () => { await f?.close() })

test('T-E-004 dragging a thing to another group changes only that record\'s file, with one save; after a reload it is in its new group and place; a drop into an empty group or within a group is one save, a drop in place none', async () => {
  let after: Record<string, string> = {}

  await test.step('Thing 2 dragged onto Thing 5 in another group: one save of only its file', async () => {
    const before = recordFiles()
    const saves = Number((await attributes()).saves)
    // Thing 2 onto Thing 5: it lands above it, between Thing 4 and Thing 5.
    await drag(await centre(thing('Thing 2')), await centre(thing('Thing 5')))
    await expect.poll(() => stored('Thing 2'), { timeout: 15_000 }).toMatchObject({ group: ids['Group 2'], order: '0.5' })
    await expect.poll(shown, { timeout: 15_000 }).toEqual({ 'Group 1': ['Thing 1', 'Thing 3'], 'Group 2': ['Thing 4', 'Thing 2', 'Thing 5'], 'Group 3': [] })
    // One call saved it, on the drop, and nothing was refused.
    expect(Number((await attributes()).saves)).toBe(saves + 1)
    expect((await attributes()).refused).toBe('')
    // Only that record's file changed, and in it only the place.
    after = recordFiles()
    expect(Object.keys(after)).toEqual(Object.keys(before))
    expect(except(after, `${ids['Thing 2']}.md`)).toEqual(except(before, `${ids['Thing 2']}.md`))
    expect(fieldsOf(after[`${ids['Thing 2']}.md`])).toEqual({ ...fieldsOf(before[`${ids['Thing 2']}.md`]), group: ids['Group 2'], order: '0.5' })
  })

  await test.step('reloaded, the panel draws the thing in its new group and place', async () => {
    const loadId = (await attributes()).loadId
    const reload = await cateJson<{ deferred: string[] }>(f, f.terminal, 'extension', 'reload', 'drag-fixture')
    expect(reload.deferred).toContain(panelId)
    await frame(f.page, panelId).getByRole('button', { name: 'View update' }).click()
    await expect.poll(async () => { const now = await panelData(f.app, f.page, panelId); return !!now && now.loaded === 'true' && now.loadId !== loadId }, { timeout: 30_000 }).toBe(true)
    await expect.poll(shown, { timeout: 15_000 }).toEqual({ 'Group 1': ['Thing 1', 'Thing 3'], 'Group 2': ['Thing 4', 'Thing 2', 'Thing 5'], 'Group 3': [] })
    expect(recordFiles()).toEqual(after)
  })

  await test.step('into the empty group, and back within a group: each is one save of one record', async () => {
    await focusPanel(f, panelId)
    await drag(await centre(thing('Thing 3')), await centre(group('Group 3')))
    await expect.poll(() => stored('Thing 3'), { timeout: 15_000 }).toMatchObject({ group: ids['Group 3'], order: '1' })
    await expect.poll(shown, { timeout: 15_000 }).toEqual({ 'Group 1': ['Thing 1'], 'Group 2': ['Thing 4', 'Thing 2', 'Thing 5'], 'Group 3': ['Thing 3'] })
    await drag(await centre(thing('Thing 5')), await centre(thing('Thing 2')))
    await expect.poll(shown, { timeout: 15_000 }).toEqual({ 'Group 1': ['Thing 1'], 'Group 2': ['Thing 4', 'Thing 5', 'Thing 2'], 'Group 3': ['Thing 3'] })
    // Thing 5 went between Thing 4 (0) and Thing 2 (0.5); its group is not written again.
    await expect.poll(() => stored('Thing 5'), { timeout: 15_000 }).toMatchObject({ group: ids['Group 2'], order: '0.25' })
    // Two drops since the reload, two saves.
    expect(Number((await attributes()).saves)).toBe(2)
  })

  await test.step('a drag released where the thing already is saves nothing', async () => {
    const before = await drops()
    const own = await centre(thing('Thing 1'))
    await drag(own, { x: own.x + 10, y: own.y + 4 })
    // The panel handled the drop (its drop count moved) and saved nothing.
    await expect.poll(drops, { timeout: 10_000 }).toBe(before + 1)
    expect(Number((await attributes()).saves)).toBe(2)
    expect(await shown()).toEqual({ 'Group 1': ['Thing 1'], 'Group 2': ['Thing 4', 'Thing 5', 'Thing 2'], 'Group 3': ['Thing 3'] })
  })
})

test('T-E-008 a drag released outside the panel ends where the thing was last seen: nothing is left being dragged, and a later pointer move does not move it', async () => {
  // Arrange: Thing 1 alone in the first group, so leaving by the panel's left edge it is last seen over its own group.
  await move('Thing 2', { group: ids['Group 3'], order: 1 })
  await move('Thing 3', { group: ids['Group 3'], order: 2 })
  const arrangement = { 'Group 1': ['Thing 1'], 'Group 2': ['Thing 4', 'Thing 5'], 'Group 3': ['Thing 2', 'Thing 3'] }
  await expect.poll(shown, { timeout: 15_000 }).toEqual(arrangement)
  const before = recordFiles()
  const { saves } = await attributes()
  const dropsBefore = await drops()
  await focusPanel(f, panelId)
  const box = (await frame(f.page, panelId).locator('webview').boundingBox())!

  await test.step('the drag leaves the panel and is released outside it', async () => {
    const from = await centre(thing('Thing 1'))
    await f.page.mouse.move(from.x, from.y)
    await f.page.mouse.down()
    await f.page.mouse.move(from.x + 20, from.y + 10, { steps: 10 })
    // A drag is in progress before the pointer leaves, so "nothing left being dragged" below is a change.
    await expect.poll(dragging, { timeout: 10_000 }).toBe(1)
    await f.page.mouse.move(box.x - 60, from.y + 10, { steps: 10 })
    await f.page.mouse.up()
    // The panel was told of the release: the drag ended there.
    await expect.poll(drops, { timeout: 10_000 }).toBe(dropsBefore + 1)
    await expect.poll(dragging, { timeout: 10_000 }).toBe(0)
  })

  await test.step('the pointer comes back over the panel with no button down: nothing follows it', async () => {
    await f.page.mouse.move(box.x + 300, box.y + 300, { steps: 10 })
    await f.page.mouse.move(box.x + 420, box.y + 200, { steps: 10 })
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving nothing follows the pointer: there is no event to wait for; gives the guest time to handle the moves
    await f.page.waitForTimeout(300)
    expect(await dragging()).toBe(0)
    expect(await shown()).toEqual(arrangement)
    // It was let go over its own group, where it already was: nothing to save.
    expect((await attributes()).saves).toBe(saves)
    expect(recordFiles()).toEqual(before)
  })

  await test.step('the next drag is an ordinary one', async () => {
    await drag(await centre(thing('Thing 1')), await centre(group('Group 3')))
    await expect.poll(shown, { timeout: 15_000 }).toEqual({ ...arrangement, 'Group 1': [], 'Group 3': ['Thing 2', 'Thing 3', 'Thing 1'] })
    await drag(await centre(thing('Thing 1')), await centre(group('Group 1')))
    await expect.poll(shown, { timeout: 15_000 }).toEqual(arrangement)
  })
})

test('T-E-005 a change made from a terminal and a hand edit of the record\'s file both move the thing in the open panel, without a reload', async () => {
  const { loadId, saves, changes } = await attributes()
  // An agent's edit: Thing 3 goes to the top of its group.
  await move('Thing 3', { order: 0 })
  await expect.poll(shown, { timeout: 15_000 }).toEqual({ 'Group 1': ['Thing 3', 'Thing 1', 'Thing 2'], 'Group 2': ['Thing 4', 'Thing 5'], 'Group 3': [] })
  // To another group, from the terminal.
  await move('Thing 5', { group: ids['Group 1'], order: 0.5 })
  await expect.poll(shown, { timeout: 15_000 }).toEqual({ 'Group 1': ['Thing 3', 'Thing 5', 'Thing 1', 'Thing 2'], 'Group 2': ['Thing 4'], 'Group 3': [] })

  // A hand edit of the file: Thing 4 goes to the empty group.
  const file = recordFile('Thing 4')
  const text = readFileSync(file, 'utf8')
  const edited = text.replace(/^group: .*$/m, `group: ${ids['Group 3']}`).replace(/^order: .*$/m, 'order: 7')
  expect(edited).not.toBe(text)
  writeFileSync(file, edited)
  await expect.poll(shown, { timeout: 20_000 }).toEqual({ 'Group 1': ['Thing 3', 'Thing 5', 'Thing 1', 'Thing 2'], 'Group 2': [], 'Group 3': ['Thing 4'] })

  // The same page all along, and none of it was the panel's own save.
  const now = await attributes()
  expect(now.loadId).toBe(loadId)
  expect(now.saves).toBe(saves)
  expect(Number(now.changes)).toBeGreaterThanOrEqual(Number(changes) + 3)
})

test('T-E-006 a drop whose save is refused shows the thing back in its old place, and no record file changes', async () => {
  // Thing 4 is first in Group 2 at order 0, the minimum: a drop above it computes −1.
  expect(stored('Thing 4')).toMatchObject({ group: ids['Group 2'], order: '0' })
  const before = recordFiles()
  const { saves, loadId } = await attributes()

  await test.step('Thing 1 dropped above Thing 4: the save is refused and the thing is back', async () => {
    await drag(await centre(thing('Thing 1')), await centre(thing('Thing 4')))
    // The save was made, and refused: the order is out of range. Nothing was thrown.
    await expect.poll(async () => (await attributes()).refused, { timeout: 15_000 }).not.toBe('')
    expect(JSON.parse((await attributes()).refused)).toEqual({ code: 'field-invalid', field: 'order', reason: 'range' })
    expect(Number((await attributes()).saves)).toBe(Number(saves) + 1)
    // Back in its old place, with nothing left being dragged.
    await expect.poll(shown, { timeout: 15_000 }).toEqual(SEEDED)
    expect(await dragging()).toBe(0)
    expect(recordFiles()).toEqual(before)
    expect((await attributes()).loadId).toBe(loadId)
  })

  await test.step('the panel still works: an allowed drop of the same thing is saved', async () => {
    await drag(await centre(thing('Thing 1')), await centre(thing('Thing 5')))
    await expect.poll(() => stored('Thing 1'), { timeout: 15_000 }).toMatchObject({ group: ids['Group 2'], order: '0.5' })
    await expect.poll(shown, { timeout: 15_000 }).toEqual({ 'Group 1': ['Thing 2', 'Thing 3'], 'Group 2': ['Thing 4', 'Thing 1', 'Thing 5'], 'Group 3': [] })
    expect((await attributes()).refused).toBe('')
  })
})
