// Test Plan: remote-works-like-local §4.1.4
import { expect, vi, test } from 'vitest'

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: vi.fn() }))

import { enrichExtensionHits, extensionSearchScope, type ExtensionSearchSources, type SearchedExtension } from './extensionSearchScope'
import type { WorkspaceSearchHit, WorkspaceSearchResult } from '../../shared/workspaceSearch'

const builder = { id: 'cate-agent:builder', kind: 'agent' as const, displayName: 'Builder' }
const other = { id: 'cate-agent:other', kind: 'agent' as const, displayName: 'Other' }
const ITEMS = [
  { extension: 'sticky-board', path: '.cooperate/extensions/sticky-board/vendor-renewal', archived: false, missing: false },
  { extension: 'sticky-board', path: 'boards/competitor-pricing', archived: false, missing: false },
  { extension: 'sticky-board', path: '.cooperate/extensions/sticky-board/old-plans', archived: true, missing: false },
  { extension: 'removed-list', path: '.cooperate/extensions/removed-list/groceries', archived: false, missing: false },
  { extension: 'sticky-board', path: 'boards/moved-away', archived: false, missing: true },
  { extension: 'being-checked', path: '.cooperate/extensions/being-checked/draft', archived: false, missing: false },
]
function sources(overrides: Partial<ExtensionSearchSources> = {}): ExtensionSearchSources {
  return {
    workspaceRoot: () => '/ws',
    items: async () => ITEMS,
    // An extension still being checked is its building chat's and the user's alone.
    visible: (extensionId, viewer) => extensionId !== 'being-checked' || viewer.kind === 'user' || (viewer.kind === 'agent' && viewer.id === builder.id),
    warn: vi.fn(),
    ...overrides,
  }
}

test('T-U-132 the scope is every registered item folder, in the workspace storage and in kept folders, as extension items', async () => {
  await expect(extensionSearchScope('w', { kind: 'human' }, {}, sources())).resolves.toStrictEqual([
    { path: '.cooperate/extensions/sticky-board/vendor-renewal', kind: 'extension' },
    { path: 'boards/competitor-pricing', kind: 'extension' },
    { path: '.cooperate/extensions/sticky-board/old-plans', kind: 'extension', hidden: true },
    { path: '.cooperate/extensions/removed-list/groceries', kind: 'extension' },
    { path: '.cooperate/extensions/being-checked/draft', kind: 'extension' },
  ])
})

test('T-U-132 an archived item is hidden unless archived results are asked for; an item whose folder is gone is left out', async () => {
  const asked = await extensionSearchScope('w', { kind: 'human' }, { includeArchived: true }, sources())
  expect(asked.find(folder => folder.path.endsWith('old-plans'))).toStrictEqual({ path: '.cooperate/extensions/sticky-board/old-plans', kind: 'extension' })
  expect(asked.some(folder => folder.path === 'boards/moved-away')).toBe(false)
  const notAsked = await extensionSearchScope('w', { kind: 'human' }, { includeArchived: false }, sources())
  // Hidden, not dropped: the folder is still passed, so its files never turn up as file results.
  expect(notAsked.find(folder => folder.path.endsWith('old-plans'))?.hidden).toBe(true)
})

test('T-U-132 a removed extension\'s items stay in the scope; an extension still being checked is hidden from agents other than its builder', async () => {
  const hiddenFor = async (caller: Parameters<typeof extensionSearchScope>[1]) =>
    (await extensionSearchScope('w', caller, { includeArchived: true }, sources())).filter(folder => folder.hidden).map(folder => folder.path)
  await expect(hiddenFor({ kind: 'human' })).resolves.toStrictEqual([])
  await expect(hiddenFor({ kind: 'api', actor: builder })).resolves.toStrictEqual([])
  await expect(hiddenFor({ kind: 'api', actor: other })).resolves.toStrictEqual(['.cooperate/extensions/being-checked/draft'])
  await expect(hiddenFor({ kind: 'api' })).resolves.toStrictEqual(['.cooperate/extensions/being-checked/draft'])
  expect((await extensionSearchScope('w', { kind: 'api', actor: other }, {}, sources())).some(folder => folder.path.includes('removed-list') && !folder.hidden)).toBe(true)
})

