// An action's write to the extension's own records, cut off part way, goes back through the same
// change journal as a write to a connected file (snapshots.ts): the records connector keeps no
// recovery log of its own. A crash is simulated by doing the steps up to a point and then nothing
// more: no catch, no finish, as when the process ends there.
import { it, expect, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordsConnector } from './recordsConnector.ts'
import { interruptedSourceChanges, recoverInterruptedChange, SourceChange } from '../sources/snapshots.ts'
import { SourceRestoreError } from '../sources/safeWrite.ts'
import * as metadata from '../sources/fileMetadata.ts'
import { sourceText } from '../sources/fileSafety.ts'

const KINDS = { note: { fields: { title: { type: 'text', required: true } } } }
const ITEM = 'itm_0a1b2c'
const say = (key, params) => sourceText({ key: 'sources:records.' + key, params })
const tmp = []
afterEach(() => { vi.restoreAllMocks(); while (tmp.length) rmSync(tmp.pop(), { recursive: true, force: true }) })

function item() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'records-crash-')))
  tmp.push(root)
  const folder = join(root, 'item')
  const records = join(folder, 'records')
  mkdirSync(records, { recursive: true })
  const workspace = { workspaceRoot: root, itemId: ITEM, itemFolder: folder, by: { kind: 'agent', id: 'agent_test', name: 'Test agent' },
    bindings: { note: { entryId: 'records_' + ITEM, path: records, folder: true, tested: true } } }
  const onDisk = () => Object.fromEntries(readdirSync(records).sort().map(name => [name, readFileSync(join(records, name), 'utf8')]))
  return { root, folder, records, workspace, onDisk, connector: () => recordsConnector(folder, KINDS, { now: () => '2026-11-28T09:00:00.000Z' }) }
}
const rec = (id, title) => `---\nkind: note\nid: ${id}\ntitle: ${title}\ncreated: 2026-11-01T00:00:00.000Z\nupdated: 2026-11-01T00:00:00.000Z\n---\n`
// What the action runner does to land the records: each change goes in the change's journal first.
async function landUnfinished(w, plan) {
  const change = new SourceChange(w.workspace)
  await change.probe()
  const prepared = await w.connector().prepare(plan)
  prepared.commit(undefined, change.beforeChild('note'))
  return change
}
async function recover(w) {
  const outcomes = []
  for (const { change } of interruptedSourceChanges(w.root)) outcomes.push(await recoverInterruptedChange({ ...w.workspace, bindings: { ...w.workspace.bindings } }, change))
  return outcomes
}

it('keeps no recovery log of its own: each record goes into the change\'s journal just before it is written', async () => {
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  const change = new SourceChange(w.workspace)
  const prepared = await w.connector().prepare([{ op: 'set', id: 'a', fields: { title: 'Edited' } }, { op: 'add', kind: 'note', id: 'b', fields: { title: 'B' } }])
  const seen = []
  prepared.commit(undefined, (path, before, after) => {
    seen.push(readdirSync(w.folder).sort())
    change.beforeChild('note')(path, before, after)
  })
  expect(seen).toEqual([['records'], ['records']])
  expect(readdirSync(w.folder).sort()).toEqual(['records'])
  expect(interruptedSourceChanges(w.root)).toHaveLength(1)
})

it('puts back every record a crash cut off after they were written: removed, created and changed; untouched ones keep their bytes', async () => {
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  writeFileSync(join(w.records, 'b.md'), rec('b', 'B'))
  writeFileSync(join(w.records, 'd.md'), rec('d', 'Untouched'))
  const before = w.onDisk()
  await landUnfinished(w, [{ op: 'set', id: 'a', fields: { title: 'Edited' } }, { op: 'remove', id: 'b' }, { op: 'add', kind: 'note', id: 'c', fields: { title: 'C' } }])
  expect(Object.keys(w.onDisk())).toEqual(['a.md', 'c.md', 'd.md'])
  const [outcome] = await recover(w)
  expect(outcome).toMatchObject({ putBack: ['note'], leftChanged: [] })
  expect(w.onDisk()).toEqual(before)
  expect(interruptedSourceChanges(w.root)).toEqual([])
})

