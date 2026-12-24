// Test Plan: extension-sources §4.6.1
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
import { readOnce } from './fileSafety'
import { swapEnded, swapStarted } from './parsedSources'
import { SourceRegistry } from './registry'
import { announceSourceWrite, watchSources } from './watchSources'

const logged = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: logged.warn, error: vi.fn() } }))
// A file that disappears between the watcher's existence check and its stat.
const vanishing = vi.hoisted(() => ({ path: '' }))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const statSync = ((path: string, ...rest: unknown[]) => {
    // Only the watcher's own stat, called straight from watchSources.ts.
    if (path === vanishing.path && /watchSources\.ts/.test(new Error().stack?.split('\n')[2] ?? '')) { vanishing.path = ''; throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }) }
    return (fs.statSync as (...args: unknown[]) => unknown)(path, ...rest)
  }) as typeof fs.statSync
  return { ...fs, default: { ...fs, statSync }, statSync }
})

// What the watcher does, seen from outside: each look it takes at a source (one per debounced
// change), each time it holds off because a write is mid-swap, and each chokidar watcher once ready.
// A test that expects no notice waits for the look that would have given one, not for a time.
const seen = vi.hoisted(() => ({ looks: [] as { path: string; fp?: string }[], heldOff: 0, ready: 0, raw: new Set<string>(), observe: (path: string): { fp: string } => { throw new Error(path) } }))
vi.mock('./folderObservation', async importOriginal => {
  const actual = await importOriginal<typeof import('./folderObservation')>()
  seen.observe = actual.observeShownSource
  const observeShownSource = (path: string) => {
    try { const result = actual.observeShownSource(path); seen.looks.push({ path, fp: result.fp }); return result } catch (error) { seen.looks.push({ path }); throw error }
  }
  return { ...actual, observeShownSource }
})
vi.mock('./parsedSources', async importOriginal => {
  const actual = await importOriginal<typeof import('./parsedSources')>()
  return { ...actual, swapping: (path: string) => { const held = actual.swapping(path); if (held) seen.heldOff++; return held } }
})
vi.mock('chokidar', async importOriginal => {
  const actual = await importOriginal<typeof import('chokidar')>()
  const watch = ((...args: Parameters<typeof actual.watch>) => actual.watch(...args).once('ready', () => { seen.ready++ })
    .on('raw', (_event, name) => { seen.raw.add(String(name)) })) as typeof actual.watch
  return { ...actual, default: { ...actual, watch }, watch }
})
/** Once the watcher has looked at `path` as it is now (after look number `from`), and any notice
 *  that look gave has been given: an outside notice follows the look by a few promise steps. */
async function lookedAt(path: string, from: number) {
  const now = seen.observe(path).fp
  await vi.waitFor(() => expect(seen.looks.slice(from)).toContainEqual({ path, fp: now }), { timeout: 5000 })
  await new Promise(resolve => setImmediate(resolve))
}

/** Once the system tells the watcher about changes in `folder`. macOS starts a folder's event
 *  stream a little after chokidar says it is ready, and while other processes change many files (a
 *  full unit run) a change made in that gap is never reported at all, so a test whose first change
 *  is a single write would wait for a notice that can't come. A probe file beside the source, which
 *  the watcher ignores, is written again until the watcher has heard it: from then on nothing is lost. */
async function heard(folder: string) {
  const probe = join(folder, 'watch-started.probe')
  let writes = 0
  await vi.waitFor(() => {
    writeFileSync(probe, String(writes++))
    expect(seen.raw).toContain(basename(probe))
  }, { timeout: 5000, interval: 50 })
}

// Each wait ends as soon as its condition holds; the ceiling only matters on a loaded machine.
const roots: string[] = []
const active: ReturnType<typeof watchSources>[] = []
afterEach(async () => {
  logged.warn.mockClear(); vanishing.path = ''
  seen.looks.length = 0; seen.heldOff = 0; seen.ready = 0; seen.raw.clear()
  for (const watch of active.splice(0)) await watch.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

test('T-U-080 handles save-by-rename and a burst outside the workspace, and publishes one own-write event', async () => {
  const external = realpathSync(mkdtempSync(join(tmpdir(), 'outside-source-')))
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'watch-workspace-')))
  roots.push(external, root)
  const path = join(external, 'people.csv')
  writeFileSync(path, 'original')
  const registry = new SourceRegistry(root)
  registry.connect(path, { extensionId: 'people', itemId: 'item', sourceId: 'people' })
  const changed = vi.fn()
  const watch = watchSources(registry, changed)
  active.push(watch)
  await watch.sync(new Set([path]))
  await heard(external)
  writeFileSync(path, 'outside')
  writeFileSync(path + '.swap', 'final')
  renameSync(path + '.swap', path)
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1), { timeout: 5000 })
  expect(changed.mock.calls[0][1]).toBe('outside')
  const looks = seen.looks.length
  writeFileSync(path, 'inside')
  announceSourceWrite(readOnce(path))
  // The watcher hears this write too: it sees its own write, not an outside one.
  await lookedAt(path, looks)
  expect(changed.mock.calls.map(c => c[1])).toStrictEqual(['outside', 'app'])
})

