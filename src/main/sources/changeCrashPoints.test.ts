// The shared change journal, with the app killed at every step of it: an action over a connected
// file, a Markdown folder and own records, and that action's Undo. At each call that changes the
// disk, the workspace is kept as a kill there would leave it (second names included), and every
// one of them is then started again: each file must be as it was before or as it was after, all of
// them together, nothing left beside them, and every file writable. Then the same with a step that
// fails in the running app, once or from then on, before or after it took effect: what stays
// changed is always said, and kept for the next start.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { runAction } from '../actions/runner'
import { recordsConnector } from '../extensionData/recordsConnector'
import { csvConnector } from './engines/csv/csvConnector'
import { markdownFolder } from './engines/markdownFolder/markdownFolder'
import { discardUnfinishedSourceCopies, removeLeftoverCopies } from './safeWrite'
import { interruptedSourceChanges, recoverInterruptedChange, restoreFilesAfterServerFailure, undoSourceChange, type SourceActionWorkspace } from './snapshots'

const kill = vi.hoisted(() => ({ at: undefined as ((step: string) => void) | undefined, before: undefined as ((step: string) => void) | undefined }))
vi.mock('node:fs', async load => {
  const real = await load<typeof import('node:fs')>()
  const after = <T extends (...args: never[]) => unknown>(name: string, call: T) => ((...args: Parameters<T>) => {
    kill.before?.(name)
    const result = call(...args)
    kill.at?.(name)
    return result
  }) as T
  const writeFileSync = ((path: string | number, data: string | Buffer, options?: unknown) => {
    kill.before?.('write')
    // A kill part way through a write leaves the first half of it.
    if (kill.at && typeof path === 'string') {
      real.writeFileSync(path, data.slice(0, data.length >> 1), options as never)
      kill.at('half write')
      real.writeFileSync(path, data, { ...(options as object), flag: 'w' })
    } else real.writeFileSync(path, data, options as never)
    kill.at?.('write')
  }) as typeof real.writeFileSync
  const changed = { ...real, writeFileSync, renameSync: after('rename', real.renameSync), linkSync: after('link', real.linkSync),
    unlinkSync: after('unlink', real.unlinkSync), rmSync: after('remove', real.rmSync) }
  return { ...changed, default: changed }
})
vi.mock('./fileMetadata', async load => ({ ...await load<typeof import('./fileMetadata')>(), macTrashDirectory: (folder: string) => join(folder, '..', 'bin') }))

let base: string, root: string, points: Array<{ step: string; saved: string }>
const real = await vi.importActual<typeof import('node:fs')>('node:fs')
const ITEM = 'itm_0a1b2c'
const KINDS = { note: { fields: { title: { type: 'text' as const, meaning: 'Its title', required: false } } } }
const rec = (id: string, title: string) => `---\nkind: note\nid: ${id}\ntitle: ${title}\n---\n`
const at = (...parts: string[]) => join(root, ...parts)
const seed = () => {
  for (const folder of ['notes', 'bin', 'item/records']) mkdirSync(at(folder), { recursive: true, mode: 0o700 })
  writeFileSync(at('people.csv'), 'Id,Name\r\na,Ann\r\n')
  writeFileSync(at('notes', 'kept.md'), '---\nid: kept\nname: Kept\n---\nBody\n')
  writeFileSync(at('notes', 'gone.md'), '---\nid: gone\nname: Gone\n---\nBody\n')
  for (const id of ['edited', 'removed', 'still']) writeFileSync(at('item', 'records', id + '.md'), rec(id, id))
}
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'crash-points-')))
  root = join(base, 'workspace')
  mkdirSync(root)
  points = []
  seed()
  // Keep the Linux Trash on the same volume and inside each crash snapshot.
  if (process.platform === 'linux') {
    vi.stubEnv('XDG_DATA_HOME', at('bin'))
    vi.stubEnv('XDG_CURRENT_DESKTOP', 'Test Desktop')
  }
})
afterEach(() => {
  kill.at = kill.before = undefined
  vi.unstubAllEnvs()
  discardUnfinishedSourceCopies()
  rmSync(base, { recursive: true, force: true })
})

