// Test Plan: remote-works-like-local §4.1.4
import { expect, vi, test } from 'vitest'

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: vi.fn() }))
vi.mock('../actorStore', () => ({ actorStore: { getActor: vi.fn() } }))
vi.mock('../boards/boardService', () => ({ getWorkspaceBoards: vi.fn() }))
vi.mock('../maps/mapService', () => ({ getWorkspaceMaps: vi.fn() }))
// A joined workspace's search scopes are its server's (Remote Works Like Local REQ-004): the
// route and the join channel are stand-ins, set per test.
const joined = vi.hoisted(() => ({ route: { kind: 'local' } as { kind: string; joined?: unknown }, call: vi.fn() }))
vi.mock('../serve/workspaceDataRoute', () => ({ workspaceDataRoute: () => joined.route }))
vi.mock('../serve/joinedServer', () => ({ callServer: (_joined: unknown, service: string, method: string, args: unknown[]) => joined.call(service, method, args) }))
vi.mock('../serve/joinedSettings', () => ({ withinTime: <T>(work: Promise<T>) => work }))

import { boardMapSearchScope, enrichBoardMapHits, type BoardMapSources } from './boardMapSearchScope'
import { boardMapItem, type WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { joinedSearchScope } from '../serve/joinedSearch'

const ROOT = '/ws'
const owner = { id: 'cate-agent:owner', kind: 'agent' as const, displayName: 'Owner' }
const other = { id: 'cate-agent:other', kind: 'agent' as const, displayName: 'Other' }
function config(id: string, visibility: 'private' | 'workspace', participants: string[] = []) {
  return { id, name: id, slug: id, owner: owner.id, created_by: owner.id, participants, visibility, created_at: '', updated_at: '', archived_at: null } as never
}
function sources(overrides: Partial<BoardMapSources> = {}): BoardMapSources {
  return {
    workspaceRoot: () => ROOT,
    boards: async () => ({ list: () => [
      { folder: `${ROOT}/.cooperate/boards/todo`, read: () => ({ board: config('brd_aaaaaa', 'private') }) },
      { folder: `${ROOT}/plans`, read: () => ({ board: config('brd_bbbbbb', 'workspace') }) },
      { folder: `${ROOT}/scratch/b`, read: () => ({ board: config('brd_cccccc', 'private', [other.id]) }) },
    ] }),
    maps: async () => ({ list: () => [{ folder: `${ROOT}/.cooperate/maps/m`, read: () => ({ map: config('map_dddddd', 'private') }) }] }),
    warn: vi.fn(),
    ...overrides,
  }
}

test('T-U-001 collects every board and map folder, relative to the workspace, with its kind', async () => {
  await expect(boardMapSearchScope('w', { kind: 'human' }, sources())).resolves.toStrictEqual([
    { path: '.cooperate/boards/todo', kind: 'board' },
    { path: 'plans', kind: 'board' },
    { path: 'scratch/b', kind: 'board' },
    { path: '.cooperate/maps/m', kind: 'map' },
  ])
})

test('T-U-002 a remote workspace has no board or map folders and loads neither service', async () => {
  const boards = vi.fn(), maps = vi.fn()
  await expect(boardMapSearchScope('w', { kind: 'human' }, sources({ workspaceRoot: () => undefined, boards, maps }))).resolves.toStrictEqual([])
  expect(boards).not.toHaveBeenCalled()
  expect(maps).not.toHaveBeenCalled()
})

test('T-U-003 a service that fails to load is logged and skipped', async () => {
  const warn = vi.fn()
  const folders = await boardMapSearchScope('w', { kind: 'human' }, sources({ boards: async () => { throw new Error('boom') }, warn }))
  expect(folders).toStrictEqual([{ path: '.cooperate/maps/m', kind: 'map' }])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('boards'), expect.any(Error))
})

test('T-U-012 private boards and maps are hidden from agents that cannot read them, never from the human', async () => {
  const hidden = async (caller: Parameters<typeof boardMapSearchScope>[1]) => (await boardMapSearchScope('w', caller, sources())).filter(folder => folder.hidden).map(folder => folder.path)
  await expect(hidden({ kind: 'human' })).resolves.toStrictEqual([])
  await expect(hidden({ kind: 'api', actor: owner })).resolves.toStrictEqual([])
  await expect(hidden({ kind: 'api', actor: other })).resolves.toStrictEqual(['.cooperate/boards/todo', '.cooperate/maps/m'])
  await expect(hidden({ kind: 'api' })).resolves.toStrictEqual(['.cooperate/boards/todo', 'scratch/b', '.cooperate/maps/m'])
  // A voice agent reads maps with the human's access.
  await expect(hidden({ kind: 'api', actor: other, humanAccess: true })).resolves.toStrictEqual(['.cooperate/boards/todo'])
  // A human actor calling through the API reads everything, as in the board tools.
  await expect(hidden({ kind: 'api', actor: { id: 'human:me', kind: 'human', displayName: 'Me' } })).resolves.toStrictEqual([])
})