test('T-U-081 reads the bytes saved while closed without an outside notice and reports removal separately', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'source-reopen-')))
  roots.push(root)
  const path = join(root, 'file.csv'), lock = join(root, '.~lock.file.csv#')
  writeFileSync(path, 'first')
  const registry = new SourceRegistry(root)
  registry.connect(path, { extensionId: 'people', itemId: 'item', sourceId: 'people' })
  writeFileSync(path, 'saved while closed')
  const changed = vi.fn()
  const watch = watchSources(new SourceRegistry(root), changed)
  active.push(watch)
  await watch.sync(new Set([path]))
  await heard(root)
  // A lock file makes the watcher look at the file: the bytes saved while closed are what it
  // already read, so the lock is the only news.
  writeFileSync(lock, '')
  await vi.waitFor(() => expect(changed.mock.calls.map(c => c[1])).toStrictEqual(['status']), { timeout: 5000 })
  rmSync(path)
  await vi.waitFor(() => expect(changed.mock.calls.map(c => c[1])).toStrictEqual(['status', 'missing']), { timeout: 5000 })
})

test('reports lock-file and permission changes without treating either as an outside edit', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'source-status-')))
  roots.push(root)
  const path=join(root,'contacts.xlsx'), lock=join(root,'~$contacts.xlsx')
  writeFileSync(path,'file')
  const registry=new SourceRegistry(root)
  registry.connect(path,{extensionId:'crm',itemId:'item',sourceId:'contacts'})
  const changed=vi.fn()
  const watch=watchSources(registry,changed)
  active.push(watch)
  await watch.sync(new Set([path]))
  await heard(root)
  writeFileSync(lock,'Office')
  await vi.waitFor(()=>expect(changed.mock.calls.map(c=>c[1])).toStrictEqual(['status']), { timeout: 5000 })
  rmSync(lock)
  await vi.waitFor(()=>expect(changed.mock.calls.map(c=>c[1])).toStrictEqual(['status','status']), { timeout: 5000 })
  chmodSync(path,0o444)
  await vi.waitFor(()=>expect(changed.mock.calls.map(c=>c[1])).toStrictEqual(['status','status','status']), { timeout: 5000 })
})

test('T-U-083 hand edits to a records file and a direct Markdown note use the same outside-change notice', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'watched-records-')))
  roots.push(root)
  const folder = join(root, 'notes')
  mkdirSync(folder)
  mkdirSync(join(folder,'archive'))
  const file = join(root, 'people.json')
  const note = join(folder, 'a.md')
  writeFileSync(note,'---\nid: a\n---\nFirst')
  writeFileSync(file,'[{"id":"a"}]')
  const changed = vi.fn()
  const registry = new SourceRegistry(root)
  for (const [path,sourceId] of [[folder,'notes'],[file,'people']]) registry.connect(path,{extensionId:'example',itemId:'item',sourceId})
  const watch = watchSources(registry, changed)
  active.push(watch)
  await watch.sync(new Set([file,folder]))
  await heard(root)
  const looks = seen.looks.length
  writeFileSync(join(folder,'archive','unrelated.md'),'Outside the list')
  writeFileSync(join(folder,'other.txt'),'Outside the list')
  // The records file's edit comes after them: by its notice, the folder would have been looked at.
  writeFileSync(file,'[{"id":"a"},{"id":"b"}]')
  await vi.waitFor(()=>expect(changed.mock.calls.map(([e,origin])=>[e.path,origin])).toStrictEqual([[file,'outside']]),{timeout:5000})
  expect(seen.looks.slice(looks).filter(look => look.path === folder)).toStrictEqual([])
  writeFileSync(note+'.swap','---\nid: a\n---\nChanged')
  renameSync(note+'.swap',note)
  await vi.waitFor(()=>expect(changed.mock.calls.map(([e,origin])=>[e.path,origin])).toStrictEqual([[file,'outside'],[folder,'outside']]),{timeout:5000})
})

function connected(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  roots.push(root)
  const path = join(root, 'people.csv')
  writeFileSync(path, 'id,name\n1,Ann\n')
  const registry = new SourceRegistry(root)
  registry.connect(path, { extensionId: 'people', itemId: 'item', sourceId: 'people' })
  return { root, path, registry }
}

test('an own write that one workspace fails to record still reaches every other workspace, and the writer is not told it failed', async () => {
  const first = connected('own-write-first-')
  const otherRoot = realpathSync(mkdtempSync(join(tmpdir(), 'own-write-second-')))
  roots.push(otherRoot)
  const second = new SourceRegistry(otherRoot)
  second.connect(first.path, { extensionId: 'people', itemId: 'other', sourceId: 'people' })
  vi.spyOn(first.registry, 'observe').mockImplementation(() => { throw new Error('disk full') })
  const failing = vi.fn(), listening = vi.fn()
  for (const [registry, changed] of [[first.registry, failing], [second, listening]] as const) {
    const watch = watchSources(registry, changed)
    active.push(watch)
    await watch.sync(new Set([first.path]))
  }
  writeFileSync(first.path, 'id,name\n1,Ann\n2,Bo\n')
  expect(() => announceSourceWrite(readOnce(first.path))).not.toThrow()
  expect(failing).not.toHaveBeenCalled()
  expect(listening).toHaveBeenCalledWith(expect.objectContaining({ path: first.path }), 'app')
  expect(logged.warn).toHaveBeenCalledWith(expect.stringContaining('disk full'))
})

