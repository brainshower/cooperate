// Phase 23 Remote Connection, REQ-020 AC5 / INV-12 (Test Plan T-U-23.1.46).
// A board's files as written by a newer release in the contract range (board.yaml,
// its columns, and card frontmatter, with fields this release has no name for)
// keep those fields through every kind of board write this release makes.
// Temp directories only.
import fs from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse, stringify } from 'yaml'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { boardOps } from './boardOps'
import { createWorkspaceBoardStore, type WorkspaceBoardStore } from './boardRegistry'
import { createLockStore } from '../locks/lockStore'
import type { BoardCaller } from '../../shared/boards'
import { makeTestTemp } from '../../test/testTempFolder'

type Json = Record<string, any>  

const owner: BoardCaller = { actor: { id: 'agent:pi:owner', kind: 'agent', displayName: 'Owner' }, sessionKey: 'owner' }
const human: BoardCaller = { actor: { id: 'human:one', kind: 'human', displayName: 'Human' }, sessionKey: 'human' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())) })

async function setup() {
  const root = makeTestTemp('board-fields-')
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore() })
  cleanups.push(async () => { await store.close(); await fs.rm(root, { recursive: true, force: true }) })
  await store.load()
  const board = (await boardOps.create(owner, store, { name: 'Research', at: 'research', visibility: 'workspace' })).board!.id
  const folder = path.join(root, 'research')
  return { store, board, folder }
}

const boardFile = (folder: string) => path.join(folder, 'board.yaml')
const readBoard = async (folder: string): Promise<Json> => parse(await fs.readFile(boardFile(folder), 'utf8'))

/** Write board.yaml as a newer release would: a top-level field, and a field on each column naming that column. */
async function writeNewerBoard(store: WorkspaceBoardStore, board: string, folder: string): Promise<void> {
  const value = await readBoard(folder)
  value.future_board = { mode: 'kept', list: [{ a: 1 }] }
  for (const column of value.columns) column.future_column = `of-${column.id}`
  await fs.writeFile(boardFile(folder), stringify(value, { lineWidth: 0 }))
  await store.resolveBoard(board).reload()
}

const cardPath = async (store: WorkspaceBoardStore, folder: string, id: string) =>
  path.join(folder, store.resolveCardRecord(id, () => true).filename)
const frontmatter = async (file: string): Promise<Json> => parse(/^---\n([\s\S]*?)\n---/.exec(await fs.readFile(file, 'utf8'))![1])

/** Write a card's frontmatter as a newer release would, and let the store see it. */
async function writeNewerCard(store: WorkspaceBoardStore, board: string, folder: string, id: string, extra: Json): Promise<void> {
  const file = await cardPath(store, folder, id)
  const text = await fs.readFile(file, 'utf8')
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text)!
  const value = { ...parse(match[1]), ...extra }
  await fs.writeFile(file, `---\n${stringify(value, { lineWidth: 0 })}---\n${text.slice(match[0].length)}`)
  await store.resolveBoard(board).reload()
}

const NEWER_CARD = { future_card: 'kept', future_card_object: { level: 2, items: [{ id: 'x', note: 'kept' }] } }

