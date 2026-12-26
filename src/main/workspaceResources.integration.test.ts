// Workspace resources — independent copies
// Test Plan: workspace-portability §2
import { test, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { makeTestTemp } from '../test/testTempFolder'
import { createWorkspaceBoardStore } from './boards/boardRegistry'
import { createLockStore } from './locks/lockStore'
import { createWorkspaceMapStore } from './maps/mapRegistry'
import { createMap } from './maps/mapStore'
import { config } from './maps/testFixtures'
import { createArtifactStore } from './artifacts/artifactStore'

function stores(workspacePath: string, workspaceId: string) {
  const boards = createWorkspaceBoardStore({ workspaceId, workspacePath, locks: createLockStore() })
  const maps = createWorkspaceMapStore({ workspaceId, workspacePath })
  const artifacts = createArtifactStore({ workspacePath })
  artifacts.load()
  return { boards, maps, artifacts, close: () => Promise.all([boards.close(), maps.close(), artifacts.close()]) }
}

// Requirement: REQ-007: Copied registries shall retain durable IDs and open data only inside their owning folder.
test('T-I-948 keeps real boards, maps and artifacts independent through two copies', async () => {
  const base = await fs.realpath(makeTestTemp('resources-'))
  const a = path.join(base, 'original')
  const b = path.join(base, 'second')
  const c = path.join(base, 'third')
  const opened: ReturnType<typeof stores>[] = []
  try {
    await fs.mkdir(path.join(a, 'board'), { recursive: true })
    const first = stores(a, 'a')
    opened.push(first)
    const board = { ...config(), id: 'brd_123abc', visibility: 'workspace', stalled_after_minutes: 5, long_running_after_minutes: 60,
      columns: [{ id: 'todo', name: 'Todo', order: 0 }, { id: 'done', name: 'Done', order: 1, terminal: true }] }
    await fs.writeFile(path.join(a, 'board', 'board.yaml'), JSON.stringify(board))
    await first.boards.register(path.join(a, 'board'))
    await (await createMap(path.join(a, 'map'), config())).close()
    await first.maps.register('map')
    const { id } = await first.artifacts.create({ label: 'Report', creatorChat: null })
    const original = await fs.readFile(first.artifacts.filePath(id), 'utf8')
    await fs.cp(a, b, { recursive: true })
    const second = stores(b, 'b')
    opened.push(second)
    await fs.writeFile(second.artifacts.filePath(id), 'changed in B')
    await fs.cp(b, c, { recursive: true })
    const third = stores(c, 'c')
    opened.push(third)
    await third.boards.load()
    await third.maps.load()
    expect(third.boards.resolveBoard(board.id).folder).toBe(path.join(c, 'board'))
    expect(third.maps.list()[0].folder).toBe(path.join(c, 'map'))
    expect(third.maps.list()[0].read().map.id).toBe(config().id)
    await expect(fs.readFile(third.artifacts.filePath(id), 'utf8')).resolves.toBe('changed in B')
    await expect(fs.readFile(first.artifacts.filePath(id), 'utf8')).resolves.toBe(original)
  } finally {
    await Promise.all(opened.map(store => store.close()))
    await fs.rm(base, { recursive: true, force: true })
  }
})
