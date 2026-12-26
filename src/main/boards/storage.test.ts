// REQ-055: stale priority/tags are covered in nodes/nodeFile.test.ts; current records omit them.
// Test Plan: phase-5-multi-agent-research §4.1
import fs from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { stringify } from 'yaml'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import * as atomic from '../writeJsonAtomic'
import * as cardFile from './cardFile'
import { parseCard, readCardFrontmatter, serializeCard } from './cardFile'
import { openBoard } from './boardStore'
import { boardOps } from './boardOps'
import { appendHistory, deriveCardTiming, readHistory } from './history'
import { createWorkspaceBoardStore } from './boardRegistry'
import { createLockStore } from '../locks/lockStore'
import type { BoardConfig, CardRecord } from '../../shared/boards'
import { makeTestTemp } from '../../test/testTempFolder'
const folders: string[] = []; const stores: Array<{ close(): Promise<void> }> = []
afterEach(async () => { await Promise.all(stores.splice(0).map((store) => store.close())); await Promise.all(folders.splice(0).map((folder) => fs.rm(folder, { recursive: true, force: true }))); vi.restoreAllMocks() })
const timestamp = '2026-09-14T08:00:00.000Z'
function config(): BoardConfig { return { id: 'brd_123abc', name: 'Research', slug: 'research', owner: 'human:123', created_by: 'human:123', created_at: timestamp, updated_at: timestamp, archived_at: null, visibility: 'workspace', participants: [], stalled_after_minutes: 5, long_running_after_minutes: 60, columns: [{ id: 'todo', name: 'To-do', order: 0 }, { id: 'flight', name: 'In-flight', order: 1 }, { id: 'blocked', name: 'Blocked', order: 2 }, { id: 'done', name: 'Done', order: 3, terminal: true }] } }
function card(): CardRecord { return { id: 'crd_123abc', status: 'todo', order: 'U', title: 'First', assignee: null, blocks: [], waits_for: [], blocked_on: null, linked_interrupts: [], created_at: timestamp, updated_at: timestamp, work_started_at: null, entered_column_at: timestamp, last_activity_at: timestamp, archived_at: null, description: '', comments: [], filename: 'U-first.card.md' } }
async function fixture() { const root = makeTestTemp('board-'); folders.push(root); const folder = path.join(root, 'research'); await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'board.yaml'), stringify(config())); return { root, folder } }
async function opened(folder: string) { const store = await openBoard(folder); stores.push(store); return store }
describe('board files and history', () => {
  it('log.error:Could-not-publish-board-state-Error — a card read while the card is moved, which renames its file, reads the moved card', async () => {
    const { folder } = await fixture(); const store = await opened(folder); const next = card()
    await store.add(next, { action: 'card-created', actor: 'human:123', card: next.id })
    const unlink = fs.unlink.bind(fs)
    let reading: Promise<CardRecord> | undefined
    // Force the bad ordering: the read starts after the old file is gone, before the store notes the new name.
    vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
      await unlink(file)
      if (String(file) === path.join(folder, 'U-first.card.md')) reading ??= store.readCard(next.id)
    })
    const moved = await store.write(next.id, current => ({ ...current, status: 'done', order: 'V' }), { action: 'card-moved', actor: 'human:123', card: next.id, from: 'todo', to: 'done' })
    expect(moved.filename).toBe('V-first.card.md')
    expect(reading).toBeDefined()
    await expect(reading).resolves.toMatchObject({ id: next.id, status: 'done', filename: 'V-first.card.md' })
  })

  it('log.error:Could-not-publish-board-state-Error — a card read while a group move renames its file reads the moved card', async () => {
    const { folder } = await fixture(); const store = await opened(folder); const next = card()
    await store.add(next, { action: 'card-created', actor: 'human:123', card: next.id })
    const unlink = fs.unlink.bind(fs)
    let reading: Promise<CardRecord> | undefined
    vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
      await unlink(file)
      if (String(file) === path.join(folder, 'U-first.card.md')) reading ??= store.readCard(next.id)
    })
    await store.writeMany([next.id], async ([current]) => ({ cards: [{ ...current, status: 'done', order: 'V' }], events: [{ action: 'card-moved', actor: 'human:123', card: next.id, from: 'todo', to: 'done' }] }))
    expect(reading).toBeDefined()
    await expect(reading).resolves.toMatchObject({ id: next.id, status: 'done', filename: 'V-first.card.md' })
  })

  it('log.error:Could-not-publish-board-state — a card file removed outside the store is still an error when read', async () => {
    const { folder } = await fixture(); const store = await opened(folder); const next = card()
    await store.add(next, { action: 'card-created', actor: 'human:123', card: next.id })
    await fs.unlink(path.join(folder, 'U-first.card.md'))
    // ENOENT, or no-such-card once the watcher has reloaded: either way an error.
    await expect(store.readCard(next.id)).rejects.toThrow()
  })

  it('keeps watcher reloads outside an in-flight card commit', async () => {
    const { folder } = await fixture(); const store = await opened(folder); const next = card()
    await store.add(next, { action: 'card-created', actor: 'human:123', card: next.id })
    const write = atomic.writeTextAtomic
    let release!: () => void; let entered!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve }); const ready = new Promise<void>(resolve => { entered = resolve })
    vi.spyOn(atomic, 'writeTextAtomic').mockImplementationOnce(async (...args) => { entered(); await waiting; return write(...args) })
    const writing = store.write(next.id, current => ({ ...current, assignee: 'agent:owner' }), { action: 'card-assigned', actor: 'human:123', card: next.id })
    await ready
    const reloading = store.reload()
    try {
      await expect(Promise.race([reloading.then(() => 'reloaded'), new Promise(resolve => setTimeout(() => resolve('waiting'), 50))])).resolves.toBe('waiting')
    } finally { release(); await writing; await reloading }
    expect(store.read().cards.find(item => item.id === next.id)?.assignee).toBe('agent:owner')
    expect((await store.readCard(next.id)).assignee).toBe('agent:owner')
  })
  it('drains a paused card write and its history before relocating, rejecting late writes', async () => {
    const { root, folder } = await fixture()
    const workspace = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore() }); stores.push(workspace)
    const store = await workspace.register(folder); const next = card(); await store.add(next, { action: 'card-created', actor: 'human:123', card: next.id })
    const write = atomic.writeTextAtomic
    let release!: () => void; let entered!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve }); const ready = new Promise<void>(resolve => { entered = resolve })
    vi.spyOn(atomic, 'writeTextAtomic').mockImplementationOnce(async (...args) => { entered(); await waiting; return write(...args) })
    const writing = store.write(next.id, current => ({ ...current, title: 'Saved before move' }), { action: 'card-edited', actor: 'human:123', card: next.id })
    await ready
    let movingFinished = false
    const moving = boardOps.relocate({ actor: { id: 'human:123', kind: 'human', displayName: 'Human' }, sessionKey: 'human' }, workspace, { board: config().id, path: 'moved' }).then(result => { movingFinished = true; return result })
    await vi.waitFor(() => expect(vi.mocked(atomic.writeTextAtomic)).toHaveBeenCalledOnce())
    // Wait until detach has entered close; close is idempotent and must remain pending.
    const closing = store.close()
    await expect(store.appendEvent({ action: 'card-edited', actor: 'human:123', card: next.id })).rejects.toThrow('closing')
    expect(movingFinished).toBe(false)
    release(); await writing; await closing; await moving
    await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    const moved = workspace.resolveBoard(config().id)
    expect((await moved.readCard(next.id)).title).toBe('Saved before move')
    await expect(readHistory(moved)).resolves.toContainEqual(expect.objectContaining({ action: 'card-edited', card: next.id }))
  })

  it('T-U-5.1.14 renders summaries without parsing bodies, logs asymmetric edges without repair, and accepts legacy clocks', async () => {
    const { folder } = await fixture(); const next = card(); next.blocks = ['crd_aabbcc']; const text = serializeCard(next).replace('work_started_at: null\n', '')
    await fs.writeFile(path.join(folder, next.filename), text)
    const bodyParser = vi.spyOn(cardFile, 'parseCardBody'); const logger = { error: vi.fn(), warn: vi.fn() }
    const store = await openBoard(folder, { logger }); stores.push(store)
    expect(store.read().cards[0]).toMatchObject({ work_started_at: null, blocks: ['crd_aabbcc'] }); expect(bodyParser).not.toHaveBeenCalled(); expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('One-sided edge'))
    await expect(fs.readFile(path.join(folder, next.filename), 'utf8')).resolves.toBe(text)
  })
  it('rejects a path-bearing order key and board symlinks before writing outside the board', async () => {
    const { folder, root } = await fixture(); const next = card(); next.order = '../../escape'
    expect(() => parseCard(serializeCard(next))).toThrow('Invalid card order')
    const outside = path.join(root, 'outside'); await fs.mkdir(outside); await fs.symlink(outside, path.join(folder, 'archived'))
    await expect(openBoard(folder)).rejects.toThrow('symlink')
    await expect(fs.readdir(outside)).resolves.toStrictEqual([])
  })
  it('allows repeated titles in different columns without overwriting either card', async () => {
    const { folder } = await fixture(); const store = await opened(folder); const a = card(); const b = { ...card(), id: 'crd_abcdef', status: 'done' }
    await store.add(a, { action: 'card-created', actor: 'human:123', card: a.id }); await store.add(b, { action: 'card-created', actor: 'human:123', card: b.id })
    expect(store.read().cards).toHaveLength(2); expect((await store.readCard(a.id)).status).toBe('todo'); expect((await store.readCard(b.id)).status).toBe('done'); expect(a.filename).not.toBe(b.filename)
  })

  it('T-U-5.1.12 round-trips 1,000 varied markdown cards byte-identically including escaped headers and Unicode', () => {
    let seed = 42; const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed }
    const pieces = ['研究 # title', 'Olá 😀', '\n\n', '### 2026-01-01T00:00:00Z — x', '\\### 2026-01-01T00:00:00Z — x', '## Comments', 'kind: hostile', '---', 'plain']
    for (let i = 0; i < 1000; i++) {
      const next = card(); next.title = pieces[random() % pieces.length]; next.description = `${pieces[random() % pieces.length]}\n${pieces[random() % pieces.length]}`; next.blocks = ['crd_aabbcc']; next.waits_for = ['crd_ccbbaa']
      next.comments = Array.from({ length: random() % 4 }, (_, index) => ({ timestamp, author: `agent:pi:${index}`, text: `${pieces[random() % pieces.length]}\n${pieces[random() % pieces.length]}` }))
      const text = serializeCard(next); const parsed = parseCard(text, next.filename); expect(parsed).toStrictEqual(next); expect(serializeCard(parsed)).toBe(text)
    }
  })
  it('T-U-5.1.13 T-U-5.1.14 restores a literal comment header and keeps kind as ordinary body text', () => {
    const next = card(); next.comments = [{ timestamp, author: 'agent:pi:1', text: '### 2026-01-01T00:00:00Z — x\nkind: status' }]
    const text = serializeCard(next); expect(text).toContain('\\### 2026-01-01T00:00:00Z — x'); expect(parseCard(text).comments).toStrictEqual(next.comments)
    expect(readCardFrontmatter(text)).toMatchObject({ comment_count: 1 }); expect(readCardFrontmatter(text)).not.toHaveProperty('description')
  })
  it('T-U-5.1.15 loads cosmetic filenames, quarantines malformed cards and rejects malformed board.yaml', async () => {
    const { folder } = await fixture(); await fs.writeFile(path.join(folder, 'z-wrong.card.md'), serializeCard(card())); await fs.writeFile(path.join(folder, 'bad.card.md'), 'no yaml')
    const logger = { error: vi.fn(), warn: vi.fn() }; const store = await openBoard(folder, { logger }); stores.push(store)
    expect(store.read().cards[0]).toMatchObject({ id: 'crd_123abc', order: 'U', filename: 'z-wrong.card.md' }); expect(logger.error).toHaveBeenCalled()
    expect((await fs.readdir(folder)).some((file) => file.startsWith('bad.card.md.corrupt-'))).toBe(true)
    await fs.writeFile(path.join(folder, 'board.yaml'), 'invalid: ['); await expect(openBoard(folder)).rejects.toThrow('board.yaml')
  })
  it('T-U-5.1.13 T-U-5.1.18 preserves racing appends, atomically writes only the card and records after file success', async () => {
    const { folder } = await fixture(); const store = await opened(folder); await store.add(card(), { action: 'card-created', actor: 'human:123', card: card().id })
    const write = vi.spyOn(atomic, 'writeTextAtomic'); const id = card().id
    const append = (text: string) => store.write(id, (current) => ({ ...current, comments: [...current.comments, { text, timestamp, author: 'human:123' }] }), (current) => ({ action: 'comment-added', actor: 'human:123', card: id, index: current.comments.length - 1 }))
    await Promise.all([append('one'), append('two')]); expect((await store.readCard(id)).comments.map((comment) => comment.text)).toStrictEqual(['one', 'two'])
    expect(write).toHaveBeenCalledTimes(2); expect((await readHistory(folder)).slice(1).map((event) => event.index)).toStrictEqual([0, 1])
    write.mockRejectedValueOnce(new Error('disk full')); await expect(append('lost')).rejects.toThrow('disk full'); await expect(readHistory(folder)).resolves.toHaveLength(3)
  })
  it('T-U-5.1.15 renames reordered files, suppresses own watch echoes and publishes external edits in one debounce', async () => {
    const { folder } = await fixture(); const store = await opened(folder); await store.add(card(), { action: 'card-created', actor: 'human:123' }); const listener = vi.fn(); store.subscribe(listener)
    await store.write(card().id, (current) => ({ ...current, order: 'k' }), { action: 'card-reordered', actor: 'human:123', order: 'k' })
    await new Promise((resolve) => setTimeout(resolve, 350)); expect(listener).toHaveBeenCalledTimes(1)
    await expect(fs.readdir(folder)).resolves.toContain('k-first.card.md'); await expect(fs.readdir(folder)).resolves.not.toContain('U-first.card.md')
    const current = await store.readCard(card().id); current.title = 'External'; await fs.writeFile(path.join(folder, current.filename), serializeCard(current))
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2), { timeout: 10_000, interval: 10 }); expect(store.read().cards[0].title).toBe('External')
  })
  it('T-U-5.1.20 T-U-5.1.22 rotates append-only history at UTC midnight and derives multi-day cumulative clocks', async () => {
    const { folder } = await fixture(); let now = Date.parse('2026-09-14T23:59:59Z'); const emit = (action: 'card-moved' | 'blocked-set' | 'blocked-cleared', fields = {}) => appendHistory(folder, { action, actor: 'human:123', card: card().id, ...fields }, () => now)
    await emit('card-moved', { from: 'todo', to: 'flight' }); const oldFile = await fs.readFile(path.join(folder, '.history', '2026-09-14.jsonl'), 'utf8'); now += 2000
    await emit('card-moved', { from: 'flight', to: 'blocked' }); await emit('blocked-set', { blocked_on: 'human' }); now += 86400000
    await emit('blocked-cleared'); await emit('card-moved', { from: 'blocked', to: 'flight' }); now += 3000; await emit('card-moved', { from: 'flight', to: 'done' })
    await expect(fs.readFile(path.join(folder, '.history', '2026-09-14.jsonl'), 'utf8')).resolves.toBe(oldFile)
    const events = await readHistory(folder); expect(events).toHaveLength(6); const timing = deriveCardTiming(config(), card(), events, now); expect(timing.columnMs.flight).toBe(5000); expect(timing.blockedMs).toBe(86400000)
  })
  it('registers explicit folders without scanning and resolves ids/names/card index', async () => {
    const { root, folder } = await fixture(); await fs.writeFile(path.join(folder, card().filename), serializeCard(card()))
    const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore() }); stores.push(store); await store.load()
    expect(store.list()).toHaveLength(0); await store.register(folder); expect(store.resolveBoard('RESEARCH')).toBe(store.resolveCard(card().id)); expect(store.snapshot(config().id).columns[0].cards).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(path.join(root, '.cooperate/boards/registry.json'), 'utf8'))[config().id]).toMatchObject({ path: 'research', class: 'project-tree' })
    expect(() => store.resolveCard('crd_unknown')).toThrow('not found'); await expect(store.register('missing')).rejects.toThrow('board.yaml')
  })
})

test('T-U-5.1.15 T-U-5.1.16 loads a Cate Agent blocker without quarantining the card', async () => {
  const { folder } = await fixture(); const next = { ...card(), blocked_on: 'cate-agent:ws:chat' }
  const text = serializeCard(next); await fs.writeFile(path.join(folder, next.filename), text)
  const logger = { error: vi.fn(), warn: vi.fn() }; const store = await openBoard(folder, { logger }); stores.push(store)
  expect(store.read().cards).toStrictEqual([expect.objectContaining({ id: next.id, blocked_on: next.blocked_on })])
  expect((await store.readCard(next.id)).blocked_on).toBe(next.blocked_on)
  await expect(fs.readFile(path.join(folder, next.filename), 'utf8')).resolves.toBe(text)
  expect((await fs.readdir(folder)).filter(name => name.includes('.corrupt-'))).toStrictEqual([])
  expect(logger.error).not.toHaveBeenCalled()
})
