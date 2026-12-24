// Items kept in a workspace's ordinary folders are found when they arrive (REQ-028.5): at the
// cadence the app really runs at, on the local disk and on a remote host, and without holding up
// the opening of a large workspace.

import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runtimeItemFs } from '../extensions/runtimeItemFs'
import type { FileHost } from '../runtime/types'
import { localItemFs, type ItemFs } from './itemFs'
import { NOTES_V2_MANIFEST } from '../../shared/__fixtures__/declarations'
import { AGENT, NOTES_UPGRADE, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, until, type TestWorkspace } from './testWorkspace'

afterEach(async () => {
  vi.restoreAllMocks()
  await closeWorkspaces()
})

const listed = async (workspace: TestWorkspace) => done(await workspace.items.run(AGENT, 'list', { archived: true })).items as Array<{ id: string; name: string; path: string }>
const isListed = (workspace: TestWorkspace, id: string) => async () => (await listed(workspace)).some(item => item.id === id)
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** A workspace holding one board kept at `people/northwind`, closed: the folder to copy from. */
async function keptSource(): Promise<{ source: TestWorkspace; kept: string; note: string; folder: string }> {
  const source = await openWorkspace()
  const kept = await newBoard(source, 'Northwind')
  const note = await addNote(source, kept, 'Travels with the folder')
  done(await source.items.keepInWorkspace(kept, 'people/northwind'))
  await source.items.close()
  return { source, kept, note, folder: source.path('people/northwind') }
}

type Told = (changed: string, type: 'create' | 'update' | 'delete') => void

/** A remote machine's disk: a file host over a temp folder, each call a round trip of `roundTripMs`.
 *  `tell` is its watcher reporting a path, as the host's native watcher does. */
function remoteHost(roundTripMs = 30, canWatch = true) {
  const watchers: Array<{ prefix: string; told: Told }> = []
  const calls = { readDir: 0, stat: 0, readFile: 0 }
  const trip = async <T>(work: () => Promise<T>): Promise<T> => { await pause(roundTripMs); return work() }
  const host: Pick<FileHost, 'readFile' | 'readBinary' | 'writeFile' | 'writeBinary' | 'readDir' | 'stat' | 'remove' | 'rename' | 'mkdir' | 'watch'> = {
    readFile: file => trip(() => { calls.readFile += 1; return fsp.readFile(file, 'utf8') }),
    readBinary: file => trip(() => fsp.readFile(file)),
    writeFile: (file, content) => trip(async () => { await fsp.writeFile(file, content); return file }),
    writeBinary: (file, data) => trip(async () => { await fsp.writeFile(file, data); return file }),
    readDir: dir => trip(async () => {
      calls.readDir += 1
      return (await fsp.readdir(dir, { withFileTypes: true })).filter(entry => !entry.isSymbolicLink())
        .map(entry => ({ name: entry.name, path: path.join(dir, entry.name), isDirectory: entry.isDirectory(), isExpanded: false, children: [], fileExtension: path.extname(entry.name) }))
    }),
    stat: file => trip(async () => { calls.stat += 1; const stat = await fsp.stat(file); return { isDirectory: stat.isDirectory(), isFile: stat.isFile() } }),
    remove: file => trip(() => fsp.rm(file, { recursive: true })),
    rename: (from, to) => trip(async () => { await fsp.rename(from, to); return to }),
    mkdir: dir => trip(async () => { await fsp.mkdir(dir, { recursive: true }) }),
    watch: (prefix, told) => {
      if (!canWatch && !prefix.includes('.cooperate')) throw new Error('this host cannot watch a whole workspace')
      const watcher = { prefix, told }
      watchers.push(watcher)
      return () => { watchers.splice(watchers.indexOf(watcher), 1) }
    },
  }
  const tell = (changed: string, type: 'create' | 'update' | 'delete' = 'create'): void => {
    for (const { prefix, told } of [...watchers]) if (changed === prefix || changed.startsWith(`${prefix}/`)) told(changed, type)
  }
  /** Every folder and file under `folder`, told as created: what a pull or a copy looks like to the watcher. */
  const tellTree = async (folder: string): Promise<void> => {
    tell(folder)
    for (const entry of await fsp.readdir(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) await tellTree(path.join(folder, entry.name))
      else tell(path.join(folder, entry.name))
    }
  }
  return { fs: runtimeItemFs(() => host as FileHost), calls, tell, tellTree, watchers }
}

