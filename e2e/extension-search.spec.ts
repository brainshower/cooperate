// Extensions — search over extension data — Phase 18, stage 3-app-building (REQ-053)
// Test Plan: extensions §4.9.3
// A note is found by its text among the workspace's files, shown with its extension's
// icon, its summary and "note · <board>", and opening the result opens the
// board at that note. A chip narrows the results to the extension. Agents get
// the same hits. Archived items stay out unless asked for, a removed
// extension's notes are still found, and everything works with no canvas.
// One app per test, each seeded with the same board, pipeline and file (closed in afterEach).
// `.ws-*` classes are the search overlay's own row parts (workspaceSearch.css):
// `.ws-filename` the summary, `.ws-headline` the row a double-click opens, `.ws-snippet`
// the matched text, `.ws-chip` a row's state chip; they have no role or test id.
import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  cateJson, closePanels, extensionPanels, frame, installFixture, launchExtensionFixture, newPanel, panelData, panelLoaded, type ExtensionFixture,
} from './fixtures/extensions'

let f: ExtensionFixture
let board: string
let call: string
let uplift: string
let pipeline: string

const overlay = () => f.page.getByTestId('workspace-search-overlay')
const rows = () => overlay().locator('[data-testid="search-document"]')
const records = () => overlay().locator('[data-testid="search-document"][data-item-kind="record"]')
const row = (summary: string) => records().filter({ has: f.page.locator('.ws-filename', { hasText: summary }) })
const chips = () => overlay().locator('[data-testid="search-kinds"] [role="radio"]').allInnerTexts()
async function search(query: string, mode: 'ranked' | 'text' = 'ranked'): Promise<void> {
  await f.page.evaluate(q => window.__cateE2E!.openWorkspaceSearch(q), query)
  await overlay().getByRole('button', { name: mode === 'text' ? 'Text mode' : 'Ranked mode' }).click()
  await overlay().locator('[data-search-query]').press('Enter')
  await expect(overlay().getByTestId('search-status')).not.toContainText('Searching')
}
const closeSearch = () => f.page.keyboard.press('Escape')
const addNote = async (item: string, body: string) =>
  (await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', item, 'note', '--set', 'x=10', '--set', 'y=10', '--body', body)).record.id
const location = (panelId: string) => f.page.evaluate(id => window.__cateE2E!.panelLocation(id), panelId)

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await installFixture(f, 'notes-fixture')
  await installFixture(f, 'tracker-fixture')
  mkdirSync(path.join(f.workspace, 'contracts'))
  writeFileSync(path.join(f.workspace, 'contracts', 'narwhal-msa.md'), 'Master services agreement with Narwhal Traders\n')
  const before = await extensionPanels(f.page)
  board = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Vendor renewal')).item.id
  pipeline = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'tracker-fixture', 'Enterprise renewals', '--kind', 'pipeline')).item.id
  call = await addNote(board, 'Call Narwhal about the renewal terms')
  uplift = await addNote(board, 'Narwhal proposes a 12% uplift')
  await cateJson(f, f.terminal, 'data', 'add', pipeline, 'deal', '--set', 'name=Narwhal renewal', '--set', 'value=48000')
  // The agent's new items opened beside its terminal: search starts with none open.
  await expect.poll(async () => (await extensionPanels(f.page)).length).toBeGreaterThan(before.length)
  await closePanels(f.page, ...(await extensionPanels(f.page)))
  await expect.poll(() => extensionPanels(f.page)).toEqual([])
})

test.afterEach(async () => { await f?.close() })

test('T-E-026 search finds a note\'s text, shows it with its extension\'s icon and "note · <board>", and a chip narrows to the extension', async () => {
  await search('narwhal')
  const found = row('Call Narwhal about the renewal terms')
  await expect(found).toHaveCount(1)
  await expect(found.locator('[data-record-location]')).toHaveText('note · Vendor renewal')
  await expect(found.locator('.ws-filename mark')).toHaveText('Narwhal')
  await expect(found.locator('[data-item-icon="extension"]')).toHaveAttribute('data-extension-icon', 'note-pencil')
  expect(await found.locator('[data-item-icon="extension"] svg').evaluate(icon => getComputedStyle(icon).color))
    .toBe(await f.page.evaluate(() => { const probe = document.createElement('i'); probe.style.color = 'var(--panel-extension)'; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color }))
  await expect(row('Narwhal proposes a 12% uplift').locator('[data-record-location]')).toHaveText('note · Vendor renewal')
  await expect(row('Narwhal renewal').locator('[data-record-location]')).toHaveText('deal · Enterprise renewals')
  // The plain file is a file result; nothing of an item's folder is.
  await expect(rows().filter({ has: f.page.locator('.ws-filename', { hasText: 'narwhal-msa.md' }) })).toHaveCount(1)
  await expect(rows().filter({ has: f.page.locator('.ws-filename', { hasText: /item\.yaml|README\.md|note_[0-9a-f]{6}\.md/ }) })).toHaveCount(0)
  // A chip per extension, named after it, beside Files.
  expect(await chips()).toEqual(['All4', 'Files1', 'Notes Fixture2', 'Tracker Fixture1'])
  await overlay().locator('[data-kind="extension:notes-fixture"]').click()
  await expect(records()).toHaveCount(2)
  await expect(rows()).toHaveCount(2)
  await expect(overlay().locator('[data-kind="extension:notes-fixture"]')).toHaveAttribute('aria-checked', 'true')
  expect(await chips()).toEqual(['All4', 'Files1', 'Notes Fixture2', 'Tracker Fixture1'])
  await overlay().locator('[data-kind="all"]').click()
  await expect(rows()).toHaveCount(4)
  await closeSearch()
})

