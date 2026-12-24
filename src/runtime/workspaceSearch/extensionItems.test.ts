import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { rgPath } from '@vscode/ripgrep'
import { workspaceSearch, type WorkspaceSearchConfig } from './index'
import { extensionItem, type WorkspaceSearchItemFolder, type WorkspaceSearchOptions } from '../../shared/workspaceSearch'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
let config: WorkspaceSearchConfig
beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('extension-search-'))
  config = { rgPath, exclusions: ['node_modules'], validate: async file => { const safe = await fs.realpath(file); if (safe !== root && !safe.startsWith(root + path.sep)) throw new Error('outside scope'); return safe } }
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })

/** An item in the workspace's own storage, one kept in an ordinary folder, and one of another extension. */
const RENEWAL: WorkspaceSearchItemFolder = { path: '.cooperate/extensions/sticky-board/vendor-renewal', kind: 'extension' }
const PRICING: WorkspaceSearchItemFolder = { path: 'boards/competitor-pricing', kind: 'extension' }
const TEAM: WorkspaceSearchItemFolder = { path: '.cooperate/extensions/client-tracker/northwind-team', kind: 'extension' }

function search(query: string, options: Partial<WorkspaceSearchOptions> = {}, folders: WorkspaceSearchItemFolder[] = [RENEWAL, PRICING, TEAM]) {
  return workspaceSearch(root, { query, itemFolders: folders, ...options }, config)
}
async function put(file: string, text: string): Promise<void> { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), text) }
function itemYaml(id: string, extension: string, kind: string, name: string, extra = ''): string {
  return `id: ${id}\nextension: ${extension}\nkind: ${kind}\nname: ${name}\ndescription: Quokka planning notes\nsettings: {}\nformatVersion: 1\ncreated: 2026-11-10T09:00:00.000Z\narchivedAt: null\ncontrollers: []\n${extra}`
}
function record(kind: string, id: string, fields: string, body: string): string {
  return `---\nkind: ${kind}\nid: ${id}\n${fields}created: 2026-11-10T09:00:00.000Z\nupdated: 2026-11-11T10:00:00.000Z\nupdatedBy:\n  kind: user\n---\n${body}\n`
}
async function seed(): Promise<void> {
  await put(`${RENEWAL.path}/item.yaml`, itemYaml('itm_aaaaaa', 'sticky-board', 'board', 'Vendor renewal'))
  await put(`${RENEWAL.path}/README.md`, '# Vendor renewal\n\nA wombat wrote this README.\n')
  await put(`${RENEWAL.path}/.history/2026-11-11.jsonl`, '{"at":"2026-11-11T10:00:00.000Z","by":{"kind":"user"},"changes":[{"action":"add","record":"note_aaaaaa","narwhal":true}]}\n')
  await put(`${RENEWAL.path}/.backups/bk_aaaaaa/records/note_aaaaaa.md`, record('note', 'note_aaaaaa', '', 'An ocelot from before the upgrade'))
  await put(`${RENEWAL.path}/files/note_aaaaaa/contract.txt`, 'The attached pangolin contract\n')
  await put(`${RENEWAL.path}/records/note_aaaaaa.md`, record('note', 'note_aaaaaa', 'color: yellow\ngroup: group_cccccc\ndue: 2026-12-01\n', 'Call Northwind about the renewal terms\n\nThey want a longer notice period.'))
  await put(`${RENEWAL.path}/records/note_bbbbbb.md`, record('note', 'note_bbbbbb', 'color: teal\ntags:\n  - pricing\n  - uplift\n', 'Northwind proposes a 12% uplift'))
  await put(`${RENEWAL.path}/records/group_cccccc.md`, record('group', 'group_cccccc', 'name: Open questions\n', ''))
  await put(`${PRICING.path}/item.yaml`, itemYaml('itm_bbbbbb', 'sticky-board', 'board', 'Competitor pricing'))
  await put(`${PRICING.path}/README.md`, '# Competitor pricing\n\nA wombat wrote this README too.\n')
  await put(`${PRICING.path}/files/note_dddddd/prices.txt`, 'An attached pangolin price list\n')
  await put(`${PRICING.path}/records/note_dddddd.md`, record('note', 'note_dddddd', 'color: yellow\n', 'Contoso is $6 a seat under Northwind'))
  await put(`${TEAM.path}/item.yaml`, itemYaml('itm_cccccc', 'client-tracker', 'contacts', 'Northwind team'))
  await put(`${TEAM.path}/records/person_eeeeee.md`, record('person', 'person_eeeeee', 'name: Dana Ruiz\ncompany: Northwind Traders\nseats: 480\n', ''))
  await put('contracts/northwind-msa.md', 'Master services agreement with Northwind Traders\n')
}

