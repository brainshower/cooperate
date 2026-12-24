// Phase 12.2 R5: boards and maps carry an optional description, set on create,
// edited later, and returned by list, read and show.
import fs from 'fs/promises'
import path from 'path'
import { afterEach, expect, it, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
import { boardOps, executeBoardOperation } from '../boards/boardOps'
import { createWorkspaceBoardStore } from '../boards/boardRegistry'
import { parseBoard } from '../boards/boardStore'
import { createLockStore } from '../locks/lockStore'
import { createWorkspaceMapStore } from '../maps/mapRegistry'
import { executeMapOperation, mapOps } from '../maps/mapOps'
import { parseMap } from '../maps/mapStore'
import { buildRequest, formatHuman, parseCli } from '../../cli/workspaceCli'
import type { BoardCaller } from '../../shared/boards'
import { makeTestTemp } from '../../test/testTempFolder'

const human: BoardCaller = { actor: { id: 'human:one', kind: 'human', displayName: 'Human' }, sessionKey: 'human' }
const writer: BoardCaller = { actor: { id: 'cate-agent:ws:writer', kind: 'agent', displayName: 'Writer' }, sessionKey: 'writer' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })
async function setup() {
  const root = makeTestTemp('descriptions-')
  const boards = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore() })
  const maps = createWorkspaceMapStore({ workspaceId: 'ws', workspacePath: root, logger: { warn() {}, error() {} } })
  await boards.load(); await maps.load()
  cleanups.push(async () => { await boards.close(); await maps.close(); await fs.rm(root, { recursive: true, force: true }) })
  return { boards, maps }
}

test('T-U-12.2.R5.01 a board description is set on create, returned by list and show, edited and cleared through settings', async () => {
  const { boards } = await setup()
  const created = await boardOps.create(writer, boards, { name: 'Sources', description: '  Sources to\nverify  ' })
  expect(created.board).toMatchObject({ description: 'Sources to verify' })
  await expect(fs.readFile(path.join(boards.resolveBoard(created.board!.id).folder, 'board.yaml'), 'utf8')).resolves.toContain('description: Sources to verify')
  expect((await boardOps.list(writer, boards, {})).boards[0]).toMatchObject({ description: 'Sources to verify' })
  expect((await boardOps.show(writer, boards, { board: created.board!.id })).board).toMatchObject({ description: 'Sources to verify' })
  await boardOps.settings(human, boards, { board: created.board!.id, description: 'Checked sources' })
  expect(boards.resolveBoard(created.board!.id).read().board.description).toBe('Checked sources')
  await boardOps.settings(writer, boards, { board: created.board!.id, description: '' })
  expect(boards.resolveBoard(created.board!.id).read().board).not.toHaveProperty('description')
  // Older boards without one still parse, and show nothing.
  const plain = await boardOps.create(writer, boards, { name: 'Plain' })
  expect(plain.board).not.toHaveProperty('description')
  expect(() => parseBoard('id: brd_aaaaaa\nname: X\nslug: x\nowner: human:one\ncreated_by: human:one\ncreated_at: a\nupdated_at: a\nvisibility: private\nparticipants: []\nstalled_after_minutes: 5\nlong_running_after_minutes: 60\ncolumns: [{ id: a, name: A, order: 0 }]\ndescription: 3\n')).toThrow('Invalid board description')
  // Too long is refused; only the owner or the human may edit it.
  await expect(executeBoardOperation(writer, boards, 'create', { name: 'Long', description: 'x'.repeat(501) })).resolves.toMatchObject({ ok: false, message: 'description must be at most 500 characters' })
  const other: BoardCaller = { actor: { id: 'cate-agent:ws:other', kind: 'agent', displayName: 'Other' }, sessionKey: 'other' }
  await boardOps.invite(writer, boards, { board: plain.board!.id, actor: other.actor.id })
  await expect(executeBoardOperation(other, boards, 'settings', { board: plain.board!.id, description: 'Mine now' })).resolves.toMatchObject({ ok: false, code: 'owner-only' })
})

test('T-U-12.2.R5.02 a map description is set on create, returned by list, read and show, edited and cleared through settings', async () => {
  const { maps } = await setup()
  const created = await mapOps.create(writer, maps, { name: 'Outline', description: 'Report outline' })
  expect(created.map).toMatchObject({ description: 'Report outline' })
  expect((await mapOps.list(writer, maps, {})).maps[0]).toMatchObject({ description: 'Report outline' })
  expect((await mapOps.read(writer, maps, { map: created.map.id })).map).toMatchObject({ description: 'Report outline' })
  expect((await mapOps.show(writer, maps, { map: created.map.id })).map).toMatchObject({ description: 'Report outline' })
  await mapOps.settings(human, maps, { map: created.map.id, description: 'Final outline' })
  expect(maps.resolveMap(created.map.id).read().map.description).toBe('Final outline')
  await mapOps.settings(writer, maps, { map: created.map.id, description: ' ' })
  expect(maps.resolveMap(created.map.id).read().map).not.toHaveProperty('description')
  expect(() => parseMap('id: map_aaaaaa\nname: X\nslug: x\nowner: human:one\ncreated_by: human:one\ncreated_at: a\nupdated_at: a\nvisibility: private\nparticipants: []\ndescription: [1]\n')).toThrow('Invalid map description')
  expect(parseMap('id: map_aaaaaa\nname: X\nslug: x\nowner: human:one\ncreated_by: human:one\ncreated_at: a\nupdated_at: a\nvisibility: private\nparticipants: []\ndescription: Purpose\n').description).toBe('Purpose')
  await expect(executeMapOperation(writer, maps, 'create', { name: 'Long', description: 'x'.repeat(501) })).resolves.toMatchObject({ ok: false, message: 'description must be at most 500 characters' })
})

test('T-U-12.2.R5.04 the CLI sets and edits descriptions and prints them in lists', () => {
  const request = (args: string[]) => { const parsed = parseCli(args); return buildRequest(parsed.positionals, parsed.flags) }
  expect(request(['board', 'create', 'Plan', '--description', 'What it is for'])).toStrictEqual({ method: 'cate.board.create', args: { name: 'Plan', description: 'What it is for' } })
  expect(request(['board', 'settings', 'Plan', '--description', 'New purpose'])).toStrictEqual({ method: 'cate.board.settings', args: { board: 'Plan', description: 'New purpose' } })
  expect(request(['map', 'create', 'Outline', '--description', 'Report outline'])).toStrictEqual({ method: 'cate.map.create', args: { name: 'Outline', description: 'Report outline' } })
  expect(request(['map', 'settings', 'Outline', '--description', 'Final'])).toStrictEqual({ method: 'cate.map.settings', args: { map: 'Outline', description: 'Final' } })
  expect(formatHuman('cate.board.list', { boards: [{ id: 'brd_1', name: 'Plan', visibility: 'private', access: 'participant', archived_at: null, description: 'What it is for' }, { id: 'brd_2', name: 'Bare', visibility: 'private', access: 'participant', archived_at: null }] }))
    .toBe('Plan (brd_1) · private · participant — What it is for\nBare (brd_2) · private · participant')
})
