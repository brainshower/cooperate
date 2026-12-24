// Test Plan: agent-ui-redesign §5.2
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { rgPath } from '@vscode/ripgrep'
import { workspaceSearch, type WorkspaceSearchConfig } from './index'
import * as items from './boardMapItems'
import { boardMapItem, type WorkspaceSearchItemFolder, type WorkspaceSearchOptions } from '../../shared/workspaceSearch'
import { writeBoard, writeCard, writeMap, writeNode } from './boardMapFolders.test-support'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
let config: WorkspaceSearchConfig
beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('board-map-search-'))
  config = { rgPath, exclusions: ['node_modules'], validate: async file => { const safe = await fs.realpath(file); if (safe !== root && !safe.startsWith(root + path.sep)) throw new Error('outside scope'); return safe } }
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })

const BOARD: WorkspaceSearchItemFolder = { path: '.cooperate/boards/q4', kind: 'board' }
const MAP: WorkspaceSearchItemFolder = { path: '.cooperate/maps/vendors', kind: 'map' }
function search(query: string, options: Partial<WorkspaceSearchOptions> = {}, folders: WorkspaceSearchItemFolder[] = [BOARD, MAP]) {
  return workspaceSearch(root, { query, itemFolders: folders, ...options }, config)
}
async function put(file: string, text: string): Promise<void> { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), text) }
async function seed(): Promise<void> {
  await writeBoard(root, BOARD.path, { id: 'brd_aaaaaa', name: 'Q4 Planning', description: 'Hiring and vendor renewals' }, [
    { id: 'crd_3fa2c1', title: 'Call the vendor', status: 'to-do', description: 'The renewal date moved to December.', comments: [
      { at: '2026-11-02T17:00:00.000Z', author: 'cate-agent:pi', text: 'first' },
      { at: '2026-11-02T18:00:00.000Z', author: 'cate-agent:pi', text: 'second' },
      { at: '2026-11-02T19:00:00.000Z', author: 'cate-agent:pi', text: 'They confirmed the march price.' },
    ] },
    { id: 'crd_000002', title: 'Draft the budget', status: 'done', comments: [{ at: '2026-11-03T09:00:00.000Z', author: 'human:me', text: 'The vendor adds four percent.' }] },
  ])
  await writeMap(root, MAP.path, { id: 'map_bbbbbb', name: 'Vendor map', description: 'Who we buy from' }, [
    { id: 'nod_000001', title: 'Contracts', parent: null },
    { id: 'nod_000002', title: 'Acme Corp', parent: 'nod_000001', links: [{ other: 'nod_000003', note: 'pricing fixed until the renewal' }] },
    { id: 'nod_000003', title: 'Pricing', parent: null },
  ])
}

test('T-I-001 a board is found by its description and a map by its name; owner and participants are not text', async () => {
  await seed()
  const board = (await search('hiring')).hits
  expect(board).toHaveLength(1)
  expect(board[0]).toMatchObject({ path: path.join(root, BOARD.path, 'board.yaml'), section: 'description', item: { kind: 'board', title: 'Q4 Planning', part: 'description', count: 2, container: { kind: 'board', id: 'brd_aaaaaa' } } })
  expect(board[0].line).toBeUndefined()
  const map = (await search('vendor', { kinds: ['map'] })).hits
  expect(map.find(hit => hit.item?.kind === 'map')).toMatchObject({ section: 'name', item: { title: 'Vendor map', part: 'name' } })
  expect((await search('owner')).hits).toStrictEqual([])
  expect((await search('participants', { mode: 'literal' })).hits).toStrictEqual([])
})

test('T-I-002 frontmatter is never found; a comment hit names its section and comment', async () => {
  await seed()
  for (const query of ['crd_3fa2c1', 'nod_000002', '2026', 'a6cb15', 'linked_interrupts']) {
    expect((await search(query)).hits, query).toStrictEqual([])
    expect((await search(query, { mode: 'literal' })).hits, query).toStrictEqual([])
  }
  const hit = (await search('march')).hits[0]
  expect(hit).toMatchObject({ section: 'comment-2', item: { kind: 'card', id: 'crd_3fa2c1', location: 'To-do', part: 'comment', comment: { index: 2, authorId: 'cate-agent:pi', at: '2026-11-02T19:00:00.000Z' } } })
})

test('T-I-003 .history and .seen are never found', async () => {
  await seed()
  await put(`${BOARD.path}/.history/2026-11-02.jsonl`, 'secretword')
  await put(`${MAP.path}/.seen`, 'secretword')
  for (const mode of ['rank', 'literal', 'filename'] as const) expect((await search(mode === 'filename' ? '.seen' : 'secretword', { mode })).hits).toStrictEqual([])
})

