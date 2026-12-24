import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getAppPath: () => process.cwd() } }))
vi.mock('../../main/logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { startPi, getActivePiPids, type PiHarness } from '../../test/piHarness/harness'
import { createWorkspaceMapStore } from '../../main/maps/mapRegistry'
import { mapOps, type MapOperationStore } from '../../main/maps/mapOps'
import { createWorkspaceBoardStore } from '../../main/boards/boardRegistry'
import { boardOps, executeBoardOperation } from '../../main/boards/boardOps'
import { createLockStore } from '../../main/locks/lockStore'
import { createInterruptStore } from '../../main/interrupts/interruptStore'
import { resolveJoinRequest } from '../../main/interrupts/participation'
import type { BoardCaller, BoardOperation, BoardOperationMap } from '../../shared/boards'
import type { MapOperation, MapOperationMap } from '../../shared/maps'
import type { FauxStep } from '../../test/piHarness/fauxExtension'
import { makeTestTemp } from '../../test/testTempFolder'

const human: BoardCaller = { actor: { id: 'human:tester', kind: 'human', displayName: 'Human' }, sessionKey: 'human:window:1' }
const creator: BoardCaller = { actor: { id: 'agent:pi:creator', kind: 'agent', displayName: 'Creator' }, sessionKey: 'creator' }
const requester: BoardCaller = { actor: { id: 'agent:pi:requester', kind: 'agent', displayName: 'Requester' }, sessionKey: 'requester' }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.unstubAllEnvs(); expect(getActivePiPids()).toStrictEqual([]) })

