import { afterEach, beforeEach, expect, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { listItemFolder, readItemFolder } from './boardMapItems'
import { writeBoard, writeCard, writeMap, writeNode } from './boardMapFolders.test-support'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
beforeEach(async () => { root = await fs.realpath(makeTestTemp('board-map-items-')) })
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

async function read(folder: string, kind: 'board' | 'map') {
  const abs = path.join(root, folder)
  const listing = await listItemFolder(abs, kind)
  return { listing, ...(await readItemFolder(abs, folder, kind, listing.files)) }
}

test('T-U-005 board and map entries carry name and description parts and count only live items', async () => {
  await writeBoard(root, 'plans', { id: 'brd_aaaaaa', name: 'Q4 Planning', description: 'vendor renewals and budget' }, [
    { id: 'crd_000001', title: 'Live', status: 'to-do' },
    { id: 'crd_000002', title: 'Gone', status: 'done', archived: true },
  ])
  const board = await read('plans', 'board')
  expect(board.items[0]).toMatchObject({
    path: path.join(root, 'plans/board.yaml'),
    meta: { kind: 'board', container: { kind: 'board', id: 'brd_aaaaaa', name: 'Q4 Planning' }, title: 'Q4 Planning', count: 1, archived: false, folder: 'plans' },
    parts: [{ section: 'name', part: 'name', text: 'Q4 Planning' }, { section: 'description', part: 'description', text: 'vendor renewals and budget' }],
  })
  await writeMap(root, '.cooperate/maps/m', { id: 'map_bbbbbb', name: 'Vendor map' }, [{ id: 'nod_000001', title: 'Contracts', parent: null }])
  const map = await read('.cooperate/maps/m', 'map')
  expect(map.items[0].meta).toMatchObject({ kind: 'map', title: 'Vendor map', count: 1 })
  // No description → no description part.
  expect(map.items[0].parts.map(part => part.part)).toStrictEqual(['name'])
})

test('T-U-006 a card is title, description and one part per comment, located in its column', async () => {
  await writeBoard(root, 'b', { id: 'brd_aaaaaa', name: 'Q4 Planning' }, [{
    id: 'crd_3fa2c1', title: 'Call the vendor', status: 'to-do', description: 'The renewal date moved.',
    comments: [{ at: '2026-11-02T17:00:00.000Z', author: 'cate-agent:pi', text: 'They confirmed the price.' }, { at: '2026-11-03T09:00:00.000Z', author: 'human:me', text: 'Get it in writing.' }],
  }])
  const card = (await read('b', 'board')).items[1]
  expect(card.meta).toMatchObject({ kind: 'card', id: 'crd_3fa2c1', title: 'Call the vendor', location: 'To-do', archived: false, container: { id: 'brd_aaaaaa', name: 'Q4 Planning' } })
  expect(card.parts).toStrictEqual([
    { section: 'title', part: 'title', text: 'Call the vendor' },
    { section: 'description', part: 'description', text: 'The renewal date moved.' },
    { section: 'comment-0', part: 'comment', text: 'They confirmed the price.' },
    { section: 'comment-1', part: 'comment', text: 'Get it in writing.' },
  ])
  expect(card.comments).toStrictEqual([['cate-agent:pi', '2026-11-02T17:00:00.000Z'], ['human:me', '2026-11-03T09:00:00.000Z']])
  // Frontmatter is never text.
  expect(card.parts.some(part => /crd_|2026-|k#a6cb15/.test(part.text))).toBe(false)
})

test('T-U-007 a map item has link-note parts and its parent as location; archived ancestors archive it', async () => {
  await writeMap(root, 'm', { id: 'map_bbbbbb', name: 'Vendor map' }, [
    { id: 'nod_000001', title: 'Contracts', parent: null, archived: true },
    { id: 'nod_000002', title: 'Acme Corp', parent: 'nod_000001', links: [{ other: 'nod_000003' }, { other: 'nod_000003', note: 'price fixed until March' }] },
    { id: 'nod_000003', title: 'Pricing', parent: null },
  ])
  const items = (await read('m', 'map')).items
  const acme = items.find(item => item.meta.id === 'nod_000002')!
  expect(acme.meta).toMatchObject({ kind: 'mapItem', location: 'Contracts', archived: true })
  expect(acme.parts).toContainEqual({ section: 'link-1', part: 'linkNote', text: 'price fixed until March' })
  expect(acme.parts.some(part => part.section === 'link-0')).toBe(false)
  const pricing = items.find(item => item.meta.id === 'nod_000003')!
  expect(pricing.meta.location).toBeUndefined()
  expect(pricing.meta.archived).toBe(false)
})

test('T-U-008 an escaped line that looks like a comment heading stays in the description', async () => {
  await writeBoard(root, 'b', { id: 'brd_aaaaaa', name: 'B' }, [{ id: 'crd_000001', title: 'T', status: 'to-do', description: 'Before\n\\### 2026-11-02T17:00:00.000Z — someone\nafter' }])
  const card = (await read('b', 'board')).items[1]
  expect(card.parts.filter(part => part.part === 'comment')).toStrictEqual([])
  expect(card.parts.find(part => part.part === 'description')!.text).toContain('### 2026-11-02T17:00:00.000Z — someone')
})

test('T-U-009 symlinked item files, dot entries and other files are never listed; broken cards are plain', async () => {
  await writeBoard(root, 'b', { id: 'brd_aaaaaa', name: 'B' }, [{ id: 'crd_000001', title: 'T', status: 'to-do' }])
  await writeCard(root, 'b', { id: 'crd_000002', title: 'Old', status: 'done', archived: true, file: 'archived/old.card.md' })
  await fs.mkdir(path.join(root, 'b/.history'))
  await fs.writeFile(path.join(root, 'b/.history/2026-11-02.jsonl'), 'secretword')
  await fs.writeFile(path.join(root, 'b/.seen'), 'secretword')
  await fs.writeFile(path.join(root, 'b/README.md'), 'readme')
  await fs.writeFile(path.join(root, 'outside.card.md'), 'outside')
  await fs.symlink(path.join(root, 'outside.card.md'), path.join(root, 'b/linked.card.md'))
  await fs.writeFile(path.join(root, 'b/broken.card.md'), 'no frontmatter brokenneedle')
  const { listing, items, plain } = await read('b', 'board')
  expect(listing.files.map(file => path.relative(path.join(root, 'b'), file))).toStrictEqual(['archived/old.card.md', 'board.yaml', 'broken.card.md', 'k#a6cb15-crd_000001.card.md'])
  expect(items.map(item => item.meta.id ?? 'board')).toStrictEqual(['board', 'crd_000002', 'crd_000001'])
  expect(plain).toStrictEqual([{ path: path.join(root, 'b/broken.card.md'), text: 'no frontmatter brokenneedle' }])
  // The hash follows the files' contents.
  await writeCard(root, 'b', { id: 'crd_000001', title: 'Changed', status: 'to-do' })
  expect((await listItemFolder(path.join(root, 'b'), 'board')).hash).not.toBe(listing.hash)
})

test('T-U-009 a folder without a readable config yields no items; its files are plain', async () => {
  await fs.mkdir(path.join(root, 'b'))
  await fs.writeFile(path.join(root, 'b/board.yaml'), ': not [ yaml')
  await writeCard(root, 'b', { id: 'crd_000001', title: 'T', status: 'to-do' })
  const { items, plain } = await read('b', 'board')
  expect(items).toStrictEqual([])
  expect(plain.map(entry => path.basename(entry.path)).sort()).toStrictEqual(['board.yaml', 'k#a6cb15-crd_000001.card.md'])
})