test('T-E-038 opening the result opens the board at that note; another result reveals the same panel at its note', async () => {
  expect(await extensionPanels(f.page)).toEqual([])
  await search('renewal terms')
  await row('Call Narwhal about the renewal terms').locator('.ws-headline').dblclick()
  await expect(overlay()).toHaveCount(0)
  const panelId = await newPanel(f.page, [])
  await expect(frame(f.page, panelId)).toBeVisible()
  expect((await panelLoaded(f.app, f.page, panelId)).item).toBe(board)
  // The extension is told the note, and its context names it.
  await expect.poll(async () => (await panelData(f.app, f.page, panelId))?.landedOn, { timeout: 15_000 }).toBe(call)
  expect((await panelData(f.app, f.page, panelId))?.record).toBe(call)
  expect((await location(panelId))?.kind).toBe('canvas')
  const heard = Number((await panelData(f.app, f.page, panelId))!.recordEvents)

  // Already open: revealed, not opened twice, and told the other note.
  await search('uplift')
  await row('Narwhal proposes a 12% uplift').locator('.ws-headline').dblclick()
  await expect(overlay()).toHaveCount(0)
  await expect.poll(async () => (await panelData(f.app, f.page, panelId))?.landedOn, { timeout: 15_000 }).toBe(uplift)
  expect(Number((await panelData(f.app, f.page, panelId))!.recordEvents)).toBe(heard + 1)
  expect(await extensionPanels(f.page)).toEqual([panelId])
  await closePanels(f.page, panelId)
})

test('T-E-039 text mode shows the note the same way, and an agent\'s search carries the item and the record', async () => {
  await search('renewal terms', 'text')
  const group = overlay().locator('[data-testid="search-file"][data-item-kind="record"]')
  await expect(group).toHaveCount(1)
  await expect(group).toContainText('Call Narwhal about the renewal terms')
  await expect(group).toContainText('note · Vendor renewal')
  await expect(group.locator('[data-item-icon="extension"]')).toHaveAttribute('data-extension-icon', 'note-pencil')
  await closeSearch()

  const result = await cateJson<{ hits: Array<Record<string, any>>; kindCounts: Record<string, number>; extensions: Array<Record<string, unknown>> }>(f, f.terminal, 'workspace', 'search', 'narwhal')
  const hit = result.hits.find(candidate => candidate.record === call)!
  expect(hit).toMatchObject({ item: { id: board, extension: 'notes-fixture', kind: 'board', name: 'Vendor renewal', recordKind: 'note' }, record: call, sectionLabel: 'note · Vendor renewal' })
  expect(result.kindCounts).toMatchObject({ file: 1, extension: 3 })
  expect(result.extensions).toEqual([{ id: 'notes-fixture', count: 2, name: 'Notes Fixture', icon: 'note-pencil' }, { id: 'tracker-fixture', count: 1, name: 'Tracker Fixture', icon: 'address-book' }])
  expect(result.hits.some(candidate => /item\.yaml$|README\.md$/.test(String(candidate.path)))).toBe(false)
})