test('T-U-133 a record is found by its text as an item of its extension, with its item and its record', async () => {
  await seed()
  const result = await search('renewal terms')
  const hit = result.hits.find(candidate => candidate.record === 'note_aaaaaa')!
  expect(hit).toMatchObject({
    path: path.join(root, RENEWAL.path, 'records', 'note_aaaaaa.md'), section: 'body', record: 'note_aaaaaa',
    item: { id: 'itm_aaaaaa', extension: 'sticky-board', kind: 'board', name: 'Vendor renewal', archived: false, folder: RENEWAL.path, recordKind: 'note', summary: 'Call Northwind about the renewal terms', part: 'body' },
  })
  expect(hit.line).toBeUndefined()
  expect(hit.snippet).toContain('renewal terms')
  // Text past the first line is found too; the summary stays the first line.
  expect(extensionItem((await search('notice period')).hits[0])).toMatchObject({ summary: 'Call Northwind about the renewal terms', part: 'body' })
})

test('T-U-133 a record is found by a field value: text, a date and each entry of a list; the hit names the field', async () => {
  await seed()
  expect((await search('Dana')).hits[0]).toMatchObject({ section: 'field-name', record: 'person_eeeeee', item: { extension: 'client-tracker', kind: 'contacts', recordKind: 'person', summary: 'Dana Ruiz', part: 'name' } })
  expect((await search('uplift', { mode: 'literal' })).hits.map(hit => [hit.record, extensionItem(hit)?.part])).toStrictEqual([['note_bbbbbb', 'body'], ['note_bbbbbb', 'tags']])
  expect((await search('2026-12-01', { mode: 'literal' })).hits.map(hit => extensionItem(hit)?.part)).toStrictEqual(['due'])
  // A record with no text of its own is summarised by its name.
  expect(extensionItem((await search('questions')).hits[0])).toMatchObject({ recordKind: 'group', summary: 'Open questions', part: 'name' })
})

test('T-U-133 a number field is not searched, in any mode: alone, in a list, whole or in part', async () => {
  await seed()
  await put(`${RENEWAL.path}/records/note_ffffff.md`, record('note', 'note_ffffff', 'x: 7341\ny: -52.75\nscores:\n  - 9182\n  - gold\nseat: "6604"\n', 'A note placed at a spot'))
  for (const mode of ['rank', 'literal', 'regex'] as const) {
    for (const query of ['480', '7341', '52.75', '9182', '734']) expect((await search(query, { mode })).hits, `${query} ${mode}`).toStrictEqual([])
    expect((await search('7341', { mode, kinds: ['extension'] })).extensions, mode).toBeUndefined()
  }
  expect((await search('\\d{4}', { mode: 'regex', kinds: ['extension'] })).hits.map(hit => extensionItem(hit)?.part).sort()).toStrictEqual(['due', 'seat'])
  // What is beside a number is still found: the text in the same list, a number kept as text, and the record's own text.
  expect((await search('gold', { mode: 'literal' })).hits.map(hit => [hit.record, extensionItem(hit)?.part])).toStrictEqual([['note_ffffff', 'scores']])
  expect((await search('6604')).hits.map(hit => [hit.record, extensionItem(hit)?.part])).toStrictEqual([['note_ffffff', 'seat']])
  expect((await search('spot')).hits[0]?.record).toBe('note_ffffff')
  // A record that holds only numbers is still summarised by one, and is found by nothing.
  await put(`${RENEWAL.path}/records/note_eeeeee.md`, record('note', 'note_eeeeee', 'x: 6012\n', ''))
  expect((await search('6012')).hits).toStrictEqual([])
})