describe('T-U-23.1.46 board files from a newer release (INV-12)', () => {
  it('T-U-23.1.46 board.yaml keeps its unknown top-level and per-column fields through rename, column rename, reorder and add', async () => {
    const { store, board, folder } = await setup()
    await writeNewerBoard(store, board, folder)
    const before = await readBoard(folder)
    const ids: string[] = before.columns.map((column: Json) => column.id)

    await boardOps.rename(owner, store, { board, name: 'Research 2' })
    await boardOps.columnRename(owner, store, { board, column: ids[0], name: 'Backlog' })
    await boardOps.columnReorder(owner, store, { board, columns: [...ids].reverse() })
    await boardOps.columnAdd(owner, store, { board, name: 'Review' })

    const after = await readBoard(folder)
    expect(after.name).toBe('Research 2')
    expect(after.future_board).toStrictEqual({ mode: 'kept', list: [{ a: 1 }] })
    for (const id of ids) expect(after.columns.find((column: Json) => column.id === id).future_column).toBe(`of-${id}`)
    expect(after.columns.find((column: Json) => column.id === ids[0]).name).toBe('Backlog')
    // The new column is this release's: nothing is invented for it.
    expect(after.columns.find((column: Json) => column.id === 'review')).not.toHaveProperty('future_column')
  })

  it('T-U-23.1.46 a removed column is not brought back, and its fields go with it', async () => {
    const { store, board, folder } = await setup()
    await writeNewerBoard(store, board, folder)
    const ids: string[] = (await readBoard(folder)).columns.map((column: Json) => column.id)
    const removed = ids[1]
    await boardOps.columnRemove(owner, store, { board, column: removed })
    const after = await readBoard(folder)
    expect(after.columns.map((column: Json) => column.id)).toStrictEqual(ids.filter(id => id !== removed))
    expect(JSON.stringify(after)).not.toContain(`of-${removed}`)
    expect(after.future_board).toStrictEqual({ mode: 'kept', list: [{ a: 1 }] })
  })

  it('T-U-23.1.46 card frontmatter keeps its unknown fields, nested ones included, through edit, move, assign, comment, link and archive', async () => {
    const { store, board, folder } = await setup()
    const first = (await boardOps.add(owner, store, { board, title: 'First' })).card!
    const second = (await boardOps.add(owner, store, { board, title: 'Second' })).card!
    await writeNewerCard(store, board, folder, first.id, NEWER_CARD)
    const columns: string[] = (await readBoard(folder)).columns.map((column: Json) => column.id)
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['edit', () => boardOps.edit(owner, store, { card: first.id, title: 'First, edited' })],
      ['move', () => boardOps.move(owner, store, { card: first.id, column: columns[1] })],
      ['assign', () => boardOps.assign(owner, store, { card: first.id, actor: null })],
      ['comment', () => boardOps.comment(owner, store, { card: first.id, text: 'A note' })],
      ['link', () => boardOps.link(owner, store, { card: first.id, blocks: second.id })],
      ['archive', () => boardOps.archive(owner, store, { card: first.id })],
      ['restore', () => boardOps.restore(owner, store, { card: first.id })],
    ]
    for (const [step, run] of steps) {
      await run()
      const saved = await frontmatter(await cardPath(store, folder, first.id))
      expect({ step, future: saved.future_card, nested: saved.future_card_object })
        .toStrictEqual({ step, future: 'kept', nested: NEWER_CARD.future_card_object })
    }
    const saved = await frontmatter(await cardPath(store, folder, first.id))
    expect(saved.title).toBe('First, edited')
    expect(saved.blocks).toStrictEqual([second.id])
    // The other card was written by the link too and gained nothing.
    const other = await frontmatter(await cardPath(store, folder, second.id))
    expect(other).not.toHaveProperty('future_card')
    expect(other.waits_for).toStrictEqual([first.id])
  })

  it('T-U-23.1.46 a deleted card stays deleted; retired card fields are dropped, not carried', async () => {
    const { store, board, folder } = await setup()
    const kept = (await boardOps.add(owner, store, { board, title: 'Kept' })).card!
    const gone = (await boardOps.add(owner, store, { board, title: 'Gone' })).card!
    await writeNewerCard(store, board, folder, kept.id, { ...NEWER_CARD, priority: 'high', tags: ['old'] })
    await boardOps.archive(owner, store, { card: gone.id })
    const goneFile = await cardPath(store, folder, gone.id)
    await boardOps.delete(human, store, { card: gone.id })
    await boardOps.edit(owner, store, { card: kept.id, title: 'Kept, edited' })
    await expect(fs.stat(goneFile)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await fs.readdir(folder)).filter(name => name.endsWith('.card.md'))).toHaveLength(1)
    await expect(fs.readdir(path.join(folder, 'archived')).catch(() => [])).resolves.toStrictEqual([])
    const saved = await frontmatter(await cardPath(store, folder, kept.id))
    expect(saved.future_card).toBe('kept')
    expect(saved).not.toHaveProperty('priority')
    expect(saved).not.toHaveProperty('tags')
  })
})