test('T-E-040 a board is found by its own name, shown with its kind, and opens with no note; a note\'s numbers are not found', async () => {
  expect(await extensionPanels(f.page)).toEqual([])
  let panelId = ''

  await test.step('the board is found by its name, shown with its kind and no snippet', async () => {
    await search('vendor')
    const found = row('Vendor renewal')
    await expect(found).toHaveCount(1)
    await expect(records()).toHaveCount(1)
    await expect(found.locator('[data-record-location]')).toHaveText('board')
    await expect(found.locator('.ws-filename mark')).toHaveText('Vendor')
    await expect(found.locator('[data-item-icon="extension"]')).toHaveAttribute('data-extension-icon', 'note-pencil')
    await expect(found.locator('.ws-snippet')).toHaveCount(0)
  })

  await test.step('opening it opens the board, with focus and no note to land on', async () => {
    await row('Vendor renewal').locator('.ws-headline').dblclick()
    await expect(overlay()).toHaveCount(0)
    panelId = await newPanel(f.page, [])
    await expect(frame(f.page, panelId)).toBeVisible()
    expect((await panelLoaded(f.app, f.page, panelId)).item).toBe(board)
    expect((await panelData(f.app, f.page, panelId))?.record ?? '').toBe('')
    expect((await panelData(f.app, f.page, panelId))?.landedOn ?? '').toBe('')
    expect((await location(panelId))?.kind).toBe('canvas')
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(panelId)
  })

  await test.step('found again while open, it is brought forward, not opened twice', async () => {
    await search('vendor')
    await row('Vendor renewal').locator('.ws-headline').dblclick()
    await expect(overlay()).toHaveCount(0)
    expect(await extensionPanels(f.page)).toEqual([panelId])
    await closePanels(f.page, panelId)
  })

  await test.step('text mode shows it the same way', async () => {
    await search('Vendor', 'text')
    const group = overlay().locator('[data-testid="search-file"][data-item-kind="record"]')
    await expect(group).toHaveCount(1)
    await expect(group).toContainText('Vendor renewal')
    await expect(group).toContainText('board')
    await closeSearch()
  })

  await test.step('a deal\'s value and a note\'s position are numbers: not found, by the user or by an agent', async () => {
    await search('48000')
    // The search has answered, with nothing: only then is "no rows" a result.
    await expect(overlay().getByTestId('search-status')).toContainText('0 matches')
    await expect(rows()).toHaveCount(0)
    await closeSearch()
    expect((await cateJson<{ hits: unknown[] }>(f, f.terminal, 'workspace', 'search', '48000')).hits).toEqual([])
  })

  await test.step('an agent\'s search carries the item and no record', async () => {
    const result = await cateJson<{ hits: Array<Record<string, any>>; kindCounts: Record<string, number>; extensions: Array<Record<string, unknown>> }>(f, f.terminal, 'workspace', 'search', 'vendor')
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0]).toMatchObject({ item: { id: board, extension: 'notes-fixture', kind: 'board', name: 'Vendor renewal', part: 'name' }, sectionLabel: 'board' })
    expect(result.hits[0]).not.toHaveProperty('record')
    expect(result.kindCounts).toMatchObject({ file: 0, extension: 1 })
    expect(result.extensions).toEqual([{ id: 'notes-fixture', count: 1, name: 'Notes Fixture', icon: 'note-pencil' }])
  })
})

test('T-E-041 an archived board\'s notes are found only with "Include archived"', async () => {
  await cateJson(f, f.terminal, 'data', 'archive', board)
  await search('narwhal')
  await expect(rows().filter({ has: f.page.locator('.ws-filename', { hasText: 'narwhal-msa.md' }) })).toHaveCount(1)
  await expect(row('Call Narwhal about the renewal terms')).toHaveCount(0)
  await expect(records()).toHaveCount(1)
  await overlay().getByRole('button', { name: 'Search options' }).click()
  await overlay().getByLabel('Include archived').check()
  await overlay().locator('[data-search-query]').press('Enter')
  await expect(row('Call Narwhal about the renewal terms')).toHaveCount(1)
  await expect(row('Call Narwhal about the renewal terms')).toHaveAttribute('data-archived', 'true')
  await expect(row('Call Narwhal about the renewal terms').locator('.ws-chip', { hasText: 'Archived' })).toHaveCount(1)
  await closeSearch()
})

test('T-E-042 with no canvas a result opens the board as a tab at its note', async () => {
  await test.step('a file opens as a tab and the canvas closes: the window is tabs-only', async () => {
    await search('services agreement')
    await rows().first().click({ button: 'right' })
    await f.page.getByRole('menuitem', { name: 'Open in new tab' }).click()
    await f.app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
    for (const canvas of await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
    expect(await extensionPanels(f.page)).toEqual([])
  })

  await test.step('a note\'s result opens its board as a tab, at that note', async () => {
    await search('uplift')
    await row('Narwhal proposes a 12% uplift').locator('.ws-headline').dblclick()
    const panelId = await newPanel(f.page, [])
    expect((await location(panelId))?.kind).toBe('dock')
    expect((await panelLoaded(f.app, f.page, panelId)).item).toBe(board)
    await expect.poll(async () => (await panelData(f.app, f.page, panelId))?.landedOn, { timeout: 15_000 }).toBe(uplift)
  })
})

test('T-E-043 a removed extension\'s notes are still found, under its last name, with the muted icon', async () => {
  expect(await f.page.evaluate(() => window.electronAPI.extensionRemove('notes-fixture'))).toEqual({ ok: true })
  await search('narwhal')
  const found = row('Call Narwhal about the renewal terms')
  await expect(found).toHaveCount(1)
  await expect(found.locator('[data-record-location]')).toHaveText('note · Vendor renewal')
  await expect(found.locator('[data-item-icon="extension"]')).toHaveAttribute('data-removed', 'true')
  await expect(found.locator('[data-item-icon="extension"]')).toHaveAttribute('title', 'Notes Fixture')
  expect(await found.locator('[data-item-icon="extension"] svg').evaluate(icon => getComputedStyle(icon).color))
    .toBe(await f.page.evaluate(() => { const probe = document.createElement('i'); probe.style.color = 'var(--text-muted)'; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color }))
  expect(await chips()).toEqual(['All4', 'Files1', 'Notes Fixture2', 'Tracker Fixture1'])
  await closeSearch()
})