test('T-U-133 an item is found by its own name: a hit with the item, the part "name" and no record', async () => {
  await seed()
  for (const mode of ['rank', 'literal', 'regex'] as const) {
    const result = await search('Competitor', { mode })
    expect(result.hits, mode).toHaveLength(1)
    expect(result.hits[0], mode).toMatchObject({ path: path.join(root, PRICING.path, 'item.yaml'), section: 'name', snippet: 'Competitor pricing' })
    expect(result.hits[0]!.item, mode).toStrictEqual({ id: 'itm_bbbbbb', extension: 'sticky-board', kind: 'board', name: 'Competitor pricing', archived: false, folder: PRICING.path, part: 'name' })
    expect(result.hits[0], mode).not.toHaveProperty('record')
    expect(result.hits[0]!.line, mode).toBeUndefined()
    expect(result.kindCounts, mode).toMatchObject({ file: 0, extension: 1 })
    expect(result.extensions, mode).toStrictEqual([{ id: 'sticky-board', count: 1 }])
    expect((await search('Competitor', { mode, kinds: ['file'] })).hits, mode).toStrictEqual([])
    expect((await search('Competitor', { mode, kinds: ['extension'], extensions: ['client-tracker'] })).hits, mode).toStrictEqual([])
  }
  // The item and its records are separate results; a name match ranks above the same words in a record's text.
  const both = await search('renewal')
  expect(both.hits.map(hit => hit.record ?? 'item')).toStrictEqual(['item', 'note_aaaaaa'])
  // Nothing else of item.yaml is found, and never as a file.
  expect((await search('item.yaml', { mode: 'filename' })).hits).toStrictEqual([])
})

test('T-U-133 an item with no name of its own has no name to find; a renamed one is found by the new name only', async () => {
  await seed()
  await put(`${PRICING.path}/item.yaml`, itemYaml('itm_bbbbbb', 'sticky-board', 'board', '""'))
  expect((await search('Untitled')).hits).toStrictEqual([])
  expect((await search('Competitor')).hits).toStrictEqual([])
  expect(extensionItem((await search('Contoso')).hits[0])).toMatchObject({ name: 'Untitled', recordKind: 'note' })
  await put(`${PRICING.path}/item.yaml`, itemYaml('itm_bbbbbb', 'sticky-board', 'board', 'Rival price list'))
  expect((await search('Rival')).hits.map(hit => extensionItem(hit)?.name)).toStrictEqual(['Rival price list'])
  expect((await search('Competitor')).hits).toStrictEqual([])
})

test('T-U-133 an index made before item names were searched and numbers left out is read again', async () => {
  await seed()
  expect((await search('Competitor')).hits).toHaveLength(1)
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(root, '.cooperate', 'workspace-search.sqlite'))
  const itemFile = path.join(root, PRICING.path, 'item.yaml')
  db.exec('PRAGMA user_version=4')
  db.prepare('DELETE FROM sections WHERE path=?').run(itemFile)
  db.prepare('DELETE FROM section_rows WHERE path=?').run(itemFile)
  db.prepare('DELETE FROM items WHERE path=?').run(itemFile)
  db.close()
  expect((await search('Competitor')).hits.map(hit => hit.section)).toStrictEqual(['name'])
})

test('T-U-133 records are never file results, in any mode; files beside them still are', async () => {
  await seed()
  for (const mode of ['rank', 'literal', 'regex'] as const) {
    const result = await search('Northwind', { mode })
    const records = result.hits.filter(hit => hit.record)
    expect(new Set(records.map(hit => hit.record)), mode).toStrictEqual(new Set(['note_aaaaaa', 'note_bbbbbb', 'note_dddddd', 'person_eeeeee']))
    expect(records.every(hit => extensionItem(hit) && hit.line === undefined), mode).toBe(true)
    expect(result.hits.filter(hit => !hit.item).map(hit => path.relative(root, hit.path)), mode).toStrictEqual(['contracts/northwind-msa.md'])
    // The four records, and the item called "Northwind team".
    expect(result.kindCounts, mode).toMatchObject({ file: 1, extension: 5 })
    expect((await search('Northwind', { mode, kinds: ['file'] })).hits.map(hit => path.relative(root, hit.path)), mode).toStrictEqual(['contracts/northwind-msa.md'])
  }
  // A file name search never offers a record's file, wherever its item is saved.
  expect((await search('note_', { mode: 'filename' })).hits).toStrictEqual([])
})

