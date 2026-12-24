import fs from 'fs/promises'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
import { boardOps } from '../boards/boardOps'
import { createWorkspaceBoardStore } from '../boards/boardRegistry'
import { readHistory } from '../boards/history'
import { createLockStore } from '../locks/lockStore'
import { createWorkspaceMapStore } from '../maps/mapRegistry'
import { mapOps } from '../maps/mapOps'
import type { MapHistoryEvent } from '../../shared/maps'
import type { Actor } from '../../shared/types'
import type { BoardCaller } from '../../shared/boards'
import { grantSpawnerOnCreate, listAgentResources, transferTarget, transferWorkerResources, type WorkerResourceDeps } from './workerResources'
import { makeTestTemp } from '../../test/testTempFolder'

const human: BoardCaller = { actor: { id: 'human:one', kind: 'human', displayName: 'Human' }, sessionKey: 'human' }
const LEAD = 'cate-agent:ws:cate-direct:lead'
const WORKER = 'cate-agent:ws:worker-1'
const NESTED = 'cate-agent:ws:worker-2'
const OTHER = 'cate-agent:ws:cate-direct:other'
const VOICE = 'cate-agent:ws:voice-1'
const HUMAN_WORKER = 'cate-agent:ws:worker-h'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

function agent(id: string, displayName: string, extra: Partial<Actor> = {}): Actor {
  return { id, displayName, kind: 'agent', color: '#d05c5c', createdAt: '2026-10-01T00:00:00.000Z', ...extra }
}
async function setup() {
  const root = makeTestTemp('worker-resources-')
  let tick = Date.parse('2026-10-01T10:00:00.000Z')
  const clock = () => (tick += 1000)
  const boards = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore(), clock })
  const maps = createWorkspaceMapStore({ workspaceId: 'ws', workspacePath: root, clock, logger: { warn() {}, error() {} } })
  await boards.load(); await maps.load()
  cleanups.push(async () => { await boards.close(); await maps.close(); await fs.rm(root, { recursive: true, force: true }) })
  const actors = new Map<string, Actor>([
    [human.actor.id, { ...human.actor, color: '#fff', createdAt: '2026-10-01T00:00:00.000Z' } as Actor],
    [LEAD, agent(LEAD, 'Lead')], [OTHER, agent(OTHER, 'Other')], [VOICE, agent(VOICE, 'Voice')],
    [WORKER, agent(WORKER, 'Writer', { parentActorId: LEAD })], [NESTED, agent(NESTED, 'Nested', { parentActorId: WORKER })],
    [HUMAN_WORKER, agent(HUMAN_WORKER, 'Human worker', { parentActorId: human.actor.id })],
  ])
  const deps: WorkerResourceDeps = { boards, maps, getActor: id => actors.get(id), isVoice: id => id === VOICE, human: () => human }
  const caller = (id: string): BoardCaller => ({ actor: actors.get(id)!, sessionKey: id })
  const end = (id: string) => actors.set(id, { ...actors.get(id)!, endedAt: '2026-10-01T11:00:00.000Z' })
  return { boards, maps, deps, actors, caller, end }
}