test('T-U-132 a remote workspace has an empty scope, and the registry is not asked; a registry that fails is logged and skipped', async () => {
  const items = vi.fn(async () => ITEMS)
  await expect(extensionSearchScope('w', { kind: 'human' }, {}, sources({ workspaceRoot: () => undefined, items }))).resolves.toStrictEqual([])
  expect(items).not.toHaveBeenCalled()
  const warn = vi.fn()
  await expect(extensionSearchScope('w', { kind: 'human' }, {}, sources({ items: async () => { throw new Error('registry unreadable') }, warn }))).resolves.toStrictEqual([])
  expect(warn).toHaveBeenCalledOnce()
})

function recordHit(extension: string, record: string, recordKind: string, name: string): WorkspaceSearchHit {
  return { path: `/ws/x/records/${record}.md`, section: 'body', sectionLabel: 'body', snippet: 'match', record,
    item: { id: 'itm_aaaaaa', extension, kind: 'board', name, archived: false, folder: 'x', recordKind, summary: 'A note', part: 'body' } }
}
const KNOWN: Record<string, SearchedExtension> = {
  'sticky-board': { name: 'Sticky Board', icon: 'note', removed: false, recordLabel: kind => ({ note: 'note', group: 'group' })[kind], kindLabel: kind => ({ board: 'board' })[kind] },
  'removed-list': { name: 'Shopping Lists', removed: true, recordLabel: kind => ({ entry: 'entry' })[kind], kindLabel: () => 'list' },
}

test('T-U-133 an item found by its own name is labelled with its kind in the extension\'s words, and has no record label; removed and unknown extensions follow the record rules', async () => {
  const itemHit = (extension: string, kind: string, name: string): WorkspaceSearchHit => ({ path: `/ws/${extension}/item.yaml`, section: 'name', sectionLabel: 'name', snippet: name,
    item: { id: 'itm_aaaaaa', extension, kind, name, archived: false, folder: extension, part: 'name' } })
  const enriched = await enrichExtensionHits({
    hits: [itemHit('sticky-board', 'board', 'Vendor renewal'), itemHit('removed-list', 'list', 'Groceries'), itemHit('never-known', 'sheet', 'Stuff'), itemHit('sticky-board', 'undeclared', 'Odd one')],
    stats: { indexed: 4, total: 4, failed: 0, failures: [] }, extensions: [{ id: 'sticky-board', count: 2 }, { id: 'removed-list', count: 1 }, { id: 'never-known', count: 1 }],
  }, id => KNOWN[id])
  expect(enriched.hits[0]).toMatchObject({ sectionLabel: 'board', item: { id: 'itm_aaaaaa', extension: 'sticky-board', kind: 'board', name: 'Vendor renewal', part: 'name', extensionName: 'Sticky Board', icon: 'note', kindLabel: 'board' } })
  for (const hit of enriched.hits) { expect(hit).not.toHaveProperty('record'); expect(hit.item).not.toHaveProperty('recordLabel'); expect(hit.item).not.toHaveProperty('recordKind') }
  expect(enriched.hits[0]!.item).not.toHaveProperty('removed')
  expect(enriched.hits[1]).toMatchObject({ sectionLabel: 'list', item: { extensionName: 'Shopping Lists', removed: true, kindLabel: 'list' } })
  expect(enriched.hits[1]!.item).not.toHaveProperty('icon')
  expect(enriched.hits[2]).toMatchObject({ sectionLabel: 'sheet', item: { extensionName: 'never-known', removed: true, kindLabel: 'sheet' } })
  // A kind the extension no longer declares is called by its id.
  expect(enriched.hits[3]).toMatchObject({ sectionLabel: 'undeclared', item: { kindLabel: 'undeclared' } })
  expect(enriched.extensions?.map(entry => [entry.id, entry.count])).toStrictEqual([['sticky-board', 2], ['never-known', 1], ['removed-list', 1]])
})