test('a notice that throws is logged, and the next outside edit is still noticed', async () => {
  const { path, registry } = connected('throwing-notice-')
  const changed = vi.fn().mockImplementationOnce(() => { throw new Error('panel gone') })
  const watch = watchSources(registry, changed)
  active.push(watch)
  await watch.sync(new Set([path]))
  await heard(dirname(path))
  writeFileSync(path, 'id,name\n1,Ann\n2,Bo\n')
  await vi.waitFor(() => expect(logged.warn).toHaveBeenCalledWith(expect.stringContaining('panel gone')), { timeout: 5000 })
  writeFileSync(path, 'id,name\n1,Ann\n2,Bo\n3,Cy\n')
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2), { timeout: 5000 })
  expect(changed.mock.calls.map(call => call[1])).toStrictEqual(['outside', 'outside'])
})

test('recording an outside edit that fails is logged, and the watcher keeps going', async () => {
  const { path, registry } = connected('failing-observe-')
  const changed = vi.fn()
  const watch = watchSources(registry, changed)
  active.push(watch)
  await watch.sync(new Set([path]))
  await heard(dirname(path))
  const observe = vi.spyOn(registry, 'observe').mockImplementationOnce(() => { throw new Error('registry locked') })
  writeFileSync(path, 'id,name\n1,Ann\n2,Bo\n')
  await vi.waitFor(() => expect(logged.warn).toHaveBeenCalledWith(expect.stringContaining('registry locked')), { timeout: 5000 })
  writeFileSync(path, 'id,name\n1,Ann\n2,Bo\n3,Cy\n')
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ path }), 'outside'), { timeout: 5000 })
  expect(observe).toHaveBeenCalledTimes(2)
})

test('a source that vanishes while the watcher starts does not fail the sync, and is watched once it is back', async () => {
  const { path, registry } = connected('vanishing-source-')
  const changed = vi.fn()
  const watch = watchSources(registry, changed)
  active.push(watch)
  vanishing.path = path
  await expect(watch.sync(new Set([path]))).resolves.toBeUndefined()
  await heard(dirname(path))
  writeFileSync(path, 'id,name\n1,Ann\n2,Bo\n')
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ path }), 'outside'), { timeout: 5000 })
})

test('notices an outside edit and a lock file that arrive while the source is still being read at the start', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'source-first-look-')))
  roots.push(root)
  const path = join(root, 'people.csv'), lock = join(root, '.~lock.people.csv#')
  writeFileSync(path, 'first')
  const registry = new SourceRegistry(root)
  registry.connect(path, { extensionId: 'people', itemId: 'item', sourceId: 'people' })
  const changed = vi.fn()
  // The first read is slow, as a large file's is: what it read is what the item showed.
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  const watch = watchSources(registry, changed, async () => {
    const content = readOnce(path).fp
    if (calls++ === 0) await held
    return content
  })
  active.push(watch)
  const ready = watch.sync(new Set([path]))
  // The watcher has started listening while the first read is still under way.
  await vi.waitFor(() => expect(seen.ready).toBe(1), { timeout: 5000 })
  await heard(root)
  expect(calls).toBe(1)
  writeFileSync(lock, '')
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.anything(), 'status'), { timeout: 5000 })
  writeFileSync(path, 'edited outside')
  release()
  await ready
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.anything(), 'outside'), { timeout: 5000 })
})

test('waits while a write swaps the source off the main thread, then hears it as its own write', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'watch-swapping-')))
  roots.push(root)
  const path = join(root, 'people.csv')
  writeFileSync(path, 'original')
  const registry = new SourceRegistry(root)
  registry.connect(path, { extensionId: 'people', itemId: 'item', sourceId: 'people' })
  const changed = vi.fn()
  const watch = watchSources(registry, changed)
  active.push(watch)
  await watch.sync(new Set([path]))
  await heard(root)
  swapStarted(path)
  writeFileSync(path, 'written by the worker')
  await vi.waitFor(() => expect(seen.heldOff).toBeGreaterThan(0), { timeout: 5000 })
  await new Promise(resolve => setImmediate(resolve))
  expect(changed).not.toHaveBeenCalled()
  // The write says how it ended (runner.ts announces the swap), and only then is it looked at.
  const looks = seen.looks.length
  swapEnded(path)
  announceSourceWrite(readOnce(path))
  await lookedAt(path, looks)
  expect(changed.mock.calls.map(c => c[1])).toStrictEqual(['app'])
})