it('puts back a record that landed and leaves one the crash never reached', async () => {
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  writeFileSync(join(w.records, 'b.md'), rec('b', 'B'))
  const before = w.onDisk()
  const change = new SourceChange(w.workspace)
  await change.probe()
  const prepared = await w.connector().prepare([{ op: 'set', id: 'a', fields: { title: 'New A' } }, { op: 'set', id: 'b', fields: { title: 'New B' } }])
  let calls = 0, crashed
  // The process ends as the second record goes into the journal, before that record is written.
  const ended = new Error('the process ended here')
  expect(() => prepared.commit(undefined, (path, original, after) => {
    change.beforeChild('note')(path, original, after)
    if (++calls === 2) { crashed = { ...w.onDisk() }; throw ended }
  })).toThrow()
  // What the crash left: the first record written, the second not.
  expect(crashed['a.md']).not.toBe(before['a.md'])
  expect(crashed['b.md']).toBe(before['b.md'])
  // Writing the crashed state back stands in for the in-process rollback the crash never ran.
  for (const [name, text] of Object.entries(crashed)) writeFileSync(join(w.records, name), text)
  await recover(w)
  expect(w.onDisk()).toEqual(before)
})

it('leaves a record edited since the crash as it is, and names it', async () => {
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  writeFileSync(join(w.records, 'b.md'), rec('b', 'B'))
  await landUnfinished(w, [{ op: 'set', id: 'a', fields: { title: 'New A' } }, { op: 'set', id: 'b', fields: { title: 'New B' } }])
  writeFileSync(join(w.records, 'b.md'), rec('b', 'Edited by hand'))
  const [outcome] = await recover(w)
  expect(readFileSync(join(w.records, 'a.md'), 'utf8')).toBe(rec('a', 'A'))
  expect(readFileSync(join(w.records, 'b.md'), 'utf8')).toBe(rec('b', 'Edited by hand'))
  expect(outcome.notice).toMatchObject({ files: ['b.md'], putBack: true })
})

it('says some records may have changed, so the change stays for recovery, when what it wrote can\'t be put back', async () => {
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  writeFileSync(join(w.records, 'b.md'), rec('b', 'B'))
  const prepared = await w.connector().prepare([{ op: 'set', id: 'a', fields: { title: 'New A' } }, { op: 'set', id: 'b', fields: { title: 'New B' } }])
  let calls = 0
  let error
  try {
    prepared.commit(undefined, () => {
      if (++calls < 2) return
      // Someone edits the record just written, then the next step fails: it can't be put back.
      writeFileSync(join(w.records, 'a.md'), rec('a', 'Edited in that moment'))
      throw new Error('the journal could not be written')
    })
  } catch (e) { error = e }
  expect(error).toBeInstanceOf(SourceRestoreError)
  expect(error).toMatchObject({ code: 'write-failed', message: say('writeFailedSomeChanged', { reason: 'the journal could not be written' }) })
  expect(readFileSync(join(w.records, 'a.md'), 'utf8')).toBe(rec('a', 'Edited in that moment'))
  expect(readFileSync(join(w.records, 'b.md'), 'utf8')).toBe(rec('b', 'B'))
  expect(existsSync(join(w.folder, '.record-action.pending.json'))).toBe(false)
})

it('through the action runner, a write it couldn\'t put back names the records as left changed and keeps the change for the next start', async () => {
  const { runAction } = await import('../actions/runner.ts')
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  writeFileSync(join(w.records, 'b.md'), rec('b', 'B'))
  const real = w.connector()
  let calls = 0
  // The records connector as the runner gets it, but someone edits a just as b is written and b's
  // step fails: a can't be put back.
  const note = { ...real, prepare: async (steps, opts) => {
    const prepared = await real.prepare(steps, opts)
    return { ...prepared, commit: (beforeSwap, beforeChild) => prepared.commit(beforeSwap, (path, before, after) => {
      beforeChild(path, before, after)
      if (++calls < 2) return
      writeFileSync(join(w.records, 'a.md'), rec('a', 'Edited in that moment'))
      throw new Error('the disk is full')
    }) }
  } }
  const ext = { schema: { id: 'notes', actions: { retitle: { access: 'write', uses: ['note'] } } },
    code: { retitle: () => ({ plan: { note: [{ op: 'set', id: 'a', fields: { title: 'New A' } }, { op: 'set', id: 'b', fields: { title: 'New B' } }] } }) } }
  await expect(runAction(ext, 'retitle', {}, { note }, { workspace: w.workspace })).rejects.toMatchObject({ code: 'write-failed', details: { notPutBack: ['note'] } })
  expect(readFileSync(join(w.records, 'a.md'), 'utf8')).toBe(rec('a', 'Edited in that moment'))
  // The change's journal stays, so the next start settles it and says the record was left changed.
  const [pending] = interruptedSourceChanges(w.root)
  expect(pending).toBeDefined()
  const outcome = await recoverInterruptedChange({ ...w.workspace, bindings: { ...w.workspace.bindings } }, pending.change)
  expect(outcome.notice).toMatchObject({ files: ['a.md'] })
  expect(readFileSync(join(w.records, 'b.md'), 'utf8')).toBe(rec('b', 'B'))
})