const workspace = (): SourceActionWorkspace => ({ workspaceRoot: root, itemId: ITEM, itemFolder: at('item'), by: { kind: 'user', through: 'crm' }, bindings: {
  people: { entryId: 'reg_people', path: at('people.csv'), tested: true },
  notes: { entryId: 'reg_notes', path: at('notes'), folder: true, tested: true },
  note: { entryId: 'records_' + ITEM, path: at('item', 'records'), folder: true, tested: true },
} })
const sources = () => ({
  people: csvConnector(at('people.csv'), { format: 'csv', headerRow: 1, identifier: 'id', fields: { id: { column: 'Id', type: 'text' }, name: { column: 'Name', type: 'text' } } }),
  notes: markdownFolder(at('notes'), { identifier: 'id', fields: { id: { type: 'text' }, name: { type: 'text' } } }),
  note: recordsConnector(at('item'), KINDS, { now: () => '2026-11-28T09:00:00.000Z' }),
})
const PLAN = {
  people: [{ op: 'set', id: 'a', fields: { name: 'Anna' } }, { op: 'add', fields: { id: 'b', name: 'Bob' } }],
  notes: [{ op: 'set', id: 'kept', fields: { name: 'Kept on' } }, { op: 'add', fields: { id: 'new', name: 'New' } }, { op: 'remove', id: 'gone' }],
  note: [{ op: 'set', id: 'edited', fields: { title: 'Edited' } }, { op: 'remove', id: 'removed' }, { op: 'add', id: 'added', kind: 'note', fields: { title: 'Added' } }],
}
const act = () => runAction({ schema: { id: 'crm', actions: { go: { access: 'write', uses: Object.keys(PLAN) } } }, code: { go: () => ({ plan: PLAN }) } } as never,
  'go', {}, sources() as never, { workspace: workspace() })

/** The user's own files, by path: nothing of CoOperate's, so a copy left beside one shows. */
function files(folder = root): Record<string, string> {
  return Object.fromEntries(readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name), name = relative(root, path)
    if (name === PROJECT_DIR || name === 'bin' || name === join('item', '.history')) return []
    return entry.isDirectory() ? Object.entries(files(path)) : [[name, readFileSync(path, 'utf8')]]
  }))
}
/** Runs `work`, keeping the workspace as a kill at each of its steps would leave it. */
async function killedAtEachStep(work: () => Promise<unknown>) {
  kill.at = step => {
    const saved = join(base, points.length + '.tar')
    points.push({ step, saved })
    execFileSync('tar', ['-cf', saved, '-C', root, '.'])
  }
  try { return await work() } finally { kill.at = undefined }
}
function backTo(saved: string) {
  // The process that was killed knows none of its copies any more.
  discardUnfinishedSourceCopies()
  real.rmSync(root, { recursive: true, force: true })
  real.mkdirSync(root)
  execFileSync('tar', ['-xf', saved, '-C', root])
}
/** What the next start does (workspaceSources.ts): the copies left go, then each change is settled. */
async function start() {
  for (const path of [at('people.csv'), at('notes'), at('item', 'records')]) removeLeftoverCopies(path)
  const outcomes = []
  for (const { change } of interruptedSourceChanges(root)) outcomes.push(await recoverInterruptedChange(workspace(), change))
  expect(interruptedSourceChanges(root)).toEqual([])
  return outcomes
}
function expectClean(outcomes: Awaited<ReturnType<typeof start>>) {
  expect(outcomes.flatMap(outcome => outcome?.notice ?? [])).toEqual([])
  for (const name of Object.keys(files())) expect([name, lstatSync(at(name)).nlink]).toEqual([name, 1])
}

const hasDesktopTrash = process.platform === 'darwin' || process.platform === 'linux'

it.runIf(hasDesktopTrash)('a kill at any step of an action leaves all of it or none of it after the next start, with nothing beside the files', async () => {
  const before = files()
  const { change } = await killedAtEachStep(act) as { change: string }
  const after = files()
  expect(Object.keys(after).sort()).toEqual(['item/records/added.md', 'item/records/edited.md', 'item/records/still.md', 'notes/kept.md', 'notes/new.md', 'people.csv'])
  expect(points.length).toBeGreaterThan(40)
  expect(new Set(points.map(point => point.step))).toEqual(new Set(['half write', 'write', 'rename', 'link', 'unlink', 'remove']))
  const landed: boolean[] = []
  for (const [n, { step, saved }] of points.entries()) {
    backTo(saved)
    expectClean(await start())
    const now = files()
    landed.push(now['people.csv'] === after['people.csv'])
    expect([n, step, now]).toEqual([n, step, landed[n] ? after : before])
    // The next action on the same files works, and a finished change can still be undone.
    if (landed[n]) await undoSourceChange(workspace(), change)
    expect([n, files()]).toEqual([n, before])
    if (n % 10 === 0) { await act(); expect(files()).toEqual(after) }
  }
  // Put back until the change is complete, kept from there on.
  expect(landed.indexOf(true)).toBeGreaterThan(0)
  expect(landed.slice(landed.indexOf(true))).not.toContain(false)
}, 300_000)

