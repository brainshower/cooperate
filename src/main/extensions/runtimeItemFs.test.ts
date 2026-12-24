import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileHost, VcsHost } from '../runtime/types'
import { runtimeInGitRepository, runtimeItemFs } from './runtimeItemFs'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

// A file host over a temp folder standing in for a remote machine's disk.
function diskHost(watchers: Array<(changed: string, type: 'create' | 'update' | 'delete') => void>): FileHost {
  const host: Pick<FileHost, 'readFile' | 'readBinary' | 'writeFile' | 'writeBinary' | 'readDir' | 'stat' | 'remove' | 'rename' | 'mkdir' | 'watch'> = {
    readFile: file => fsp.readFile(file, 'utf8'),
    readBinary: file => fsp.readFile(file),
    writeFile: async (file, content) => { await fsp.writeFile(file, content); return file },
    writeBinary: async (file, data) => { await fsp.writeFile(file, data); return file },
    readDir: async dir => (await fsp.readdir(dir, { withFileTypes: true })).map(entry => ({ name: entry.name, path: path.join(dir, entry.name), isDirectory: entry.isDirectory(), isExpanded: false, children: [], fileExtension: path.extname(entry.name) })),
    stat: async file => { const stat = await fsp.stat(file); return { isDirectory: stat.isDirectory(), isFile: stat.isFile() } },
    remove: file => fsp.rm(file, { recursive: true }),
    rename: async (from, to) => { await fsp.rename(from, to); return to },
    mkdir: async dir => { await fsp.mkdir(dir, { recursive: true }) },
    watch: (_prefix, onChange) => { watchers.push(onChange); return () => { watchers.splice(watchers.indexOf(onChange), 1) } },
  }
  return host as FileHost
}