test('T-U-133 frontmatter, ids, dates CoOperate sets and links to other records are never found', async () => {
  await seed()
  for (const query of ['note_aaaaaa', 'group_cccccc', 'itm_aaaaaa', 'updatedBy', 'formatVersion', '10:00:00', 'color', 'kind']) {
    expect((await search(query)).hits, query).toStrictEqual([])
    expect((await search(query, { mode: 'literal' })).hits, query).toStrictEqual([])
  }
})

test('T-U-133 item.yaml, README.md, .history, .backups and attached files are not searched, in the workspace storage or in a kept folder', async () => {
  await seed()
  for (const query of ['quokka', 'wombat', 'narwhal', 'ocelot', 'pangolin']) {
    for (const mode of ['rank', 'literal'] as const) expect((await search(query, { mode })).hits, `${query} ${mode}`).toStrictEqual([])
    expect((await search(query, { mode: 'literal', respectIgnore: false })).hits, query).toStrictEqual([])
  }
  expect((await search('README', { mode: 'filename' })).hits).toStrictEqual([])
  expect((await search('prices', { mode: 'filename' })).hits).toStrictEqual([])
})

test('T-U-133 results count per extension, most first, and narrow to the extension kind or to some extensions', async () => {
  await seed()
  const all = await search('Northwind')
  // An item found by its own name counts with its extension's records: the tracker's person and its "Northwind team".
  expect(all.extensions).toStrictEqual([{ id: 'sticky-board', count: 3 }, { id: 'client-tracker', count: 2 }])
  const records = await search('Northwind', { kinds: ['extension'] })
  expect(records.hits.every(hit => extensionItem(hit))).toBe(true)
  expect(new Set(records.hits.map(hit => hit.record ?? extensionItem(hit)!.id)).size).toBe(5)
  // The counts say what matched before the filter, so the chips stay.
  const tracker = await search('Northwind', { kinds: ['extension'], extensions: ['client-tracker'] })
  expect(new Set(tracker.hits.map(hit => hit.record ?? extensionItem(hit)!.id))).toStrictEqual(new Set(['person_eeeeee', 'itm_cccccc']))
  expect(tracker.extensions).toStrictEqual(all.extensions)
  expect(tracker.kindCounts).toMatchObject({ file: 1, extension: 5 })
  expect((await search('Northwind', { mode: 'literal', kinds: ['extension'], extensions: ['sticky-board'] })).hits.map(hit => hit.record)).toStrictEqual(['note_dddddd', 'note_aaaaaa', 'note_bbbbbb'])
  // Naming extensions narrows extension results only.
  expect((await search('Northwind', { extensions: ['client-tracker'] })).hits.filter(hit => !hit.item)).toHaveLength(1)
  expect((await search('Northwind', { kinds: ['extension'], extensions: ['no-such'] })).hits).toStrictEqual([])
  expect((await search('wombat')).extensions).toBeUndefined()
})

test('T-U-133 the records of an extension nothing else knows (a removed one) are still found', async () => {
  await put('.cooperate/extensions/gone-extension/old-list/item.yaml', itemYaml('itm_dddddd', 'gone-extension', 'list', 'Old list'))
  await put('.cooperate/extensions/gone-extension/old-list/records/entry_ffffff.md', record('entry', 'entry_ffffff', '', 'Remember the axolotl'))
  const result = await search('axolotl', {}, [{ path: '.cooperate/extensions/gone-extension/old-list', kind: 'extension' }])
  expect(result.hits[0]).toMatchObject({ record: 'entry_ffffff', item: { id: 'itm_dddddd', extension: 'gone-extension', kind: 'list', name: 'Old list', recordKind: 'entry' } })
  expect(result.extensions).toStrictEqual([{ id: 'gone-extension', count: 1 }])
})