test('T-U-12.2.R2.01 a worker\'s new board and map get its spawner as participant at once, recorded as worker-created', async () => {
  const { boards, maps, deps, caller } = await setup()
  const board = (await boardOps.create(caller(WORKER), boards, { name: 'Sources', description: 'Sources to check' })).board!
  const map = (await mapOps.create(caller(WORKER), maps, { name: 'Outline', description: 'Report outline' })).map
  // Before the grant the spawner cannot write.
  await expect(boardOps.add(caller(LEAD), boards, { board: board.id, title: 'Early' })).rejects.toMatchObject({ code: 'not-participant' })
  await expect(grantSpawnerOnCreate(deps, 'board', board.id, WORKER)).resolves.toBe(LEAD)
  await expect(grantSpawnerOnCreate(deps, 'map', map.id, WORKER)).resolves.toBe(LEAD)
  expect(boards.resolveBoard(board.id).read().board).toMatchObject({ owner: WORKER, participants: [LEAD] })
  expect(maps.resolveMap(map.id).read().map).toMatchObject({ owner: WORKER, participants: [WORKER, LEAD] })
  // No join request: the parent writes straight away.
  await expect(boardOps.add(caller(LEAD), boards, { board: board.id, title: 'Now allowed' })).resolves.toMatchObject({ ok: true })
  await expect(mapOps.apply(caller(LEAD), maps, { map: map.id, ops: [{ op: 'add', parent: null, title: 'Parent node' }] })).resolves.toMatchObject({ ok: true, applied: 1 })
  expect((await readHistory(boards.resolveBoard(board.id))).find(row => row.action === 'participant-added'))
    .toMatchObject({ actor: LEAD, via: 'worker-created' })
  expect((await readHistory<MapHistoryEvent>(maps.resolveMap(map.id))).find(row => row.action === 'participant-added'))
    .toMatchObject({ actor: human.actor.id, participant: LEAD, via: 'worker-created' })
  // Nested: a worker's worker shares with its own spawner, not the grandparent.
  const nested = (await boardOps.create(caller(NESTED), boards, { name: 'Nested board' })).board!
  await expect(grantSpawnerOnCreate(deps, 'board', nested.id, NESTED)).resolves.toBe(WORKER)
  expect(boards.resolveBoard(nested.id).read().board.participants).toStrictEqual([WORKER])
})

test('T-U-12.2.R2.02 chats, voice and human-spawned workers grant nothing', async () => {
  const { boards, deps, caller } = await setup()
  const chat = (await boardOps.create(caller(LEAD), boards, { name: 'Chat board' })).board!
  const voice = (await boardOps.create(caller(VOICE), boards, { name: 'Voice board' })).board!
  const byHumanWorker = (await boardOps.create(caller(HUMAN_WORKER), boards, { name: 'Human worker board' })).board!
  await expect(grantSpawnerOnCreate(deps, 'board', chat.id, LEAD)).resolves.toBeUndefined()
  await expect(grantSpawnerOnCreate(deps, 'board', voice.id, VOICE)).resolves.toBeUndefined()
  await expect(grantSpawnerOnCreate(deps, 'board', byHumanWorker.id, HUMAN_WORKER)).resolves.toBeUndefined()
  for (const id of [chat.id, voice.id, byHumanWorker.id]) expect(boards.resolveBoard(id).read().board.participants).toStrictEqual([])
})

test('T-U-12.2.R3.01 on completion ownership of the worker\'s boards and maps passes to its spawner, which stays a participant', async () => {
  const { boards, maps, deps, caller } = await setup()
  const board = (await boardOps.create(caller(WORKER), boards, { name: 'Sources' })).board!
  const map = (await mapOps.create(caller(WORKER), maps, { name: 'Outline' })).map
  const unrelated = (await boardOps.create(caller(OTHER), boards, { name: 'Unrelated' })).board!
  await grantSpawnerOnCreate(deps, 'board', board.id, WORKER)
  const moved = await transferWorkerResources(deps, WORKER)
  expect(moved).toStrictEqual({ to: LEAD, boards: [board.id], maps: [map.id] })
  expect(boards.resolveBoard(board.id).read().board).toMatchObject({ owner: LEAD, created_by: WORKER, participants: [LEAD] })
  expect(maps.resolveMap(map.id).read().map).toMatchObject({ owner: LEAD, created_by: WORKER, participants: [WORKER, LEAD] })
  expect(boards.resolveBoard(unrelated.id).read().board.owner).toBe(OTHER)
  expect((await readHistory(boards.resolveBoard(board.id))).at(-1)).toMatchObject({ actor: 'system:cate', action: 'board-settings-changed', fields: ['owner'], from: WORKER, to: LEAD, via: 'worker-finished' })
  expect((await readHistory<MapHistoryEvent>(maps.resolveMap(map.id))).at(-1)).toMatchObject({ actor: 'system:cate', action: 'map-settings-changed', fields: ['owner'], from: WORKER, to: LEAD, via: 'worker-finished' })
  // The new owner can do owner-only work.
  await expect(boardOps.rename(caller(LEAD), boards, { board: board.id, name: 'Renamed by lead' })).resolves.toMatchObject({ ok: true })
  await expect(mapOps.rename(caller(LEAD), maps, { map: map.id, name: 'Renamed by lead' })).resolves.toMatchObject({ ok: true })
  // A second call has nothing left to move.
  await expect(transferWorkerResources(deps, WORKER)).resolves.toStrictEqual({ to: LEAD, boards: [], maps: [] })
  // A chat is not a worker: it keeps what it owns.
  await expect(transferWorkerResources(deps, OTHER)).resolves.toStrictEqual({ boards: [], maps: [] })
})