let root: string
let watchers: Array<(changed: string, type: 'create' | 'update' | 'delete') => void>
beforeEach(() => { root = makeTestTemp('runtime-fs-'); watchers = [] })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe(runtimeItemFs, () => {
  it('T-U-037 item files of a remote workspace are written, read, listed, moved and removed through the host', async () => {
    const files = runtimeItemFs(() => diskHost(watchers))
    const item = files.join(root, '.cooperate/extensions/notes-fixture/itm_7c2e19')
    await files.writeText(files.join(item, 'records/note_3fa2c1.md'), '---\nkind: note\n---\nHello')
    await files.writeBinary(files.join(item, 'files/note_3fa2c1/a.png'), Buffer.from([1, 2, 3]))
    await files.appendText(files.join(item, '.history/2026-11-12.jsonl'), '{"a":1}\n')
    await files.appendText(files.join(item, '.history/2026-11-12.jsonl'), '{"a":2}\n')

    await expect(files.readText(files.join(item, 'records/note_3fa2c1.md'))).resolves.toBe('---\nkind: note\n---\nHello')
    await expect(files.readBinary(files.join(item, 'files/note_3fa2c1/a.png'))).resolves.toStrictEqual(Buffer.from([1, 2, 3]))
    await expect(files.readText(files.join(item, '.history/2026-11-12.jsonl'))).resolves.toBe('{"a":1}\n{"a":2}\n')
    expect((await files.list(item)).sort((a, b) => a.name.localeCompare(b.name))).toStrictEqual([{ name: '.history', isDirectory: true }, { name: 'files', isDirectory: true }, { name: 'records', isDirectory: true }])
    await expect(files.kind(item)).resolves.toBe('dir')
    await expect(files.kind(files.join(item, 'records/note_3fa2c1.md'))).resolves.toBe('file')

    const copy = files.join(root, '.cooperate/extensions/notes-fixture/.backups/itm_7c2e19/1-x')
    await files.copyDir(item, copy)
    await expect(files.readBinary(files.join(copy, 'files/note_3fa2c1/a.png'))).resolves.toStrictEqual(Buffer.from([1, 2, 3]))
    const moved = files.join(root, 'notes/boards/vendor-renewal')
    await files.rename(item, moved)
    await expect(files.kind(item)).resolves.toBeNull()
    await expect(files.readText(files.join(moved, 'records/note_3fa2c1.md'))).resolves.toContain('Hello')
    await files.remove(moved)
    await expect(files.kind(moved)).resolves.toBeNull()
    expect(files.relative(root, moved)).toBe('notes/boards/vendor-renewal')
  })

  it('T-U-037 what is not there reads as nothing, and removing it is fine', async () => {
    const files = runtimeItemFs(() => diskHost(watchers))
    await expect(files.readText(path.join(root, 'none.md'))).resolves.toBeNull()
    await expect(files.readBinary(path.join(root, 'none.png'))).resolves.toBeNull()
    await expect(files.list(path.join(root, 'none'))).resolves.toStrictEqual([])
    await expect(files.kind(path.join(root, 'none'))).resolves.toBeNull()
    await expect(files.remove(path.join(root, 'none'))).resolves.toBeUndefined()
  })

  it('T-U-037 changes on the host arrive gathered, and stop after unsubscribing; a reconnect is followed', async () => {
    let current = diskHost(watchers)
    const files = runtimeItemFs(() => current, { debounceMs: 10 })
    const seen: string[][] = []
    const stop = files.watch(root, paths => seen.push(paths))
    watchers[0]!('/r/a.md', 'update'); watchers[0]!('/r/b.md', 'create'); watchers[0]!('/r/a.md', 'update')
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(seen).toStrictEqual([['/r/a.md', '/r/b.md']])
    stop()
    expect(watchers).toHaveLength(0)

    // A new runtime under the same id: later calls go through it.
    const other = fs.mkdtempSync(path.join(testTempFolder(), 'runtime-fs-b-'))
    try {
      current = diskHost(watchers)
      await files.writeText(path.join(other, 'x/y.md'), 'through the new host')
      expect(fs.readFileSync(path.join(other, 'x/y.md'), 'utf8')).toBe('through the new host')
    } finally { fs.rmSync(other, { recursive: true, force: true }) }
  })

  it('T-U-077 what arrives anywhere in a remote workspace is told with what happened to it, a fixed moment after the first notice', async () => {
    const files = runtimeItemFs(() => diskHost(watchers), { debounceMs: 40 })
    const seen: Array<Array<{ path: string; type: string }>> = []
    const stop = files.watchArrivals!(root, changes => seen.push(changes))
    watchers[0]!('/r/people/northwind', 'create')
    watchers[0]!('/r/people/northwind/item.yaml', 'create')
    watchers[0]!('/r/people/northwind/item.yaml', 'update')
    watchers[0]!('/r/notes.md', 'update')
    watchers[0]!('/r/scratch.tmp', 'create')
    watchers[0]!('/r/scratch.tmp', 'delete')
    await new Promise(resolve => setTimeout(resolve, 80))
    // Created and then written is still an arrival; created and removed is gone.
    expect(seen).toStrictEqual([[
      { path: '/r/people/northwind', type: 'create' }, { path: '/r/people/northwind/item.yaml', type: 'create' },
      { path: '/r/notes.md', type: 'update' }, { path: '/r/scratch.tmp', type: 'delete' },
    ]])
    stop()
    expect(watchers).toHaveLength(0)
  })

  it('T-U-077 a workspace that never goes quiet can\'t hold an arrival back, and nothing is told after unsubscribing', async () => {
    const files = runtimeItemFs(() => diskHost(watchers), { debounceMs: 40 })
    const seen: Array<Array<{ path: string; type: string }>> = []
    const stop = files.watchArrivals!(root, changes => seen.push(changes))
    watchers[0]!('/r/people/northwind/item.yaml', 'create')
    // A build writing a file every 10 ms, for longer than the wait.
    for (let index = 0; index < 12; index += 1) {
      await new Promise(resolve => setTimeout(resolve, 10))
      watchers[0]!(`/r/out/${index}.js`, 'create')
    }
    expect(seen.length).toBeGreaterThanOrEqual(1)
    expect(seen[0]![0]).toStrictEqual({ path: '/r/people/northwind/item.yaml', type: 'create' })
    const told = watchers[0]!
    const before = seen.length
    told('/r/late.md', 'create')
    stop()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(seen.slice(before).flat().map(change => change.path)).not.toContain('/r/late.md')
  })
})