it.each([
  ['map', 'human'], ['map', 'agent'], ['board', 'human'], ['board', 'agent'],
] as const)('fresh Pi discovers and requests a private %s created by %s, then edits after human approval', async (kind, createdBy) => {
  const root = makeTestTemp('participation-e2e-')
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }))
  const authority = createInterruptStore({ userData: root })
  cleanups.push(async () => authority.dispose())
  const maps: MapOperationStore = createWorkspaceMapStore({ workspaceId: 'isolated-ws', workspacePath: root })
  const boards = createWorkspaceBoardStore({ workspaceId: 'isolated-ws', workspacePath: root, locks: createLockStore() })
  await maps.load(); await boards.load()
  cleanups.push(async () => { await maps.close(); await boards.close() })
  const requestJoin = async (caller: BoardCaller, resource: { id: string; name: string }, narrative: string) => {
    const record = authority.create({ actor: { ...caller.actor, color: '#123456' }, workspaceId: 'isolated-ws', source: 'ask_user', reason: 'join-request', narrative,
      payload: kind === 'map' ? { mapId: resource.id, mapName: resource.name } : { boardId: resource.id, boardName: resource.name } })
    return { interruptId: record.id }
  }
  maps.requestJoin = requestJoin; boards.requestJoin = requestJoin
  const calls: Array<{ caller: string; operation: string; result: any }> = []
  const invoke = async (caller: BoardCaller, operation: string, args: any) => {
    let result: any
    try {
      result = kind === 'map'
        ? await (mapOps[operation as MapOperation] as (c: BoardCaller, s: MapOperationStore, a: MapOperationMap[MapOperation]) => Promise<unknown>)(caller, maps, args)
        : await executeBoardOperation(caller, boards, operation as BoardOperation, args as BoardOperationMap[BoardOperation])
    } catch (error) { result = { ok: false, code: (error as { code?: string }).code, message: String(error) } }
    calls.push({ caller: caller.actor.id, operation, result })
    return result
  }
  const server = http.createServer(async (req, res) => {
    const caller = req.headers.authorization === 'Bearer creator' ? creator : req.headers.authorization === 'Bearer requester' ? requester : undefined
    if (!caller) { res.writeHead(401); res.end(); return }
    let body = ''; for await (const chunk of req) body += chunk
    const { method, args } = JSON.parse(body)
    const result = await invoke(caller, method.slice(`cate.${kind}.`.length), args)
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ result }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) })
  vi.stubEnv('COOPERATE_API', `http://127.0.0.1:${(server.address() as { port: number }).port}`)
  const extension = path.resolve(`src/agent/extensions/${kind === 'map' ? 'cooperate-map' : 'cooperate-kanban'}/index.ts`)
  const freshPi = async (token: string, script: FauxStep[]) => {
    vi.stubEnv('COOPERATE_TOKEN', token)
    const pi = await startPi(script, { args: ['-e', extension] })
    cleanups.push(() => pi.stop())
    return pi
  }
  const name = kind === 'map' ? 'Realtime Voice Map' : 'Separately Created Board'
  if (createdBy === 'human') await invoke(human, 'create', { name, visibility: 'private' })
  else {
    const ownerPi = await freshPi('creator', [{ type: 'tool', name: `${kind}_create`, args: { name, visibility: 'private' }, resultIncludes: name, then: 'created' }])
    await ownerPi.client.prompt('Create the resource')
    await ownerPi.waitFor('agent_end')
    expect(calls.at(-1)?.result).toMatchObject({ ok: true })
  }
  const resource = kind === 'map' ? maps.list()[0].read().map : boards.list()[0].read().board
  expect(resource.owner).toBe(createdBy === 'human' ? human.actor.id : creator.actor.id)
  const target = { [kind]: resource.id }
  const editArgs = kind === 'map' ? { ...target, ops: [{ op: 'add', parent: null, title: 'Approved contribution' }] } : { ...target, title: 'Approved contribution' }
  const writeTool = kind === 'map' ? 'map_apply' : 'board_add'
  const pi = await freshPi('requester', [
    { type: 'tool', name: `${kind}_list`, args: {}, resultIncludes: name, then: 'discovered' },
    { type: 'tool', name: `${kind}_join`, args: { [kind]: name, narrative: 'Add evidence for the human assignment' }, resultIncludes: 'interruptId', then: 'requested' },
    { type: 'tool', name: writeTool, args: editArgs, resultIncludes: 'false', then: 'access-denied' },
    { type: 'tool', name: writeTool, args: editArgs, resultIncludes: kind === 'map' ? 'applied' : 'Approved contribution', then: 'edited' },
  ])
  const turn = async (client: PiHarness, message: string, count: number) => {
    await client.client.prompt(message)
    await vi.waitFor(() => expect(client.events.filter(event => event.type === 'agent_end')).toHaveLength(count), { timeout: 15000 })
  }
  await turn(pi, 'Discover resources', 1)
  const discovery = calls.at(-1)!.result[kind === 'map' ? 'maps' : 'boards'][0]
  expect(discovery).toStrictEqual({ id: resource.id, name, visibility: 'private', archived_at: null, access: 'request-required' })
  await turn(pi, 'Request participation', 2)
  const record = authority.listAllPending()[0]
  expect(record).toMatchObject({ reason: 'join-request', actor: { id: requester.actor.id }, narrative: 'Add evidence for the human assignment' })
  await turn(pi, 'Try before approval', 3)
  expect(calls.at(-1)!.result.ok).toBe(false)
  expect(resource.participants).not.toContain(requester.actor.id)
  await resolveJoinRequest(authority, record.id, 'accept', human.sessionKey, async current => {
    if (kind === 'map') await mapOps.invite(human, maps, { map: resource.id, actor: current.actor.id })
    else await boardOps.invite(human, boards, { board: resource.id, actor: current.actor.id })
  })
  expect(authority.get(record.id)?.state).toBe('answered')
  await turn(pi, 'The human approved your participation; continue', 4)
  expect(calls.at(-1)!.result).toMatchObject({ ok: true })
  const updated = kind === 'map' ? maps.list()[0].read().map : boards.list()[0].read().board
  expect(updated).toMatchObject({ owner: resource.owner, visibility: 'private' })
  expect(updated.participants.filter(actor => actor === requester.actor.id)).toHaveLength(1)
  const yaml = await fs.readFile(path.join(kind === 'map' ? maps.list()[0].folder : boards.list()[0].folder, `${kind}.yaml`), 'utf8')
  expect(yaml).toContain(requester.actor.id)
}, 60000)