test('T-I-004 a broken card is found as plain text while its siblings stay items', async () => {
  await seed()
  await put(`${BOARD.path}/broken.card.md`, 'no frontmatter brokenneedle')
  const broken = (await search('brokenneedle')).hits
  expect(broken).toHaveLength(1)
  expect(broken[0].path).toBe(path.join(root, BOARD.path, 'broken.card.md'))
  expect(broken[0].item).toBeUndefined()
  expect((await search('brokenneedle', { mode: 'literal' })).hits).toHaveLength(1)
  expect((await search('budget')).hits[0].item?.kind).toBe('card')
})

test('T-I-005 nothing else in .cooperate is ever returned, in any mode', async () => {
  await seed()
  await put('.cooperate/pi-agent/auth.json', '{"token":"vendor secretneedle"}')
  await put('.cooperate/workspace.json', '{"note":"secretneedle"}')
  await put('.cooperate/skills/x/SKILL.md', 'secretneedle')
  await put('notes.txt', 'plain vendor note')
  for (const mode of ['rank', 'literal', 'regex'] as const) expect((await search('secretneedle', { mode })).hits).toStrictEqual([])
  for (const name of ['auth.json', 'workspace.json', 'SKILL.md']) expect((await search(name, { mode: 'filename' })).hits).toStrictEqual([])
  const all = await search('vendor')
  expect(all.hits.every(hit => !hit.path.includes(`${path.sep}.cooperate${path.sep}`) || hit.item)).toBe(true)
})

test('T-I-006 a board in a visible folder appears once, as items, and never as file names', async () => {
  const folder: WorkspaceSearchItemFolder = { path: 'plans', kind: 'board' }
  await writeBoard(root, 'plans', { id: 'brd_cccccc', name: 'Plans' }, [{ id: 'crd_000001', title: 'Budget review', status: 'to-do' }])
  await put('plans/README.md', 'about this board')
  const first = await search('budget', {}, [folder])
  expect(new Set(first.hits.map(hit => hit.path)).size).toBe(1)
  expect(first.hits.every(hit => hit.item)).toBe(true)
  expect((await search('card.md', { mode: 'filename' }, [folder])).hits).toStrictEqual([])
  expect((await search('board.yaml', { mode: 'filename' }, [folder])).hits).toStrictEqual([])
  expect((await search('about this board', { mode: 'literal' }, [folder])).hits).toHaveLength(1)
  // Before the folder is known it was a plain file; once known it is not.
  await fs.rm(path.join(root, '.cooperate'), { recursive: true, force: true })
  expect((await search('budget', {}, [])).hits.some(hit => !hit.item)).toBe(true)
  expect((await search('budget', {}, [folder])).hits.every(hit => hit.item)).toBe(true)
})

test('T-I-007/008: edits, moves, comments, archiving, deletion and a column rename are picked up', async () => {
  await seed()
  const file = path.join(root, BOARD.path, 'k#a6cb15-crd_000002.card.md')
  expect((await search('zebra')).hits).toStrictEqual([])
  await writeCard(root, BOARD.path, { id: 'crd_000002', title: 'Draft the budget', status: 'done', description: 'zebra pricing' })
  expect((await search('zebra')).hits[0]).toMatchObject({ path: file, item: { location: 'Done' } })
  await writeCard(root, BOARD.path, { id: 'crd_000002', title: 'Draft the budget', status: 'to-do', description: 'zebra pricing' })
  expect(boardMapItem((await search('zebra')).hits[0])?.location).toBe('To-do')
  await writeCard(root, BOARD.path, { id: 'crd_000002', title: 'Draft the budget', status: 'to-do', description: 'zebra pricing', comments: [{ at: '2026-11-04T00:00:00.000Z', author: 'human:me', text: 'giraffe' }] })
  expect((await search('giraffe')).hits[0].item?.part).toBe('comment')
  await writeBoard(root, BOARD.path, { id: 'brd_aaaaaa', name: 'Q4 Planning', columns: [{ id: 'to-do', name: 'Backlog' }, { id: 'done', name: 'Done' }] })
  expect(boardMapItem((await search('zebra')).hits[0])?.location).toBe('Backlog')
  await writeCard(root, BOARD.path, { id: 'crd_000002', title: 'Draft the budget', status: 'to-do', description: 'zebra pricing', archived: true })
  expect((await search('zebra')).hits).toStrictEqual([])
  await writeCard(root, BOARD.path, { id: 'crd_000004', title: 'Brand new', status: 'to-do', description: 'okapi' })
  expect((await search('okapi')).hits).toHaveLength(1)
  await fs.rm(path.join(root, BOARD.path, 'k#a6cb15-crd_000004.card.md'))
  expect((await search('okapi')).hits).toStrictEqual([])
})