// The first record's folder can't be flushed, and the rename that would put it back fails too: the
// new text is on the disk though the step failed.
function swapLandsButFails(w, { forGood }) {
  const flush = metadata.flushFolder, prepare = metadata.preserveMetadataAndFlush
  let flushed = 0, swaps = 0
  vi.spyOn(metadata, 'flushFolder').mockImplementation(path => { if (path === w.records && ++flushed === 1) throw new Error('EIO flush'); flush(path) })
  vi.spyOn(metadata, 'preserveMetadataAndFlush').mockImplementation((file, copy) => {
    if (file.startsWith(w.records) && ++swaps > 1 && (forGood || swaps === 2)) throw new Error('EIO rename')
    return prepare(file, copy)
  })
}
const retitle = (w, note) => import('../actions/runner.ts').then(({ runAction }) => runAction(
  { schema: { id: 'notes', actions: { retitle: { access: 'write', uses: ['note'] } } }, code: { retitle: () => ({ plan: { note: [{ op: 'set', id: 'a', fields: { title: 'New A' } }] } }) } },
  'retitle', {}, { note: note ?? w.connector() }, { workspace: w.workspace }))

it('puts back a record whose swap landed though its step failed, and only then says nothing was changed', async () => {
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  writeFileSync(join(w.records, 'b.md'), rec('b', 'B'))
  const before = w.onDisk()
  swapLandsButFails(w, { forGood: false })
  await expect(retitle(w)).rejects.toMatchObject({ code: 'write-failed', message: expect.stringContaining('Nothing was changed') })
  expect(w.onDisk()).toEqual(before)
  expect(interruptedSourceChanges(w.root)).toEqual([])
})

it('a record whose swap landed and can\'t be put back is never said to be unchanged: its change is kept, and put back at the next start', async () => {
  const w = item()
  writeFileSync(join(w.records, 'a.md'), rec('a', 'A'))
  writeFileSync(join(w.records, 'b.md'), rec('b', 'B'))
  const before = w.onDisk()
  swapLandsButFails(w, { forGood: true })
  const error = await retitle(w).catch(e => e)
  expect(error).toMatchObject({ code: 'write-failed', details: { notPutBack: ['note'] } })
  expect(error.message).not.toContain('Nothing was changed')
  expect(w.onDisk()['a.md']).toContain('New A')
  expect(interruptedSourceChanges(w.root)).toMatchObject([{ item: ITEM, ownRecords: true }])
  vi.restoreAllMocks()
  await recover(w)
  expect(w.onDisk()).toEqual(before)
  expect(interruptedSourceChanges(w.root)).toEqual([])
})