test('T-U-12.2.R3.02 nested workers: ownership moves up one level per finish, skipping a spawner that already finished', async () => {
  const { boards, maps, deps, caller, end } = await setup()
  const map = (await mapOps.create(caller(NESTED), maps, { name: 'Nested map' })).map
  const board = (await boardOps.create(caller(NESTED), boards, { name: 'Nested board' })).board!
  await expect(transferWorkerResources(deps, NESTED)).resolves.toStrictEqual({ to: WORKER, boards: [board.id], maps: [map.id] })
  end(NESTED)
  expect(maps.resolveMap(map.id).read().map.owner).toBe(WORKER)
  await expect(transferWorkerResources(deps, WORKER)).resolves.toStrictEqual({ to: LEAD, boards: [board.id], maps: [map.id] })
  end(WORKER)
  expect(maps.resolveMap(map.id).read().map).toMatchObject({ owner: LEAD, participants: expect.arrayContaining([NESTED, WORKER, LEAD]) })
  expect(boards.resolveBoard(board.id).read().board.owner).toBe(LEAD)
  // A worker whose spawner finished first hands straight to the next live ancestor.
  const { deps: second, actors, end: endSecond, caller: callerSecond, maps: maps2 } = await setup()
  endSecond(WORKER)
  expect(transferTarget(actors.get(NESTED)!, second)?.id).toBe(LEAD)
  const late = (await mapOps.create(callerSecond(NESTED), maps2, { name: 'Late map' })).map
  await expect(transferWorkerResources(second, NESTED)).resolves.toStrictEqual({ to: LEAD, boards: [], maps: [late.id] })
  // A human-spawned worker hands to the human.
  expect(transferTarget(actors.get(HUMAN_WORKER)!, second)?.id).toBe(human.actor.id)
})

test('T-U-12.2.R4.01 a worker becomes a participant on every board and map in its parent\'s list, and can write there', async () => {
  const { boards, maps, deps, caller } = await setup()
  const parentBoard = (await boardOps.create(caller(LEAD), boards, { name: 'Lead plan' })).board!
  const parentMap = (await mapOps.create(caller(LEAD), maps, { name: 'Lead map' })).map
  const joined = (await boardOps.create(caller(OTHER), boards, { name: 'Shared with lead' })).board!
  await boardOps.invite(caller(OTHER), boards, { board: joined.id, actor: LEAD })
  const notLeads = (await mapOps.create(caller(OTHER), maps, { name: 'Not the lead\'s', visibility: 'workspace' })).map
  await expect(boardOps.add(caller(WORKER), boards, { board: parentBoard.id, title: 'Before' })).rejects.toMatchObject({ code: 'not-participant' })
  await listAgentResources(deps, WORKER)
  expect(boards.resolveBoard(parentBoard.id).read().board.participants).toContain(WORKER)
  expect(boards.resolveBoard(joined.id).read().board.participants).toContain(WORKER)
  expect(maps.resolveMap(parentMap.id).read().map.participants).toContain(WORKER)
  expect(maps.resolveMap(notLeads.id).read().map.participants).not.toContain(WORKER)
  await expect(boardOps.add(caller(WORKER), boards, { board: parentBoard.id, title: 'After' })).resolves.toMatchObject({ ok: true })
  await expect(mapOps.apply(caller(WORKER), maps, { map: parentMap.id, ops: [{ op: 'add', parent: null, title: 'Worker node' }] })).resolves.toMatchObject({ ok: true })
  await expect(mapOps.apply(caller(WORKER), maps, { map: notLeads.id, ops: [{ op: 'add', parent: null, title: 'Refused' }] })).rejects.toMatchObject({ code: 'not-participant' })
  expect((await readHistory(boards.resolveBoard(parentBoard.id))).find(row => row.action === 'participant-added' && row.via === 'parent-list')).toMatchObject({ actor: WORKER })
  // Nested: the grandchild inherits its parent worker's list, which now includes the lead's items.
  await listAgentResources(deps, NESTED)
  expect(maps.resolveMap(parentMap.id).read().map.participants).toContain(NESTED)
})

