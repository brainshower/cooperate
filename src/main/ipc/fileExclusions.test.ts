import fs from 'node:fs/promises'
import path from 'node:path'
import { beforeEach, afterEach, describe, expect, test, vi, it } from 'vitest'
import type { FileSearchResult, FileTreeNode } from '../../shared/types'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

// Capture the handlers registered via ipcMain.handle so we can invoke them
// directly without a live Electron main process.
const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
  },
}))

vi.mock('../windowRegistry', () => ({
  windowFromEvent: () => undefined,
  sendToWindow: vi.fn(),
}))

// Controllable exclusion list (Workspace Configuration → Files, "Hidden from the
// file tree"). Each call hands it to the runtime first, so changing it between
// calls models a user editing the setting while the app runs (no relaunch).
let exclusions: string[] = []

const { registerHandlers } = await import('./filesystem')
const { addAllowedRoot, removeAllowedRoot } = await import('./pathValidation')
const { FS_READ_DIR, FS_SEARCH } = await import('../../shared/ipc-channels')
const { registerTestDaemonRuntime } = await import('../runtime/testHarness')

registerHandlers()
const testRuntime = registerTestDaemonRuntime()
const readDirHandler = handlers.get(FS_READ_DIR)!
const searchHandler = handlers.get(FS_SEARCH)!
const fakeEvent = { sender: {} } as unknown

const readDir = async (p: string): Promise<FileTreeNode[]> => {
  await testRuntime.setExclusions(p, exclusions)
  return readDirHandler(fakeEvent, p, 'local') as Promise<FileTreeNode[]>
}
const search = async (root: string, q: string): Promise<FileSearchResult[]> => {
  await testRuntime.setExclusions(root, exclusions)
  return searchHandler(fakeEvent, root, q, undefined, 'local') as Promise<FileSearchResult[]>
}
const names = (nodes: FileTreeNode[]) => nodes.map((n) => n.name).sort()
const relPaths = (results: FileSearchResult[]) => results.map((r) => r.relativePath).sort()

describe('file exclusions across explorer + search', () => {
  let root: string

  beforeEach(async () => {
    exclusions = []
    // realpath so the registered allowed root matches validatePathStrict's
    // symlink-resolved comparison (e.g. /tmp → /private/tmp on macOS).
    root = await fs.realpath(makeTestTemp('excl-'))
    addAllowedRoot(root, 'local')

    await fs.writeFile(path.join(root, 'keep.txt'), 'alpha', 'utf8')

    // An excluded-by-name folder, with content inside it.
    await fs.mkdir(path.join(root, 'node_modules'))
    await fs.writeFile(path.join(root, 'node_modules', 'pkg.txt'), 'alpha', 'utf8')

    // A real subtree containing a *file* whose basename collides with an
    // exclusion name — the case the PR's watcher fix is meant to align with.
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, 'src', 'app.txt'), 'alpha', 'utf8')
    await fs.writeFile(path.join(root, 'src', 'node_modules'), 'alpha', 'utf8')
  })

  afterEach(async () => {
    removeAllowedRoot(root, 'local')
    await fs.rm(root, { recursive: true, force: true })
  })

  it('empty exclusion list shows everything', async () => {
    exclusions = []
    expect(names(await readDir(root))).toStrictEqual(['keep.txt', 'node_modules', 'src'])
  })

  it('readDir hides an excluded folder by exact name', async () => {
    exclusions = ['node_modules']
    expect(names(await readDir(root))).toStrictEqual(['keep.txt', 'src'])
  })

  it('readDir hides a same-named file at a nested level (exact-name, any depth)', async () => {
    exclusions = ['node_modules']
    // The folder-vs-file distinction does not matter: a file named like an
    // exclusion is dropped too, matching how the watcher now ignores both
    // `**/<name>` and `**/<name>/**`.
    expect(names(await readDir(path.join(root, 'src')))).toStrictEqual(['app.txt'])
  })

  it('search skips excluded folders and same-named files', async () => {
    exclusions = ['node_modules']
    // Name-only search: 'txt' matches keep.txt and src/app.txt by name.
    const found = relPaths(await search(root, 'txt'))
    expect(found).toStrictEqual(['keep.txt', 'src/app.txt'])
    // Nothing under node_modules/, and not the src/node_modules file either.
    expect(found.some((p) => p.includes('node_modules'))).toBe(false)
  })

  it('exclusions are read live: editing the list takes effect on the next call', async () => {
    exclusions = []
    expect(names(await readDir(root))).toContain('node_modules')
    expect(relPaths(await search(root, 'txt'))).toContain('node_modules/pkg.txt')

    // User edits the setting at runtime — no relaunch.
    exclusions = ['node_modules']
    expect(names(await readDir(root))).not.toContain('node_modules')
    expect(relPaths(await search(root, 'txt')).some((p) => p.includes('node_modules'))).toBe(false)
  })
})

test('phase17 T-U-024 roots keep independent exclusions; an unregistered root uses the defaults', async () => {
  const first = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'excl-first-')))
  const second = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'excl-second-')))
  const third = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'excl-default-')))
  addAllowedRoot(first, 'local'); addAllowedRoot(second, 'local'); addAllowedRoot(third, 'local')
  try {
    for (const root of [first, second]) {
      await fs.mkdir(path.join(root, 'private'))
      await fs.writeFile(path.join(root, 'private/note.txt'), 'private note')
      await fs.writeFile(path.join(root, 'public.txt'), 'public note')
    }
    await testRuntime.setExclusions(first, ['private'])
    await testRuntime.setExclusions(second, [])
    const access = { scopeId: 'local' }
    expect(names(await testRuntime.file.readDir(first, access))).toStrictEqual(['public.txt'])
    expect(names(await testRuntime.file.readDir(second, access))).toStrictEqual(['private', 'public.txt'])
    expect(relPaths(await testRuntime.file.search(first, 'txt', {}, access))).toStrictEqual(['public.txt'])
    expect(relPaths(await testRuntime.file.search(second, 'txt', {}, access))).toStrictEqual(['private/note.txt', 'public.txt'])
    await testRuntime.setExclusions(first, [])
    expect(names(await testRuntime.file.readDir(second, access))).toStrictEqual(['private', 'public.txt'])
    // A root never sent a list hides the built-in defaults until it gets one.
    await fs.mkdir(path.join(third, 'node_modules'))
    await fs.writeFile(path.join(third, 'node_modules/pkg.txt'), 'dependency')
    await fs.writeFile(path.join(third, 'public.txt'), 'public note')
    expect(names(await testRuntime.file.readDir(third, access))).toStrictEqual(['public.txt'])
    expect(relPaths(await testRuntime.file.search(third, 'txt', {}, access))).toStrictEqual(['public.txt'])
  } finally {
    removeAllowedRoot(first, 'local'); removeAllowedRoot(second, 'local'); removeAllowedRoot(third, 'local')
    for (const root of [first, second, third]) await fs.rm(root, { recursive: true, force: true })
  }
})