test('T-I-009/010: a relocated board shows once from its new place; a removed one vanishes from results and totals', async () => {
  await seed()
  const before = await search('budget')
  expect(before.hits).toHaveLength(1)
  await fs.rename(path.join(root, BOARD.path), path.join(root, 'plans'))
  const moved = await search('budget', {}, [{ path: 'plans', kind: 'board' }, MAP])
  expect(moved.hits.map(hit => hit.path)).toStrictEqual([path.join(root, 'plans', 'k#a6cb15-crd_000002.card.md')])
  const totalWithBoard = moved.stats.total
  const removed = await search('budget', {}, [MAP])
  expect(removed.hits.filter(hit => hit.item)).toStrictEqual([])
  // The folder's files are ordinary files again (it is visible), never items.
  expect(removed.stats.total).toBeLessThanOrEqual(totalWithBoard)
  await fs.rm(path.join(root, 'plans'), { recursive: true })
  expect((await search('budget', {}, [MAP])).hits).toStrictEqual([])
})

test('T-U-010 an unchanged folder is not read again', async () => {
  await seed()
  const reader = vi.spyOn(items, 'readItemFolder')
  await search('vendor')
  expect(reader).toHaveBeenCalledTimes(2)
  await search('budget')
  expect(reader).toHaveBeenCalledTimes(2)
  await writeCard(root, BOARD.path, { id: 'crd_000002', title: 'Draft the budget again', status: 'done' })
  await search('budget')
  expect(reader).toHaveBeenCalledTimes(3)
})

test('T-I-011 title beats comment, parts group per item with the best first, and items rank with files', async () => {
  await seed()
  await put('docs/vendors.txt', 'vendor vendor list')
  const result = await search('vendor')
  const paths = [...new Set(result.hits.map(hit => hit.path))]
  const callCard = paths.indexOf(path.join(root, BOARD.path, 'k#a6cb15-crd_3fa2c1.card.md'))
  const budgetCard = paths.indexOf(path.join(root, BOARD.path, 'k#a6cb15-crd_000002.card.md'))
  expect(callCard).toBeGreaterThanOrEqual(0)
  expect(budgetCard).toBeGreaterThan(callCard)
  expect(paths).toContain(path.join(root, 'docs/vendors.txt'))
  expect(result.hits[0].score).toBe(1)
  // Title outranks the same word in a comment, within and across items.
  const both = await search('renewal')
  const acme = both.hits.filter(hit => hit.item?.id === 'nod_000002')
  expect(acme.map(hit => hit.item?.part)).toStrictEqual(['linkNote'])
  await writeCard(root, BOARD.path, { id: 'crd_000005', title: 'Kiwi', status: 'to-do', comments: [{ at: '2026-11-04T00:00:00.000Z', author: 'human:me', text: 'kiwi notes' }] })
  const kiwi = (await search('kiwi')).hits
  expect(kiwi.map(hit => hit.item?.part)).toStrictEqual(['title', 'comment'])
  expect(kiwi[0].score).toBeGreaterThan(kiwi[1].score!)
})

test('T-I-013 text mode matches parts, honours case and whole word, and lists items after files', async () => {
  await seed()
  await put('notes.txt', 'renewal date for the office')
  const literal = await search('renewal date', { mode: 'literal' })
  expect(literal.hits.map(hit => hit.item?.part ?? 'file')).toStrictEqual(['file', 'description'])
  expect(literal.hits[1]).toMatchObject({ snippet: 'The renewal date moved to December.', column: 5 })
  expect((await search('Renewal', { mode: 'literal', matchCase: true })).hits).toStrictEqual([])
  expect((await search('date', { mode: 'literal', wholeWord: true })).hits.some(hit => hit.item)).toBe(true)
  expect((await search('dat', { mode: 'literal', wholeWord: true })).hits).toStrictEqual([])
  expect(boardMapItem((await search('marc?h', { mode: 'regex' })).hits[0])?.comment?.index).toBe(2)
  await expect(search('(', { mode: 'regex' })).rejects.toThrow()
  expect((await search('status: to-do', { mode: 'literal' })).hits).toStrictEqual([])
})