test('T-U-011 comment authors get names and item hits get plain labels; file hits are untouched', () => {
  const base = { kind: 'card' as const, container: { kind: 'board' as const, id: 'brd_aaaaaa', name: 'Q4' }, id: 'crd_000001', title: 'T', archived: false, folder: 'plans' }
  const result: WorkspaceSearchResult = {
    stats: { indexed: 1, total: 1, failed: 0, failures: [] },
    hits: [
      { path: '/ws/a.txt', section: 'document', sectionLabel: 'Document', snippet: 'x', line: 1 },
      { path: '/ws/plans/c.card.md', section: 'title', sectionLabel: 'title', snippet: 'x', item: { ...base, part: 'title' } },
      { path: '/ws/plans/c.card.md', section: 'comment-0', sectionLabel: 'comment', snippet: 'x', item: { ...base, part: 'comment', comment: { index: 0, authorId: 'cate-agent:pi', at: '2026-11-02T17:00:00.000Z' } } },
      { path: '/ws/plans/c.card.md', section: 'comment-1', sectionLabel: 'comment', snippet: 'x', item: { ...base, part: 'comment', comment: { index: 1, authorId: 'gone:actor', at: '2026-11-03T17:00:00.000Z' } } },
      { path: '/ws/plans/c.card.md', section: 'comment-2', sectionLabel: 'comment', snippet: 'x', item: { ...base, part: 'comment', comment: { index: 2, authorId: 'system:cate', at: '2026-11-04T17:00:00.000Z' } } },
    ],
  }
  const names: Record<string, string> = { 'cate-agent:pi': 'Pi' }
  const hits = enrichBoardMapHits(result, id => names[id]).hits
  expect(hits[0]).toBe(result.hits[0])
  expect(hits[1].sectionLabel).toBe('Title')
  expect(hits[2]).toMatchObject({ sectionLabel: 'Comment · Pi · 2026-11-02', item: { comment: { author: 'Pi' } } })
  expect(boardMapItem(hits[3])?.comment?.author).toBe('gone:actor')
  expect(boardMapItem(hits[4])?.comment?.author).toBe('CoOperate')
})

// T-U-23.4.07 (Remote Works Like Local Test Plan §4.1.4): a joined workspace's boards and maps
// are found among its server's, and a server that can't answer leaves the rest of the search.
test('T-U-23.4.07 a joined root: the scope gives the server\'s board and map folders, and reads nothing of this computer\'s', async () => {
  const boards = vi.fn()
  const served = vi.fn(async () => [{ path: '.cooperate/boards/launch', kind: 'board' as const }])
  await expect(boardMapSearchScope('w', { kind: 'human' }, sources({ served, boards }))).resolves.toStrictEqual([{ path: '.cooperate/boards/launch', kind: 'board' }])
  expect(served).toHaveBeenCalledWith('w')
  expect(boards).not.toHaveBeenCalled()
})

test('T-U-23.4.07 a joined root whose server gave nothing (down, or older): no board or map folders, no error, and nothing of this computer\'s', async () => {
  const boards = vi.fn()
  await expect(boardMapSearchScope('w', { kind: 'human' }, sources({ served: async () => [], boards }))).resolves.toStrictEqual([])
  expect(boards).not.toHaveBeenCalled()
})

test('T-U-23.4.07 the server asked for a joined workspace\'s scopes: its answer; down → that scope is empty while the others still answer; older → none, not asked, no error', async () => {
  joined.route = { kind: 'joined', joined: {} }
  joined.call.mockImplementation(async (_service: string, method: string) => {
    if (method === 'boardMapFolders') throw new Error('not-reachable')
    return [{ path: '.cooperate/artifacts/launch-plan', kind: 'artifact' }]
  })
  const [boardsAndMaps, artifacts] = await Promise.all([joinedSearchScope('ws-screen', 'boardMapFolders'), joinedSearchScope('ws-screen', 'artifacts')])
  expect(boardsAndMaps).toStrictEqual([])
  expect(artifacts).toStrictEqual([{ path: '.cooperate/artifacts/launch-plan', kind: 'artifact' }])
  joined.call.mockClear()
  joined.route = { kind: 'older' }
  await expect(joinedSearchScope('ws-screen', 'boardMapFolders')).resolves.toStrictEqual([])
  joined.route = { kind: 'unreachable' }
  await expect(joinedSearchScope('ws-screen', 'extensionFolders')).resolves.toStrictEqual([])
  expect(joined.call).not.toHaveBeenCalled()
  joined.route = { kind: 'local' }
  expect(joinedSearchScope('ws-local', 'boardMapFolders')).toBeNull()
})