it.runIf(hasDesktopTrash)('a kill at any step of an Undo is finished at the next start, or never began', async () => {
  const before = files()
  const { change } = await act() as { change: string }
  const after = files()
  await killedAtEachStep(() => undoSourceChange(workspace(), change))
  expect(files()).toEqual(before)
  const undone: boolean[] = []
  for (const [n, { step, saved }] of points.entries()) {
    backTo(saved)
    const [outcome] = await start()
    expectClean([outcome])
    const now = files()
    undone.push(now['people.csv'] === before['people.csv'])
    expect([n, step, now]).toEqual([n, step, undone[n] ? before : after])
    if (undone[n]) await expect(undoSourceChange(workspace(), change)).rejects.toMatchObject({ code: 'expired' })
    else await undoSourceChange(workspace(), change)
    expect([n, files()]).toEqual([n, before])
  }
  expect(undone).toContain(false)
  expect(undone).toContain(true)
}, 300_000)

it.runIf(hasDesktopTrash)('a kill while files go back after a server refused is finished at the next start, own records left as they are', async () => {
  const before = files()
  const { change } = await act() as { change: string }
  const after = files()
  await killedAtEachStep(() => restoreFilesAfterServerFailure(workspace(), change))
  const back = files()
  const record = (name: string) => name.startsWith('item')
  expect(back).toEqual(Object.fromEntries([...Object.entries(before).filter(([name]) => !record(name)), ...Object.entries(after).filter(([name]) => record(name))]))
  for (const [n, { step, saved }] of points.entries()) {
    backTo(saved)
    expectClean(await start())
    const now = files()
    expect([n, step, now]).toEqual([n, step, now['people.csv'] === back['people.csv'] ? back : after])
    // What remains of the change can still be undone.
    await undoSourceChange(workspace(), change)
    expect([n, files()]).toEqual([n, before])
  }
}, 300_000)

// Which step fails, whether it took effect before it failed, and whether the disk stays that way.
const FAULTS = ([['before', 1], ['before', 2], ['before', Infinity], ['after', 1], ['after', 2], ['after', Infinity]] as const)
it.runIf(hasDesktopTrash).each(FAULTS)('a step that fails %s it took effect, %d time(s) in a row: what stays changed is said and kept, and goes back at the next start', async (when, times) => {
  const before = files()
  const pristine = join(base, 'pristine.tar')
  execFileSync('tar', ['-cf', pristine, '-C', root, '.'])
  let steps = 0, left = 0, finished = 0, keptWhole = 0
  for (let failing = 0; ; failing++) {
    backTo(pristine)
    let step = 0
    kill[when === 'before' ? 'before' : 'at'] = name => {
      if (name === 'half write' || step++ < failing || step > failing + times) return
      throw Object.assign(new Error('the disk failed'), { code: 'EIO' })
    }
    const result = await act().catch(error => error as Error & { details?: { notPutBack?: string[] } })
    kill.at = kill.before = undefined
    if (step <= failing) break
    steps = failing
    const now = files()
    if (result instanceof Error) {
      // Nothing is said to be back, or never changed, that isn't.
      const said = result.details?.notPutBack ?? []
      const still = { people: now['people.csv'] !== before['people.csv'], notes: Object.keys({ ...now, ...before }).some(name => name.startsWith('notes/') && !name.startsWith('notes/.') && now[name] !== before[name]),
        note: Object.keys({ ...now, ...before }).some(name => name.startsWith('item/') && !name.startsWith('item/records/.') && now[name] !== before[name]) }
      expect([failing, Object.entries(still).filter(([, changed]) => changed).map(([name]) => name).filter(name => !said.includes(name))]).toEqual([failing, []])
      if (said.length) left++
    } else finished++
    // The next start: the disk well again.
    discardUnfinishedSourceCopies()
    expectClean(await start())
    const journals = at(PROJECT_DIR, 'sources', 'changes')
    const [whole] = (existsSync(journals) ? readdirSync(journals) : []).filter(name => name.endsWith('.json') && JSON.parse(readFileSync(join(journals, name), 'utf8')).state === 'complete')
    // Only a change that landed whole is kept: the action's own, or one the disk gave no way to take back.
    if (whole) {
      if (result instanceof Error) { expect(result.details?.notPutBack).toHaveLength(3); keptWhole++ }
      expect([failing, files()['people.csv']]).not.toEqual([failing, before['people.csv']])
      await undoSourceChange(workspace(), whole.slice(0, -'.json'.length))
    } else expect(result).toBeInstanceOf(Error)
    expect([failing, files()]).toEqual([failing, before])
  }
  expect(keptWhole).toBeLessThanOrEqual(times === Infinity ? 2 : 1)
  expect(steps).toBeGreaterThan(40)
  expect(finished).toBeLessThan(15)
  expect(left).toBeGreaterThan(times === Infinity ? 5 : -1)
}, 300_000)