/** Folders with nothing in them, `perParent` under each of `parents` top folders. */
async function manyFolders(workspace: TestWorkspace, parents: number, perParent: number): Promise<void> {
  for (let parent = 0; parent < parents; parent += 1) {
    await Promise.all(Array.from({ length: perParent }, (_, index) => fsp.mkdir(workspace.path('src', `area-${parent}`, `module-${index}`), { recursive: true })))
  }
}

describe('finding items kept in the workspace\'s folders (REQ-028.5)', () => {
  it('T-U-077 at the cadence the app runs at, a kept folder copied into a local workspace is registered within 5 s', async () => {
    const { kept, note, folder } = await keptSource()
    const intervals = vi.spyOn(globalThis, 'setInterval')
    // No cadence of the test's own: the look runs as it does in the app.
    const workspace = await openWorkspace(undefined, { rescanMs: undefined, wideScanEvery: undefined })
    expect(intervals.mock.calls.map(call => call[1])).toContain(2000)
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await fsp.cp(folder, workspace.path('clients/2026/northwind'), { recursive: true })
    const waited = await until(isListed(workspace, kept), 8000)
    expect(waited).toBeLessThan(5000)
    expect(events).toContain(`changed:${kept}`)
    expect((await listed(workspace)).find(item => item.id === kept)).toMatchObject({ name: 'Northwind', path: 'clients/2026/northwind' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: kept, record: note })).body).toBe('Travels with the folder')
  }, 15_000)

  it('T-U-077 at the cadence the app runs at, a kept folder pulled into a remote workspace is registered within 5 s, without walking the workspace', async () => {
    const { kept, note, folder } = await keptSource()
    const remote = remoteHost(30)
    const intervals = vi.spyOn(globalThis, 'setInterval')
    const workspace = await openWorkspace(undefined, { fs: remote.fs, local: false, rescanMs: undefined, wideScanEvery: undefined, load: false })
    await manyFolders(workspace, 6, 50)
    await workspace.items.load()
    expect(intervals.mock.calls.map(call => call[1])).toContain(2000)
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
    await until(() => remote.watchers.some(watcher => watcher.prefix === workspace.dir))

    const listedBefore = remote.calls.readDir
    const arrived = workspace.path('clients/2026/northwind')
    await fsp.cp(folder, arrived, { recursive: true })
    await remote.tellTree(workspace.path('clients'))
    const waited = await until(isListed(workspace, kept), 8000)
    expect(waited).toBeLessThan(5000)
    expect(events).toContain(`changed:${kept}`)
    expect((await listed(workspace)).find(item => item.id === kept)).toMatchObject({ name: 'Northwind', path: 'clients/2026/northwind' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: kept, record: note })).body).toBe('Travels with the folder')
    // It was found from what the host told, not by listing the workspace's 300 folders again.
    expect(remote.calls.readDir - listedBefore).toBeLessThan(40)
  }, 20_000)

  it('T-U-077 a folder moved into a remote workspace is told as one path, and the items inside it are still found', async () => {
    const { kept, folder } = await keptSource()
    const remote = remoteHost(5)
    const workspace = await openWorkspace(undefined, { fs: remote.fs, local: false, rescanMs: undefined, wideScanEvery: undefined })
    await until(() => remote.watchers.some(watcher => watcher.prefix === workspace.dir))
    await fsp.cp(folder, workspace.path('archive/clients/northwind'), { recursive: true })
    // A rename into the workspace: the watcher reports the top folder and nothing under it.
    remote.tell(workspace.path('archive'))
    await expect(until(isListed(workspace, kept), 8000)).resolves.toBeLessThan(5000)
    expect((await listed(workspace)).find(item => item.id === kept)).toMatchObject({ path: 'archive/clients/northwind' })
  }, 15_000)

  it('T-U-077 what the host tells of hidden folders, node_modules, removals, registered items and changed files is not looked into', async () => {
    const { folder } = await keptSource()
    const remote = remoteHost(5)
    const workspace = await openWorkspace(undefined, { fs: remote.fs, local: false, rescanMs: 60_000 })
    const own = await newBoard(workspace, 'Kept here')
    done(await workspace.items.keepInWorkspace(own, 'boards/kept-here'))
    await until(() => remote.watchers.some(watcher => watcher.prefix === workspace.dir))
    for (const place of ['.venv/lib/northwind', 'node_modules/some-package/northwind', 'gone/northwind']) await fsp.cp(folder, workspace.path(place), { recursive: true })
    await fsp.writeFile(workspace.path('notes.md'), 'an ordinary file')
    await pause(300)
    const before = { ...remote.calls }

    remote.tell(workspace.path('.venv/lib/northwind/item.yaml'))
    remote.tell(workspace.path('node_modules/some-package/northwind'))
    remote.tell(workspace.path('gone/northwind/item.yaml'), 'delete')
    remote.tell(workspace.path('gone/northwind'), 'delete')
    // (Told to the workspace's watcher alone: the item's own watcher reads a record that changed, as it should.)
    remote.watchers.find(watcher => watcher.prefix === workspace.dir)!.told(workspace.path('boards/kept-here/records/note_aaaaaa.md'), 'create')
    remote.tell(workspace.path('notes.md'), 'update')
    remote.tell(path.join(path.dirname(workspace.dir), 'elsewhere/northwind/item.yaml'))
    remote.tell(workspace.path('item.yaml'))
    await pause(500)
    expect(remote.calls).toStrictEqual(before)
    expect((await listed(workspace)).map(item => item.path)).toStrictEqual(['boards/kept-here'])
  })

  it('T-U-077 more arrivals at once than are looked into one by one are answered with one walk, and the item among them is registered within 5 s', async () => {
    const { kept, folder } = await keptSource()
    const remote = remoteHost(5)
    const workspace = await openWorkspace(undefined, { fs: remote.fs, local: false, rescanMs: undefined, wideScanEvery: undefined })
    await until(() => remote.watchers.some(watcher => watcher.prefix === workspace.dir))
    await fsp.cp(folder, workspace.path('clients/northwind'), { recursive: true })
    await Promise.all(Array.from({ length: 60 }, (_, index) => fsp.mkdir(workspace.path(`build-${index}`))))
    // The watcher missed the item's own files (a watch on a new folder can start late); it tells only of the rest.
    for (let index = 0; index < 60; index += 1) remote.tell(workspace.path(`build-${index}`))
    const before = remote.calls.readDir
    await expect(until(isListed(workspace, kept), 8000)).resolves.toBeLessThan(5000)
    // One walk of the workspace, not a listing per arrival and then a walk.
    expect(remote.calls.readDir - before).toBeLessThan(60 + 20)
  }, 15_000)

  it('T-U-077 on a host that cannot tell of arrivals, the workspace is walked as on the local disk, and a kept folder is still registered within 5 s', async () => {
    const { kept, folder } = await keptSource()
    const remote = remoteHost(5, false)
    const warnings: string[] = []
    const workspace = await openWorkspace(undefined, { fs: remote.fs, local: false, rescanMs: undefined, wideScanEvery: undefined, logger: { warn: message => warnings.push(String(message)), error: () => undefined } })
    expect(warnings.some(message => message.includes('does not tell of new folders'))).toBe(true)
    await fsp.cp(folder, workspace.path('clients/northwind'), { recursive: true })
    await expect(until(isListed(workspace, kept), 8000)).resolves.toBeLessThan(5000)
  }, 15_000)
})