test('T-U-132 hits and counts get the extension\'s name and icon and the kinds in its words; a removed extension keeps its last name and has no icon', async () => {
  const fileHit: WorkspaceSearchHit = { path: '/ws/a.md', section: 'document', sectionLabel: 'a.md', snippet: 'match', line: 3 }
  const boardHit: WorkspaceSearchHit = { path: '/ws/b/board.yaml', section: 'name', sectionLabel: 'Name', snippet: 'match', item: { kind: 'board', container: { kind: 'board', id: 'brd_aaaaaa', name: 'B' }, title: 'B', archived: false, folder: 'b', part: 'name' } }
  const result: WorkspaceSearchResult = {
    hits: [fileHit, boardHit, recordHit('sticky-board', 'note_aaaaaa', 'note', 'Vendor renewal'), recordHit('removed-list', 'entry_bbbbbb', 'entry', 'Groceries'), recordHit('never-known', 'thing_cccccc', 'thing', 'Stuff')],
    stats: { indexed: 5, total: 5, failed: 0, failures: [] },
    extensions: [{ id: 'sticky-board', count: 1 }, { id: 'removed-list', count: 1 }, { id: 'never-known', count: 1 }],
  }
  const enriched = await enrichExtensionHits(result, id => KNOWN[id])
  expect(enriched.hits[0]).toBe(fileHit)
  expect(enriched.hits[1]).toBe(boardHit)
  expect(enriched.hits[2]).toMatchObject({ sectionLabel: 'note · Vendor renewal', record: 'note_aaaaaa', item: { id: 'itm_aaaaaa', extension: 'sticky-board', kind: 'board', extensionName: 'Sticky Board', icon: 'note', recordLabel: 'note', kindLabel: 'board' } })
  expect(enriched.hits[2].item).not.toHaveProperty('removed')
  expect(enriched.hits[3]).toMatchObject({ sectionLabel: 'entry · Groceries', item: { extensionName: 'Shopping Lists', removed: true, recordLabel: 'entry', kindLabel: 'list' } })
  expect(enriched.hits[3].item).not.toHaveProperty('icon')
  // An extension this computer never had: its id, its own kind names, shown as removed.
  expect(enriched.hits[4]).toMatchObject({ sectionLabel: 'thing · Stuff', item: { extensionName: 'never-known', removed: true, recordLabel: 'thing', kindLabel: 'board' } })
  expect(enriched.extensions).toStrictEqual([
    { id: 'sticky-board', count: 1, name: 'Sticky Board', icon: 'note' },
    { id: 'never-known', count: 1, name: 'never-known', removed: true },
    { id: 'removed-list', count: 1, name: 'Shopping Lists', removed: true },
  ])
  // Of extensions with as many results, the installed ones come first, then by name; more results always lead.
  const ordered = await enrichExtensionHits({ hits: [], stats: result.stats, extensions: [{ id: 'never-known', count: 2 }, { id: 'removed-list', count: 2 }, { id: 'sticky-board', count: 2 }, { id: 'zeta', count: 5 }] },
    id => id === 'zeta' ? { ...KNOWN['removed-list']!, name: 'Zeta' } : KNOWN[id])
  expect(ordered.extensions?.map(entry => entry.name)).toStrictEqual(['Zeta', 'Sticky Board', 'never-known', 'Shopping Lists'])
  // A result with nothing from an extension is handed back as it is, and nothing is looked up.
  const plain: WorkspaceSearchResult = { hits: [fileHit], stats: result.stats }
  const lookup = vi.fn()
  await expect(enrichExtensionHits(plain, lookup)).resolves.toBe(plain)
  expect(lookup).not.toHaveBeenCalled()
})

// T-U-23.4.07 (Remote Works Like Local Test Plan §4.1.4): a joined workspace's extension items
// are found among its server's; a server that gave nothing leaves no items and no error.
test('T-U-23.4.07 a joined root: the scope gives the server\'s extension item folders, asked with the archived choice, and reads nothing of this computer\'s', async () => {
  const items = vi.fn()
  const served = vi.fn(async () => [{ path: '.cooperate/data/notes-fixture/vendor-renewal', kind: 'record' as const }])
  await expect(extensionSearchScope('w', { kind: 'human' }, { includeArchived: true }, sources({ served, items } as never))).resolves.toStrictEqual([{ path: '.cooperate/data/notes-fixture/vendor-renewal', kind: 'record' }])
  expect(served).toHaveBeenCalledWith('w', { includeArchived: true })
  expect(items).not.toHaveBeenCalled()
})

test('T-U-23.4.07 a joined root whose server gave nothing (down, or older): no items, no error', async () => {
  const items = vi.fn()
  await expect(extensionSearchScope('w', { kind: 'human' }, {}, sources({ served: async () => [], items } as never))).resolves.toStrictEqual([])
  expect(items).not.toHaveBeenCalled()
})