it('one record that can\'t be put back doesn\'t keep the others from going back, and only that one is left for the next start', async () => {
  const w = item()
  for (const id of ['a', 'b', 'c', 'd']) writeFileSync(join(w.records, id + '.md'), rec(id, id))
  const real = w.connector()
  const commitWith = (prepared, beforeChild) => {
    let calls = 0
    return prepared.commit(undefined, (path, before, after) => {
      beforeChild?.(path, before, after)
      if (++calls < 4) return
      // Someone edits the second record written, and the fourth step fails.
      writeFileSync(join(w.records, 'b.md'), rec('b', 'Edited in that moment'))
      throw new Error('the disk failed')
    })
  }
  const plan = [{ op: 'remove', id: 'a' }, ...['b', 'c', 'd'].map(id => ({ op: 'set', id, fields: { title: 'New ' + id } }))]
  const put = { a: rec('a', 'a'), b: rec('b', 'Edited in that moment'), c: rec('c', 'c'), d: rec('d', 'd') }
  const expected = Object.fromEntries(Object.entries(put).map(([id, text]) => [id + '.md', text]))
  // The connector itself, then through the runner and its journal.
  const prepared = await real.prepare(plan)
  expect(() => commitWith(prepared)).toThrow(expect.any(SourceRestoreError))
  expect(w.onDisk()).toEqual(expected)
  writeFileSync(join(w.records, 'b.md'), rec('b', 'b'))
  const note = { ...real, prepare: async (steps, opts) => { const made = await real.prepare(steps, opts); return { ...made, commit: (_, beforeChild) => commitWith(made, beforeChild) } } }
  const { runAction } = await import('../actions/runner.ts')
  await expect(runAction({ schema: { id: 'notes', actions: { go: { access: 'write', uses: ['note'] } } }, code: { go: () => ({ plan: { note: plan } }) } }, 'go', {}, { note }, { workspace: w.workspace }))
    .rejects.toMatchObject({ code: 'write-failed', details: { notPutBack: ['note'] } })
  expect(w.onDisk()).toEqual(expected)
  // A later edit to a record that went back is nobody's leftover.
  writeFileSync(join(w.records, 'c.md'), rec('c', 'A later edit'))
  const [outcome] = await recover(w)
  expect(outcome.notice).toMatchObject({ files: ['b.md'] })
  expect(readFileSync(join(w.records, 'c.md'), 'utf8')).toBe(rec('c', 'A later edit'))
})

it('puts back every record it changed though another was edited since', async () => {
  const w = item()
  for (const id of ['a', 'b', 'c']) writeFileSync(join(w.records, id + '.md'), rec(id, id))
  const real = w.connector()
  // The write lands; an outside edit to a record it never touched fails the check of what landed.
  const note = { ...real, prepare: async (steps, opts) => { const made = await real.prepare(steps, opts); return { ...made, commit: (...hooks) => { const done = made.commit(...hooks); writeFileSync(join(w.records, 'c.md'), rec('c', 'Edited')); return done } } } }
  await expect(retitle(w, note)).rejects.toMatchObject({ code: 'check-failed', details: { putBack: ['note'], notPutBack: [] } })
  expect(w.onDisk()).toEqual({ 'a.md': rec('a', 'a'), 'b.md': rec('b', 'b'), 'c.md': rec('c', 'Edited') })
  expect(interruptedSourceChanges(w.root)).toEqual([])
})

it('a record someone else put back as it was, as a step failed, leaves nothing to say; the folder is flushed once records went back', async () => {
  const w = item()
  for (const id of ['a', 'b']) writeFileSync(join(w.records, id + '.md'), rec(id, id))
  const before = w.onDisk()
  const prepared = await w.connector().prepare([{ op: 'set', id: 'a', fields: { title: 'New' } }, { op: 'add', kind: 'note', id: 'c', fields: { title: 'C' } }, { op: 'set', id: 'b', fields: { title: 'New' } }])
  let calls = 0
  const failed = () => prepared.commit(undefined, () => {
    if (++calls < 3) return
    writeFileSync(join(w.records, 'a.md'), before['a.md'])
    throw new Error('the disk failed')
  })
  const flushed = []
  const sync = metadata.syncPath
  vi.spyOn(metadata, 'syncPath').mockImplementation(path => { if (path === w.records) flushed.push(readdirSync(path).sort()); sync(path) })
  expect(failed).toThrow(expect.objectContaining({ code: 'write-failed', message: say('writeFailedNothingChanged', { reason: 'the disk failed' }) }))
  expect(w.onDisk()).toEqual(before)
  expect(flushed.at(-1)).toEqual(['a.md', 'b.md'])
})

it('in an item with no records folder yet, a first record that can\'t be recorded leaves nothing, and says so', async () => {
  const w = item()
  rmSync(w.records, { recursive: true })
  const prepared = await w.connector().prepare([{ op: 'add', kind: 'note', id: 'a', fields: { title: 'A' } }])
  let error
  try { prepared.commit(undefined, () => { throw new Error('the journal failed') }) } catch (e) { error = e }
  expect(error).not.toBeInstanceOf(SourceRestoreError)
  expect(error.message).toBe(say('writeFailedNothingChanged', { reason: 'the journal failed' }))
  expect(existsSync(w.records)).toBe(false)
})