/** The local disk with every folder listing taking `ms`, and a count of how many run at once. */
function slowListing(ms: number): { fs: ItemFs; running: { now: number; most: number; total: number } } {
  const disk = localItemFs()
  const running = { now: 0, most: 0, total: 0 }
  return {
    running,
    fs: { ...disk, async list(dir) {
      // Only the walk lists the workspace's ordinary folders.
      if (!dir.includes(`${path.sep}src`)) return disk.list(dir)
      running.now += 1; running.total += 1
      running.most = Math.max(running.most, running.now)
      try { await pause(ms); return await disk.list(dir) } finally { running.now -= 1 }
    } },
  }
}

describe('opening a workspace with many folders (REQ-028.5)', () => {
  it('T-U-077 opening waits about a second for the walk and no longer; commands answer meanwhile, and a kept item the walk finds later is told', async () => {
    const { kept, folder } = await keptSource()
    const slow = slowListing(20)
    const workspace = await openWorkspace(undefined, { fs: slow.fs, load: false, rescanMs: 60_000 })
    // 2,000 folders at 20 ms each: one after another the walk takes 40 s, sixteen at a time about 2.5 s.
    await manyFolders(workspace, 20, 100)
    await fsp.cp(folder, workspace.path('src/area-19/module-99/northwind'), { recursive: true })
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))

    const started = Date.now()
    await workspace.items.load()
    const opened = Date.now() - started
    expect(opened).toBeGreaterThanOrEqual(900)
    expect(opened).toBeLessThan(2000)
    await expect(isListed(workspace, kept)()).resolves.toBe(false)

    // The walk is still running, and holds nothing up: a new item is made and listed at once.
    const madeAt = Date.now()
    const board = await newBoard(workspace, 'Made during the walk')
    expect((await listed(workspace)).map(item => item.id)).toStrictEqual([board])
    expect(Date.now() - madeAt).toBeLessThan(600)

    const waited = await until(isListed(workspace, kept), 8000)
    expect(opened + waited).toBeLessThan(5000)
    expect(events).toContain(`changed:${kept}`)
    expect(slow.running.most).toBeGreaterThan(1)
    expect(slow.running.most).toBeLessThanOrEqual(16)
  }, 20_000)

  it('T-U-077 a walk that finishes in time registers kept items before opening answers', async () => {
    const { kept, folder } = await keptSource()
    const slow = slowListing(2)
    const workspace = await openWorkspace(undefined, { fs: slow.fs, load: false, rescanMs: 60_000 })
    await manyFolders(workspace, 4, 25)
    await fsp.cp(folder, workspace.path('src/area-3/module-24/northwind'), { recursive: true })
    await workspace.items.load()
    await expect(isListed(workspace, kept)()).resolves.toBe(true)
  })

  it('T-U-077 closing a workspace in the middle of a large level stops the walk there: the listings already asked for finish, and no more are asked for', async () => {
    const slow = slowListing(20)
    const workspace = await openWorkspace(undefined, { fs: slow.fs, load: false, rescanMs: 60_000, loadWalkWaitMs: 0 })
    // 20 folders, then one level of 2,000: at 20 ms and sixteen at a time, about 2.5 s if it ran to its end.
    await manyFolders(workspace, 20, 100)
    await workspace.items.load()
    // Not a wait of so many milliseconds: the close lands once the large level is well under way.
    await until(() => slow.running.total > 21 + 50)
    expect(slow.running.total).toBeLessThan(1500)
    const listedAtClose = slow.running.total
    const started = Date.now()
    await workspace.items.close()
    expect(Date.now() - started).toBeLessThan(500)
    await pause(200)
    // The rest of the level, nearly 2,000 folders, was never listed.
    expect(slow.running.total - listedAtClose).toBeLessThanOrEqual(16)
    expect(slow.running.now).toBe(0)
  })

  it('T-U-077 a close before the walk has listed anything still returns at once, and a workspace closed twice is closed once', async () => {
    const slow = slowListing(20)
    const workspace = await openWorkspace(undefined, { fs: slow.fs, load: false, rescanMs: 60_000, loadWalkWaitMs: 0 })
    await manyFolders(workspace, 20, 100)
    await workspace.items.load()
    const started = Date.now()
    await Promise.all([workspace.items.close(), workspace.items.close()])
    expect(Date.now() - started).toBeLessThan(500)
    const total = slow.running.total
    await pause(100)
    expect(slow.running.total).toBe(total)
    expect(total).toBeLessThanOrEqual(21 + 16)
  })

  it('T-U-077 opening a remote workspace of 200 items looks into each item\'s folder once, sixteen at a time, and reads no further where nothing is set aside', async () => {
    const disk = localItemFs()
    const remote = { ms: 0, lists: [] as string[], histories: 0, now: 0, most: 0 }
    const trip = async <T>(work: () => Promise<T>): Promise<T> => { if (remote.ms > 0) await pause(remote.ms); return work() }
    const fs: ItemFs = {
      ...disk,
      readText: file => trip(() => { if (file.includes('.history')) remote.histories += 1; return disk.readText(file) }),
      kind: file => trip(() => disk.kind(file)),
      async list(dir) {
        // Only the look for set-aside changes lists an item's own folder while the workspace opens.
        if (remote.ms === 0 || !/notes-fixture[\\/]itm_[0-9a-f]+$/.test(dir)) return trip(() => disk.list(dir))
        remote.lists.push(dir)
        remote.now += 1; remote.most = Math.max(remote.most, remote.now)
        try { return await trip(() => disk.list(dir)) } finally { remote.now -= 1 }
      },
    }
    const workspace = await openWorkspace(undefined, { fs, rescanMs: 60_000 })
    const boards: string[] = []
    for (let index = 0; index < 200; index += 1) boards.push(await newBoard(workspace, `Board ${index}`))
    await workspace.items.close()

    remote.ms = 20
    const started = Date.now()
    await workspace.reopen({ loadWalkWaitMs: 0 })
    const opened = Date.now() - started
    remote.ms = 0
    // One at a time, three round trips an item, this was 12 s and more.
    expect(opened).toBeLessThan(2000)
    for (const board of boards) expect(remote.lists.filter(dir => dir === workspace.path('.cooperate/extensions/notes-fixture', board)), board).toHaveLength(1)
    expect(remote.histories).toBe(0)
    expect(remote.most).toBeGreaterThan(1)
    expect(remote.most).toBeLessThanOrEqual(16)
    expect(done(await workspace.items.run(AGENT, 'list', { limit: 500 })).items).toHaveLength(200)
  }, 30_000)

  it('T-U-077 with many items open at once, the one that holds an unfinished change is still settled before opening answers', async () => {
    const workspace = await openWorkspace(undefined, { rescanMs: 60_000 })
    const boards: string[] = []
    for (let index = 0; index < 40; index += 1) boards.push(await newBoard(workspace, `Board ${index}`))
    const board = boards[33]!
    const note = await addNote(workspace, board, 'Set aside, never logged')
    await workspace.items.close()
    const folder = workspace.path('.cooperate/extensions/notes-fixture', board)
    await fsp.mkdir(path.join(folder, '.staged-20261112T161003123Z-0a1b2c3d', 'records'), { recursive: true })
    await fsp.rename(path.join(folder, 'records', `${note}.md`), path.join(folder, '.staged-20261112T161003123Z-0a1b2c3d', 'records', `${note}.md`))
    await workspace.reopen()
    expect((await fsp.readdir(folder)).filter(name => name.startsWith('.staged-'))).toStrictEqual([])
    expect((done(await workspace.items.run(AGENT, 'records', { item: board })).records as Array<{ id: string }>).map(record => record.id)).toStrictEqual([note])
  }, 30_000)

  it('T-U-077 a folder that can\'t be listed is passed over, and the rest of the walk goes on', async () => {
    const { kept, folder } = await keptSource()
    const disk = localItemFs()
    const workspace = await openWorkspace(undefined, { load: false, rescanMs: 60_000, fs: { ...disk, list: dir => (dir.endsWith('locked') ? Promise.reject(new Error('EACCES')) : disk.list(dir)) } })
    await fsp.mkdir(workspace.path('locked/inner'), { recursive: true })
    await fsp.cp(folder, workspace.path('open/northwind'), { recursive: true })
    await workspace.items.load()
    expect((await listed(workspace)).map(item => item.id)).toStrictEqual([kept])
  })
})