test('T-U-133 an archived item\'s records are left out unless archived results are asked for', async () => {
  await seed()
  await put(`${PRICING.path}/item.yaml`, itemYaml('itm_bbbbbb', 'sticky-board', 'board', 'Competitor pricing').replace('archivedAt: null', 'archivedAt: 2026-11-12T08:00:00.000Z'))
  for (const mode of ['rank', 'literal'] as const) {
    expect((await search('Contoso', { mode })).hits, mode).toStrictEqual([])
    const shown = await search('Contoso', { mode, includeArchived: true })
    expect(shown.hits[0], mode).toMatchObject({ record: 'note_dddddd', item: { archived: true } })
    // The archived item itself follows the same rule.
    expect((await search('Competitor', { mode })).hits, mode).toStrictEqual([])
    expect((await search('Competitor', { mode })).extensions, mode).toBeUndefined()
    expect((await search('Competitor', { mode, includeArchived: true })).hits.map(hit => extensionItem(hit)), mode).toStrictEqual([expect.objectContaining({ id: 'itm_bbbbbb', part: 'name', archived: true })])
  }
  expect((await search('Northwind')).kindCounts?.extension).toBe(4)
  // Restored: found again.
  await put(`${PRICING.path}/item.yaml`, itemYaml('itm_bbbbbb', 'sticky-board', 'board', 'Competitor pricing'))
  expect((await search('Contoso')).hits[0]?.record).toBe('note_dddddd')
})

test('T-U-133 a hidden item is never returned and none of its files turns up as a file; without a list nothing of an item is returned', async () => {
  await seed()
  const hidden = [RENEWAL, { ...PRICING, hidden: true }, TEAM]
  for (const mode of ['rank', 'literal'] as const) {
    const result = await search('Contoso', { mode, includeArchived: true }, hidden)
    expect(result.hits, mode).toStrictEqual([])
    expect(result.kindCounts, mode).toStrictEqual({ file: 0, board: 0, map: 0, chat: 0, artifact: 0 })
  }
  expect((await search('wombat', { mode: 'literal' }, hidden)).hits).toStrictEqual([])
  // A caller that passes no folders: the workspace's own storage is a dot folder; the kept folder's files are ordinary files again.
  const none = await workspaceSearch(root, { query: 'Northwind' }, config)
  expect(none.hits.some(hit => hit.item || hit.record)).toBe(false)
  expect(none.hits.every(hit => !hit.path.includes(`${path.sep}.cooperate${path.sep}`))).toBe(true)
})

test('T-U-133 a changed, added or removed record is picked up by the next search; a renamed item is shown by its new name', async () => {
  await seed()
  expect((await search('capybara')).hits).toStrictEqual([])
  await put(`${RENEWAL.path}/records/note_aaaaaa.md`, record('note', 'note_aaaaaa', '', 'Ask about the capybara clause'))
  await put(`${RENEWAL.path}/records/note_ffffff.md`, record('note', 'note_ffffff', '', 'A second capybara note'))
  expect(new Set((await search('capybara')).hits.map(hit => hit.record))).toStrictEqual(new Set(['note_aaaaaa', 'note_ffffff']))
  expect((await search('renewal terms', { mode: 'literal' })).hits).toStrictEqual([])
  await fs.rm(path.join(root, RENEWAL.path, 'records', 'note_ffffff.md'))
  await put(`${RENEWAL.path}/item.yaml`, itemYaml('itm_aaaaaa', 'sticky-board', 'board', 'Supplier renewal'))
  const after = await search('capybara')
  expect(after.hits.map(hit => [hit.record, extensionItem(hit)?.name])).toStrictEqual([['note_aaaaaa', 'Supplier renewal']])
  // The item's folder went (deleted, or kept somewhere else): its records are no longer found.
  expect((await search('capybara', {}, [PRICING, TEAM])).hits).toStrictEqual([])
})

test('T-U-133 a record whose frontmatter cannot be read is still a record; a folder without a readable item.yaml yields nothing, not even files', async () => {
  await seed()
  await put(`${RENEWAL.path}/records/note_999999.md`, '---\ncolor: [unclosed\n---\nA malformed meerkat note\n')
  expect((await search('meerkat')).hits[0]).toMatchObject({ record: 'note_999999', item: { recordKind: 'note', summary: 'A malformed meerkat note' } })
  await put(`${PRICING.path}/item.yaml`, 'not: [an item')
  for (const mode of ['rank', 'literal'] as const) expect((await search('Contoso', { mode })).hits, mode).toStrictEqual([])
  // Files that are not records are left alone: a stray file in records/, and a folder that is not there.
  await put(`${RENEWAL.path}/records/notes.txt`, 'a stray ibex file')
  expect((await search('ibex', { mode: 'literal' })).hits).toStrictEqual([])
  expect((await search('Northwind', {}, [RENEWAL, { path: 'no/such/folder', kind: 'extension' }, { path: '../outside', kind: 'extension' }])).kindCounts?.extension).toBe(2)
})