test('T-I-014 kinds narrow results without changing counts; include patterns drop items, exclude patterns do not', async () => {
  await seed()
  await put('a.txt', 'vendor one')
  await put('b.txt', 'vendor two')
  const all = await search('vendor')
  expect(all.kindCounts).toStrictEqual({ file: 2, board: 3, map: 1, chat: 0, artifact: 0 })
  const boards = await search('vendor', { kinds: ['board'] })
  expect(boards.kindCounts).toStrictEqual(all.kindCounts)
  expect(boards.hits.every(hit => boardMapItem(hit)?.container.kind === 'board')).toBe(true)
  const paged = await search('vendor', { kinds: ['board'], limit: 1 })
  expect(paged.cursor).toBe('1')
  const included = await search('vendor', { includes: ['*.txt'] })
  expect(included.hits.every(hit => !hit.item)).toBe(true)
  expect(included.kindCounts).toStrictEqual({ file: 2, board: 0, map: 0, chat: 0, artifact: 0 })
  expect((await search('vendor', { excludes: ['*.md', '*.yaml'] })).kindCounts?.board).toBe(3)
  expect((await search('vendor', { mode: 'literal', kinds: ['map'] })).hits.every(hit => boardMapItem(hit)?.container.kind === 'map')).toBe(true)
  expect((await search('vendor', { mode: 'filename', kinds: ['board'] })).hits).toStrictEqual([])
})

test('T-I-015 archived cards, boards and map items under an archived parent are hidden unless asked for', async () => {
  await seed()
  await writeCard(root, BOARD.path, { id: 'crd_000007', title: 'Old lemur', status: 'done', archived: true })
  expect((await search('lemur')).hits).toStrictEqual([])
  expect((await search('lemur')).kindCounts?.board).toBe(0)
  expect((await search('lemur', { includeArchived: true })).hits[0].item).toMatchObject({ archived: true, id: 'crd_000007' })
  await writeNode(root, MAP.path, { id: 'nod_000001', title: 'Contracts', parent: null, archived: true })
  expect((await search('acme')).hits).toStrictEqual([])
  expect((await search('acme', { includeArchived: true })).hits[0].item?.archived).toBe(true)
  await writeBoard(root, BOARD.path, { id: 'brd_aaaaaa', name: 'Q4 Planning', archived: true })
  expect((await search('budget')).hits).toStrictEqual([])
  expect((await search('budget', { includeArchived: true })).hits[0].item?.archived).toBe(true)
})

test('T-I-016 a hidden folder gives no hits, counts, pages or failures', async () => {
  await seed()
  await put(`${BOARD.path}/broken.card.md`, 'no frontmatter vendor')
  const hidden = [{ ...BOARD, hidden: true }, MAP]
  const result = await search('vendor', {}, hidden)
  expect(result.hits.every(hit => !hit.path.startsWith(path.join(root, BOARD.path)))).toBe(true)
  expect(result.kindCounts?.board).toBe(0)
  expect(result.cursor).toBeUndefined()
  const visible = await search('vendor')
  expect(result.stats.total).toBeLessThan(visible.stats.total)
  expect((await search('vendor', { mode: 'literal' }, hidden)).hits.every(hit => !hit.path.startsWith(path.join(root, BOARD.path)))).toBe(true)
})

test('an index from before board and map search is kept: documents are not re-read, board and map files become items', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  await seed()
  await put('notes/plan.md', '# Plan\n\nThe vendor renewal plan.')
  // The earlier index: no item folders, so board and map files are plain text.
  await search('vendor', {}, [])
  const file = path.join(root, '.cooperate', 'workspace-search.sqlite')
  const open = (): InstanceType<typeof DatabaseSync> => new DatabaseSync(file)
  let db = open()
  db.exec('PRAGMA user_version=4')
  const planRow = (): unknown => db.prepare("SELECT rowid FROM sections WHERE path LIKE '%plan.md'").get()
  const before = planRow()
  expect(before).toBeDefined()
  db.close()

  const hits = (await search('vendor')).hits
  db = open()
  expect(planRow()).toStrictEqual(before)
  db.close()
  expect(hits.some(hit => hit.path.endsWith('plan.md') && !hit.item)).toBe(true)
  expect(hits.filter(hit => hit.path.includes(BOARD.path) || hit.path.includes(MAP.path)).every(hit => hit.item)).toBe(true)
  expect(boardMapItem(hits.find(hit => hit.item?.kind === 'card') ?? {})?.title).toBe('Call the vendor')
})

test('T-I-26.1.06 supplies visible names and change times without returning search content', async () => {
  await seed()
  await put('brief.md', 'Secret body')
  const result = await search('', { startingPoints: true }, [{ ...BOARD, hidden: true }, MAP])
  expect(result.hits).toStrictEqual([])
  expect(result.startingPoints).toStrictEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'map', name: 'Vendor map', changed: expect.any(Number) }),
    expect.objectContaining({ kind: 'document', name: 'brief.md', changed: expect.any(Number) }),
  ]))
  expect(JSON.stringify(result)).not.toMatch(/Secret body|Q4 Planning|Call the vendor/)
})