/** A promise and the call that settles it: a step of a test waits here until another lets it go on. */
function gate() {
  let open!: () => void
  const opened = new Promise<void>(resolve => { open = resolve })
  return { open, opened }
}

/** A workspace on a disk where one look at an item's `item.yaml` and the renaming away of that item's
 *  folder each stop until the test lets them go on, so the two are put in an exact order with no clock. */
async function steppedWorkspace() {
  const disk = localItemFs()
  const step = {
    file: null as string | null, folder: null as string | null, failSwapInto: null as string | null,
    readAsked: gate(), readNow: gate(), readDone: gate(), answer: gate(), away: gate(), goOn: gate(),
    read: undefined as string | null | undefined, registryWrites: [] as string[], tell: (_paths: string[]): void => undefined,
    arrive: (_changes: Array<{ path: string; type: 'create' | 'update' | 'delete' }>): void => undefined, lookedFor: null as string | null, wasLookedFor: gate(),
  }
  const fs: ItemFs = {
    ...disk,
    async readText(file) {
      if (file !== step.file) return disk.readText(file)
      step.file = null
      step.readAsked.open()
      await step.readNow.opened
      step.read = await disk.readText(file)
      step.readDone.open()
      await step.answer.opened
      return step.read
    },
    async rename(from, to) {
      if (to === step.failSwapInto && /\.upgrade-itm_[0-9a-f]+-new-/.test(from)) throw new Error('EIO')
      if (from !== step.folder) return disk.rename(from, to)
      step.folder = null
      await disk.rename(from, to)
      step.away.open()
      await step.goOn.opened
    },
    writeText(file, content) {
      if (file.endsWith('registry.json')) step.registryWrites.push(content)
      return disk.writeText(file, content)
    },
    watch(dir, told) {
      if (dir.endsWith(path.join('.cooperate', 'extensions'))) step.tell = told
      return disk.watch(dir, told)
    },
    watchArrivals(_dir, told) { step.arrive = told; return () => undefined },
    kind(file) {
      if (file === step.lookedFor) step.wasLookedFor.open()
      return disk.kind(file)
    },
  }
  const workspace = await openWorkspace(undefined, { fs, rescanMs: 3_600_000, local: false })
  const board = await newBoard(workspace, 'Being replaced')
  const note = await addNote(workspace, board, 'Still here')
  const folder = workspace.path('.cooperate/extensions/notes-fixture', board)
  const events: string[] = []
  workspace.items.subscribeItems(event => { if (event.itemId === board) events.push(event.kind) })
  const registered = async () => JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[board] as { path: string; missing?: boolean; upgradeFailed?: unknown } | undefined
  /** A look at the registered items begins: it has asked for this item's `item.yaml` and waits for the answer. */
  const beginLook = async (): Promise<void> => {
    step.file = path.join(folder, 'item.yaml')
    // Something the watcher can't place makes the workspace look at what is registered.
    step.tell([workspace.path('.cooperate/extensions/notes-fixture/arrived')])
    await step.readAsked.opened
  }
  /** The disk is read now; the look gets the answer at `endLook`. */
  const readNow = async (): Promise<void> => {
    step.readNow.open()
    await step.readDone.opened
    expect(step.read, 'the folder was not there when it was read').toBeNull()
  }
  /** The look gets its answer, and has ended when this returns: making an item waits its turn behind it. */
  const endLook = async (): Promise<void> => {
    step.answer.open()
    await newBoard(workspace, 'Made after the look')
  }
  /** A look begins and reads this item's folder while `change` has it renamed away. The answer reaches
   *  the look while the change is still at work (`during`), or only once it has ended (`after`). */
  const lookWhile = async (change: () => Promise<unknown>, answered: 'during' | 'after'): Promise<void> => {
    await beginLook()
    step.folder = folder
    const changing = change()
    await step.away.opened
    await readNow()
    if (answered === 'after') { step.goOn.open(); await changing }
    await endLook()
    if (answered === 'during') { step.goOn.open(); await changing }
    await newBoard(workspace, 'Made at the end')
  }
  const everSavedMissing = () => step.registryWrites.some(text => (JSON.parse(text) as Record<string, { missing?: boolean }>)[board]?.missing === true)
  return { workspace, board, note, folder, step, events, beginLook, readNow, endLook, lookWhile, registered, everSavedMissing }
}