// A host's git, standing in for a remote machine: which folders hold a `.git`, and what git says of the workspace.
function gitHost(repos: string[], status: { branch: string | null; branches: string[] } | Error = { branch: null, branches: [] }) {
  const isRepo = vi.fn(async (dir: string) => repos.includes(dir))
  const monitorStatus = vi.fn(async () => { if (status instanceof Error) throw status; return { ...status, dirty: false } })
  return { isRepo, monitorStatus, vcs: () => ({ isRepo, monitorStatus }) as unknown as VcsHost }
}

describe(runtimeInGitRepository, () => {
  const access = { scopeId: 'ws' }

  it('T-U-051 a folder of a remote workspace is in a git repository when it, or a folder above it up to the workspace, holds one', async () => {
    const own = gitHost(['/srv/work/boards/vendor'])
    await expect(runtimeInGitRepository(own.vcs, '/srv/work', access)('/srv/work/boards/vendor')).resolves.toBe(true)
    expect(own.isRepo.mock.calls).toStrictEqual([['/srv/work/boards/vendor', access]])

    const atRoot = gitHost(['/srv/work'])
    await expect(runtimeInGitRepository(atRoot.vcs, '/srv/work', access)('/srv/work/boards/vendor')).resolves.toBe(true)
    expect(atRoot.isRepo.mock.calls.map(call => call[0])).toStrictEqual(['/srv/work/boards/vendor', '/srv/work/boards', '/srv/work'])
    expect(atRoot.monitorStatus).not.toHaveBeenCalled()
  })

  it('T-U-051 a repository that starts above the workspace is found by asking git itself, never by reading above the workspace', async () => {
    const above = gitHost(['/srv'], { branch: 'main', branches: ['main'] })
    await expect(runtimeInGitRepository(above.vcs, '/srv/work', access)('/srv/work/boards/vendor')).resolves.toBe(true)
    expect(above.isRepo.mock.calls.map(call => call[0])).not.toContain('/srv')
    expect(above.monitorStatus).toHaveBeenCalledWith('/srv/work', access)
    // A detached checkout has no current branch, but it has branches.
    await expect(runtimeInGitRepository(gitHost([], { branch: null, branches: ['main'] }).vcs, '/srv/work', access)('/srv/work/boards')).resolves.toBe(true)
  })

  it('T-U-051 no repository, or a host that can\'t answer, is no repository', async () => {
    await expect(runtimeInGitRepository(gitHost([]).vcs, '/srv/work', access)('/srv/work/boards/vendor')).resolves.toBe(false)
    await expect(runtimeInGitRepository(gitHost([], new Error('host offline')).vcs, '/srv/work', access)('/srv/work/boards/vendor')).resolves.toBe(false)
    const offline = () => ({ isRepo: async () => { throw new Error('host offline') }, monitorStatus: async () => { throw new Error('host offline') } }) as unknown as VcsHost
    await expect(runtimeInGitRepository(offline, '/srv/work', access)('/srv/work/boards/vendor')).resolves.toBe(false)
    const gone = () => { throw new Error('No runtime registered') }
    await expect(runtimeInGitRepository(gone, '/srv/work', access)('/srv/work/boards/vendor')).resolves.toBe(false)
  })

  it('T-U-051 a folder that is not in the workspace is asked about from the workspace folder, not from where it is', async () => {
    const outside = gitHost(['/elsewhere'])
    await expect(runtimeInGitRepository(outside.vcs, '/srv/work', access)('/elsewhere/boards')).resolves.toBe(false)
    expect(outside.isRepo.mock.calls.map(call => call[0])).toStrictEqual(['/srv/work'])
  })
})