test('T-U-12.2.R6.01 the list caps at 10, most recently updated first; a chat sees what it owns or joined', async () => {
  const { boards, maps, deps, caller } = await setup()
  const ids: string[] = []
  for (let index = 0; index < 7; index++) ids.push((await boardOps.create(caller(LEAD), boards, { name: `Board ${index}`, ...(index === 0 ? { description: 'First board' } : {}) })).board!.id)
  for (let index = 0; index < 5; index++) ids.push((await mapOps.create(caller(LEAD), maps, { name: `Map ${index}` })).map.id)
  const archived = (await boardOps.create(caller(LEAD), boards, { name: 'Archived' })).board!
  await boardOps.archiveBoard(caller(LEAD), boards, { board: archived.id })
  const foreign = (await boardOps.create(caller(OTHER), boards, { name: 'Foreign', visibility: 'workspace' })).board!
  // A card change makes the oldest board the most recent.
  await boardOps.add(caller(LEAD), boards, { board: ids[0], title: 'Fresh card' })
  const list = await listAgentResources(deps, LEAD)
  expect(list.total).toBe(12)
  expect(list.items).toHaveLength(10)
  expect(list.items[0]).toMatchObject({ kind: 'board', id: ids[0], name: 'Board 0', description: 'First board' })
  expect(list.items.slice(1, 6).map(item => item.name)).toStrictEqual(['Map 4', 'Map 3', 'Map 2', 'Map 1', 'Map 0'])
  expect(list.items.map(item => item.id)).not.toContain(archived.id)
  expect(list.items.map(item => item.id)).not.toContain(foreign.id)
  expect(list.items[1]).not.toHaveProperty('description')
  // Joining makes it listed.
  await boardOps.invite(caller(OTHER), boards, { board: foreign.id, actor: LEAD })
  expect((await listAgentResources(deps, LEAD)).items[0].id).toBe(foreign.id)
})

test('T-U-12.2.R6.02 a worker sees its own creations first, then its parent\'s list', async () => {
  const { boards, maps, deps, caller } = await setup()
  const parentBoard = (await boardOps.create(caller(LEAD), boards, { name: 'Lead plan', description: 'The lead\'s plan' })).board!
  const own = (await mapOps.create(caller(WORKER), maps, { name: 'Worker outline', description: 'Worker\'s outline' })).map
  // The parent's board is more recent than the worker's map, yet the worker's map comes first.
  await boardOps.add(caller(LEAD), boards, { board: parentBoard.id, title: 'Recent' })
  await grantSpawnerOnCreate(deps, 'map', own.id, WORKER)
  const list = await listAgentResources(deps, WORKER)
  expect(list.items).toStrictEqual([
    { kind: 'map', id: own.id, name: 'Worker outline', description: 'Worker\'s outline', updatedAt: expect.any(String), own: true },
    { kind: 'board', id: parentBoard.id, name: 'Lead plan', description: 'The lead\'s plan', updatedAt: expect.any(String) },
  ])
  // The parent now lists the worker's map among its own.
  expect((await listAgentResources(deps, LEAD)).items.map(item => item.id)).toStrictEqual(expect.arrayContaining([own.id, parentBoard.id]))
})