describe('a look at the registered items while an item\'s folder is replaced or moved (REQ-028, INV-05)', () => {
  const V2 = () => knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: NOTES_UPGRADE })
  const cases = ['during', 'after'] as const

  it.each(cases)('T-U-077 an upgrade whose swap starts after the look began is not taken for a missing folder (the read is answered %s the upgrade)', async answered => {
    const { workspace, board, note, lookWhile, registered, everSavedMissing } = await steppedWorkspace()
    workspace.extensions.put(V2())
    await lookWhile(() => workspace.items.upgradeExtension('notes-fixture'), answered)
    expect((await registered())!.missing).toBeUndefined()
    expect(everSavedMissing()).toBe(false)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.due).toBe('2026-12-01')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ missing: false, readOnly: null })
  })

  it.each(cases)('T-U-077 a revert whose swap starts after the look began is not taken for a missing folder (the read is answered %s the revert)', async answered => {
    const { workspace, board, note, lookWhile, registered, everSavedMissing } = await steppedWorkspace()
    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')
    const [backup] = done(await workspace.items.run(AGENT, 'backups', { item: board })).backups as Array<{ id: string }>
    await lookWhile(async () => done(await workspace.items.run(AGENT, 'revert', { item: board, backup: backup!.id })), answered)
    expect((await registered())!.missing).toBeUndefined()
    expect(everSavedMissing()).toBe(false)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Still here')
  })

  it.each(cases)('T-U-077 Keep in workspace… moving the folder after the look began is not taken for a missing folder (the read is answered %s the move)', async answered => {
    const { workspace, board, note, lookWhile, registered, everSavedMissing } = await steppedWorkspace()
    await lookWhile(async () => done(await workspace.items.keepInWorkspace(board, 'people/northwind')), answered)
    await expect(registered()).resolves.toMatchObject({ path: 'people/northwind', savedIn: 'folder' })
    expect((await registered())!.missing).toBeUndefined()
    expect(everSavedMissing()).toBe(false)
    expect((await listed(workspace)).filter(item => item.name === 'Being replaced').map(item => item.id)).toStrictEqual([board])
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Still here')
  })

  it('T-U-077 the folder found at its new place while Keep in workspace… is still moving it keeps its id: it is not registered a second time', async () => {
    const { workspace, board, note, folder, step, registered } = await steppedWorkspace()
    step.folder = folder
    step.lookedFor = path.join(folder, 'item.yaml')
    const moving = workspace.items.keepInWorkspace(board, 'people/northwind')
    await step.away.opened
    // The host tells of the folder at its new place before the registry names it.
    step.arrive([{ path: workspace.path('people/northwind/item.yaml'), type: 'create' }])
    await step.wasLookedFor.opened
    await newBoard(workspace, 'Made after the look')
    step.goOn.open()
    done(await moving)
    await newBoard(workspace, 'Made at the end')
    await expect(registered()).resolves.toMatchObject({ path: 'people/northwind', savedIn: 'folder' })
    expect((await listed(workspace)).filter(item => item.name === 'Being replaced').map(item => item.id)).toStrictEqual([board])
    await expect(workspace.read('people/northwind/item.yaml')).resolves.toContain(`id: ${board}`)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Still here')
  })

  it('T-U-077 a swap that fails and puts the folder back, read while it was away, leaves the item registered as it was: read-only for the failed upgrade, never missing', async () => {
    const { workspace, board, note, folder, step, lookWhile, registered, everSavedMissing } = await steppedWorkspace()
    step.failSwapInto = folder
    workspace.extensions.put(V2())
    await lookWhile(() => workspace.items.upgradeExtension('notes-fixture'), 'after')
    await expect(registered()).resolves.toMatchObject({ upgradeFailed: { toFormat: 2 } })
    expect((await registered())!.missing).toBeUndefined()
    expect(everSavedMissing()).toBe(false)
    await expect(workspace.items.view(board)).resolves.toMatchObject({ missing: false, readOnly: 'upgrade-failed' })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Still here')
  })

  it('T-U-077 an item deleted after the look began is told as deleted and nothing more: the look says nothing of it', async () => {
    const { workspace, board, events, beginLook, readNow, endLook, registered, everSavedMissing } = await steppedWorkspace()
    await beginLook()
    done(await workspace.items.deleteItem(board))
    await readNow()
    await endLook()
    await expect(registered()).resolves.toBeUndefined()
    expect(everSavedMissing()).toBe(false)
    expect(events.at(-1)).toBe('deleted')
  })

  it('T-U-077 a folder that is gone with nothing replacing or moving it is still marked missing by the look that reads it', async () => {
    const { workspace, board, folder, events, beginLook, readNow, endLook, registered, everSavedMissing } = await steppedWorkspace()
    await beginLook()
    await fsp.rm(folder, { recursive: true })
    await readNow()
    await endLook()
    expect((await registered())!.missing).toBe(true)
    expect(everSavedMissing()).toBe(true)
    expect(events).toContain('changed')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ missing: true })
  })
})
