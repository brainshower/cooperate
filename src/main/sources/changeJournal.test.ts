// What the change journal (snapshots.ts) refuses, keeps and puts back: journals and saved copies that
// were edited or lost, a failed action settled file by file, and an Undo that can't be taken back.
// Kills at every step are in changeCrashPoints.test.ts; the everyday cases in interruptedWrites.test.ts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { readHistory } from '../extensionData/history'
import { localItemFs } from '../extensionData/itemFs'
import { fingerprintOf, readOnce } from './fileSafety'
import { discardSourceCopy, placeNew, swapper, tempBeside } from './safeWrite'
import { hasKeptChange, interruptedSourceChanges, recoverInterruptedChange, SourceChange, undoSourceChange, type SourceActionWorkspace } from './snapshots'

let root: string, w: SourceActionWorkspace
const ITEM = 'itm_012345', RECORDS = 'records_' + ITEM
const at = (...parts: string[]) => join(root, ...parts)
const text = (...parts: string[]) => readFileSync(at(...parts), 'utf8')
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'change-journal-')))
  for (const folder of ['notes', 'item/records']) mkdirSync(at(folder), { recursive: true })
  for (const name of ['a.csv', 'b.csv', 'c.csv']) writeFileSync(at(name), name + ' before')
  for (const name of ['x.md', 'y.md']) writeFileSync(at('item', 'records', name), name + ' before')
  writeFileSync(at('notes', 'n.md'), 'n before')
  w = { workspaceRoot: root, itemFolder: at('item'), itemId: ITEM, by: { kind: 'user', through: 'crm' }, bindings: {
    ...Object.fromEntries(['a', 'b', 'c'].map(id => [id, { entryId: 'reg_' + id, path: at(id + '.csv'), tested: true }])),
    notes: { entryId: 'reg_notes', path: at('notes'), folder: true, tested: true },
    note: { entryId: RECORDS, path: at('item', 'records'), folder: true, tested: true },
  } }
})
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })
const changes = () => at(PROJECT_DIR, 'sources', 'changes')
const journalOf = (change: string) => join(changes(), change + '.json')
const read = (change: string) => JSON.parse(readFileSync(journalOf(change), 'utf8'))
const blobs = (entry: string) => existsSync(at(PROJECT_DIR, 'sources', 'snapshots', entry)) ? readdirSync(at(PROJECT_DIR, 'sources', 'snapshots', entry)) : []
const history = async () => (await readHistory(localItemFs(), w.itemFolder)).entries
const lock = (path: string, on = true) => { const file = join(path, '..', '~$' + path.split('/').at(-1)); if (on) writeFileSync(file, ''); else rmSync(file) }

/** Writes one file of a source as an engine does, recorded first. */
function put(change: SourceChange, source: string, after: string | null, child?: string) {
  const path = child ? join(w.bindings[source].path, child) : w.bindings[source].path
  const before = existsSync(path) ? readOnce(path) : null
  if (after === null) {
    change.beforeChild(source)(path, before, null)
    rmSync(path)
    return
  }
  const bytes = Buffer.from(after), tmp = tempBeside(path)
  try {
    writeFileSync(tmp, bytes)
    if (!before) { change.beforeChild(source)(path, null, fingerprintOf(bytes)); placeNew(tmp, path) }
    else swapper(path, tmp, before.fp, bytes).commit(child ? change.beforeChild(source) : change.beforeSwap(source))
  } finally { discardSourceCopy(tmp) }
}
async function changed(puts: Array<[string, string | null, string?]>) {
  const change = new SourceChange(w)
  await change.probe()
  for (const [source, after, child] of puts) put(change, source, after, child)
  return change
}
const finished = async (puts: Parameters<typeof changed>[0]) => (await changed(puts)).finish()
const recoverAll = async (workspace = w) => Promise.all(interruptedSourceChanges(root).map(({ change }) => recoverInterruptedChange(workspace, change)))

describe('a journal or saved copy that was edited or lost', () => {
  const edits: Array<[string, (j: Record<string, unknown> & { files: Array<Record<string, unknown>> }) => unknown]> = [
    ['another item\'s', j => ({ ...j, item: 'itm_other' })],
    ['another change\'s', j => ({ ...j, change: 'ch_00000000000000ff' })],
    ['a state of its own', j => ({ ...j, state: 'undone' })],
    ['not a journal', () => null],
    ['no files', j => ({ ...j, files: [] })],
    ['files not a list', j => ({ ...j, files: {} })],
    ['no file', j => ({ ...j, files: [...j.files, null] })],
    ...([
      ['a name with a folder in it', { child: '../n.md' }], ['a name with a backslash', { child: '..\\n.md' }], ['a name with a zero', { child: 'n\0.md' }], ['the folder itself', { child: '.' }], ['its parent', { child: '..' }], ['no name', { child: '' }], ['a name that is no text', { child: 1 }],
      ['an entry that is a path', { entry: '../reg_notes' }], ['an entry too long', { entry: 'x'.repeat(129) }], ['an entry ending in a break', { entry: 'reg_notes\n' }],
      ['a sequence of 0', { sequence: 0 }], ['a sequence that is no whole number', { sequence: 1.5 }],
      ['a fingerprint too short', { before: 'ab' }], ['a fingerprint too long', { after: 'a'.repeat(65) }], ['a fingerprint of other letters', { preceding: 'A'.repeat(64) }], ['absent for a file that is no child', { child: undefined, before: 'absent' }],
      ['a receipt that is no text', { trashReceipt: 1 }], ['a receipt with no child', { child: undefined, trashReceipt: 'r' }], ['metadata that is none', { metadata: { mode: 'x' } }], ['no sources', { sources: [] }], ['sources not a list', { sources: 'notes' }], ['a source that is no name', { sources: ['notes', 1] }],
    ] as Array<[string, Record<string, unknown>]>).map(([name, patch]): [string, (j: { files: Array<Record<string, unknown>> }) => unknown] => [name, j => ({ ...j, files: j.files.map(file => ({ ...file, ...patch })) })]),
  ]
  it.each(edits)('%s: an Undo is refused and the next start leaves the file', async (_, edit) => {
    for (const state of ['complete', 'pending']) {
      writeFileSync(at('notes', 'n.md'), 'n before')
      const change = await changed([['notes', 'n after', 'n.md']])
      await change.finish()
      const [name] = readdirSync(changes())
      const id = name.replace('.json', '')
      writeFileSync(join(changes(), name), JSON.stringify(edit({ ...read(id), ...(state === 'pending' && { state }) })))
      await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'expired' })
      await expect(recoverInterruptedChange(w, id)).resolves.toBeUndefined()
      expect(text('notes', 'n.md')).toBe('n after')
      rmSync(changes(), { recursive: true })
    }
  })
  it.each(['{', '', '[]', '1'])('a journal of %j', async content => {
    const id = await finished([['a', 'a after']])
    writeFileSync(journalOf(id), content)
    await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'expired' })
    expect(interruptedSourceChanges(root)).toEqual([])
    expect(text('a.csv')).toBe('a after')
  })
  it('only a change\'s own name is looked for, and only its own files are pending changes', async () => {
    await finished([['a', 'a after']])
    for (const id of ['', 'ch_1', '../x', 'xch_0123456789abcdef', 'ch_0123456789abcdef0', 'ch_0123456789ABCDEF']) await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'expired' })
    const pending = { item: ITEM, state: 'pending', files: [] }
    for (const [name, content] of [['ch_0000000000000001.json', { ...pending, change: 'ch_0000000000000002' }], ['ch_0000000000000003.txt', { ...pending, change: 'ch_0000000000000003' }], ['other.json', { ...pending, change: 'other' }], ['ch_0000000000000004.json', { ...pending, change: 'ch_0000000000000004', item: 4 }], ['ch_0000000000000005.json', { ...pending, change: 'ch_0000000000000005', files: null }], ['ch_0000000000000006.json', { item: ITEM, state: 'undone', undoing: {}, change: 'ch_0000000000000006' }]] as const) writeFileSync(join(changes(), name), JSON.stringify(content))
    expect(interruptedSourceChanges(root)).toEqual([{ change: 'ch_0000000000000005', item: ITEM, ownRecords: false }])
    expect(interruptedSourceChanges(at('nowhere'))).toEqual([])
  })
  it('a saved copy that isn\'t what it was is never written back: not by an Undo, not at the next start', async () => {
    const id = await finished([['a', 'a after'], ['b', 'b after']])
    const [blob] = blobs('reg_b')
    writeFileSync(at(PROJECT_DIR, 'sources', 'snapshots', 'reg_b', blob), 'something else')
    await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'check-failed' })
    expect([text('a.csv'), text('b.csv')]).toEqual(['a after', 'b after'])
    writeFileSync(journalOf(id), JSON.stringify({ ...read(id), state: 'pending' }))
    const [outcome] = await recoverAll()
    expect(outcome).toMatchObject({ putBack: ['a'], leftChanged: ['b'], notice: { files: ['b.csv'] } })
    expect([text('a.csv'), text('b.csv')]).toEqual(['a.csv before', 'b after'])
  })
  it('a saved copy that is gone leaves the file, and says so', async () => {
    const id = await finished([['a', 'a after']])
    rmSync(at(PROJECT_DIR, 'sources', 'snapshots', 'reg_a', blobs('reg_a')[0]))
    await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'expired' })
    expect(text('a.csv')).toBe('a after')
  })
})

describe('what a change may record', () => {
  it.each([
    ['a source with no connection', 'gone', 'a.csv', undefined],
    ['another file', 'a', 'b.csv', undefined],
    ['a child of a file', 'a', 'a.csv', 'child'],
    ['a folder as a file', 'notes', 'notes/n.md', undefined],
    ['a child of another folder', 'notes', 'item/records/x.md', 'child'],
  ] as const)('%s is refused before anything is kept', async (_, source, path, child) => {
    const change = new SourceChange(w), before = readOnce(at(path))
    expect(() => (child ? change.beforeChild(source) : change.beforeSwap(source))(at(path), before, fingerprintOf(Buffer.from('after')))).toThrow(expect.objectContaining({ code: 'source-missing' }))
    expect(existsSync(at(PROJECT_DIR))).toBe(false)
  })
  it('nothing through a connection that is untested or read-only, or of a record that changed since it was read', () => {
    const before = readOnce(at('a.csv')), after = fingerprintOf(Buffer.from('after'))
    w.bindings.a.tested = false
    expect(() => new SourceChange(w).beforeSwap('a')(at('a.csv'), before, after)).toThrow(expect.objectContaining({ code: 'connector-untested' }))
    w.bindings.a = { ...w.bindings.a, tested: true, access: 'read' }
    expect(() => new SourceChange(w).beforeSwap('a')(at('a.csv'), before, after)).toThrow(expect.objectContaining({ code: 'read-only' }))
    const note = readOnce(at('notes', 'n.md'))
    writeFileSync(at('notes', 'n.md'), 'edited')
    expect(() => new SourceChange(w).beforeChild('notes')(note.path, note, after)).toThrow(expect.objectContaining({ code: 'changed-since' }))
    expect(() => new SourceChange(w).beforeChild('notes')(note.path, { ...readOnce(note.path), bytes: Buffer.from('other') }, after)).toThrow(expect.objectContaining({ code: 'changed-since' }))
    expect(() => new SourceChange(w).beforeChild('notes')(note.path, null, after)).toThrow(expect.objectContaining({ code: 'changed-since' }))
  })
  it('two steps on one file keep the first copy, either of their sources, and go back as one; a change between them is refused', async () => {
    w.bindings.other = { ...w.bindings.a }
    const id = await finished([['a', 'one'], ['other', 'two'], ['a', 'three']])
    expect(read(id).files).toHaveLength(1)
    expect(read(id).files[0].sources).toEqual(['a', 'other'])
    expect(blobs('reg_a')).toHaveLength(1)
    await undoSourceChange(w, id)
    expect(text('a.csv')).toBe('a.csv before')
    const change = await changed([['a', 'one']])
    writeFileSync(at('a.csv'), 'edited')
    expect(() => put(change, 'a', 'two')).toThrow(expect.objectContaining({ code: 'changed-since' }))
  })
  it('says what it did to each own record and to files, as they go and as they come back, and tells the watcher', async () => {
    const seen: Array<[string, string | null]> = []
    w.trackRecordWrite = (path, fp) => { seen.push([path.slice(root.length + 1), fp]) }
    const id = await finished([['note', 'x after', 'x.md'], ['note', null, 'y.md'], ['note', 'z', 'z.md']])
    expect(seen).toEqual([['item/records/x.md', fingerprintOf(Buffer.from('x after'))], ['item/records/y.md', null], ['item/records/z.md', fingerprintOf(Buffer.from('z'))]])
    seen.length = 0
    await undoSourceChange(w, id)
    expect(seen).toEqual([['item/records/x.md', fingerprintOf(Buffer.from('x.md before'))], ['item/records/y.md', fingerprintOf(Buffer.from('y.md before'))], ['item/records/z.md', null]])
    seen.length = 0
    await finished([['a', 'a after'], ['note', 'x after', 'x.md'], ['notes', 'n after', 'n.md']])
    expect(seen.map(([path]) => path)).toEqual(['item/records/x.md'])
    expect((await history()).map(entry => entry.changes)).toEqual([
      [{ action: 'edit', record: 'x', kind: 'note' }, { action: 'remove', record: 'y', kind: 'note' }, { action: 'add', record: 'z', kind: 'note' }],
      ['x', 'y', 'z'].map(record => ({ action: 'restore', record, kind: 'note' })),
      [{ action: 'edit', record: 'x', kind: 'note' }, { action: 'set' }],
    ])
  })
})

describe('a failed action, settled', () => {
  it('puts back every file that still holds what it wrote, whatever its engine said, and drops the change', async () => {
    const written: string[] = []
    w.sourceWritten = entry => { written.push(entry) }
    const change = await changed([['a', 'a after'], ['note', 'x after', 'x.md'], ['note', null, 'y.md'], ['note', 'z', 'z.md']])
    expect(change.recorded('a')).toBe(true)
    expect(change.recorded('b')).toBe(false)
    expect(change.settle(new Set())).toEqual([])
    expect([text('a.csv'), text('item', 'records', 'x.md'), text('item', 'records', 'y.md'), existsSync(at('item', 'records', 'z.md'))]).toEqual(['a.csv before', 'x.md before', 'y.md before', false])
    expect(written).toEqual([RECORDS, RECORDS, RECORDS, 'reg_a'])
    expect([readdirSync(changes()), blobs('reg_a'), blobs(RECORDS)]).toEqual([[], [], []])
    expect(hasKeptChange(root, ITEM)).toBe(false)
  })
  it('keeps only the files it couldn\'t put back, and names their sources once; the next start settles them', async () => {
    const change = await changed([['a', 'a after'], ['note', 'x after', 'x.md'], ['note', 'y after', 'y.md'], ['b', 'b after']])
    for (const name of ['x.md', 'y.md']) lock(at('item', 'records', name))
    expect(change.settle(new Set(['a', 'b', 'note']))).toEqual(['note'])
    expect([text('a.csv'), text('b.csv'), text('item', 'records', 'x.md')]).toEqual(['a.csv before', 'b.csv before', 'x after'])
    expect(interruptedSourceChanges(root)).toMatchObject([{ item: ITEM, ownRecords: true }])
    expect(read(interruptedSourceChanges(root)[0].change).files.map((f: { child: string }) => f.child)).toEqual(['x.md', 'y.md'])
    expect([blobs('reg_a'), blobs(RECORDS).length]).toEqual([[], 2])
    expect(hasKeptChange(root, ITEM)).toBe(true)
    expect(hasKeptChange(root, 'itm_other')).toBe(false)
    expect(hasKeptChange(at('other'), ITEM)).toBe(false)
    for (const name of ['x.md', 'y.md']) lock(at('item', 'records', name), false)
    // Edited since, one that went back is nobody's leftover.
    writeFileSync(at('a.csv'), 'a later edit')
    const [outcome] = await recoverAll()
    expect(outcome).toEqual({ change: outcome!.change, putBack: ['note'], leftChanged: [] })
    expect([text('a.csv'), text('item', 'records', 'y.md')]).toEqual(['a later edit', 'y.md before'])
    expect(hasKeptChange(root, ITEM)).toBe(false)
  })
  it('a file of a source that never landed and holds someone else\'s bytes, or is gone, isn\'t its change', async () => {
    const change = new SourceChange(w)
    await change.probe()
    for (const id of ['a', 'b']) change.beforeSwap(id)(at(id + '.csv'), readOnce(at(id + '.csv')), fingerprintOf(Buffer.from('never swapped')))
    writeFileSync(at('a.csv'), 'someone else\'s')
    rmSync(at('b.csv'))
    expect(change.settle(new Set())).toEqual([])
    expect(text('a.csv')).toBe('someone else\'s')
    expect(interruptedSourceChanges(root)).toEqual([])
  })
  it('one of a source that did land is named, and left', async () => {
    const change = await changed([['a', 'a after'], ['b', 'b after'], ['c', 'c after']])
    writeFileSync(at('a.csv'), 'someone else\'s')
    rmSync(at('b.csv'))
    expect(change.settle(new Set(['a', 'b']))).toEqual(['a', 'b'])
    expect([text('a.csv'), existsSync(at('b.csv')), text('c.csv')]).toEqual(['someone else\'s', false, 'c.csv before'])
    expect(read(interruptedSourceChanges(root)[0].change).files).toHaveLength(2)
    // No own record among them, so no action on the item waits for it.
    expect(hasKeptChange(root, ITEM)).toBe(false)
  })
  it('a finished change is opened again before anything goes back; one that can\'t be stays as it landed', async () => {
    const change = await changed([['a', 'a after']])
    const id = await change.finish()
    expect(read(id).state).toBe('complete')
    expect(change.reopen()).toBe(true)
    expect(read(id).state).toBe('pending')
    expect(change.reopen()).toBe(true)
    expect(change.settle(new Set(['a']))).toEqual([])
    expect(text('a.csv')).toBe('a.csv before')
    const whole = await changed([['b', 'b after']])
    const kept = await whole.finish()
    rmSync(changes(), { recursive: true })
    writeFileSync(changes(), 'no folder here')
    expect(whole.reopen()).toBe(false)
    expect(kept).toMatch(/^ch_/)
    expect(text('b.csv')).toBe('b after')
  })
})

describe('an Undo', () => {
  it('that fails part way and can\'t be taken back says so, and stays marked: asked again, it finishes', async () => {
    const id = await finished([['a', 'a after'], ['b', 'b after'], ['c', 'c after']])
    // As the third file goes back, the first two are being written by someone else; the third can't go back.
    let swaps = 0
    w.sourceWritten = () => { if (++swaps === 2) for (const name of ['a.csv', 'b.csv', 'c.csv']) lock(at(name)) }
    await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'write-failed', details: { putBack: [], notPutBack: ['b', 'a'] } })
    expect([text('a.csv'), text('b.csv'), text('c.csv')]).toEqual(['a.csv before', 'b.csv before', 'c after'])
    expect(read(id)).toMatchObject({ state: 'complete', undoing: { by: w.by } })
    for (const name of ['a.csv', 'b.csv', 'c.csv']) lock(at(name), false)
    delete w.sourceWritten
    await undoSourceChange(w, id)
    expect([text('a.csv'), text('b.csv'), text('c.csv')]).toEqual(['a.csv before', 'b.csv before', 'c.csv before'])
    expect(interruptedSourceChanges(root)).toEqual([])
  })
  it('that fails and is taken back leaves no mark, and can be asked again', async () => {
    const id = await finished([['a', 'a after'], ['b', 'b after']])
    let swaps = 0
    w.sourceWritten = () => { if (++swaps === 1) lock(at('b.csv')) }
    await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'open-elsewhere' })
    expect([text('a.csv'), text('b.csv')]).toEqual(['a after', 'b after'])
    expect(interruptedSourceChanges(root)).toEqual([])
    lock(at('b.csv'), false)
    await undoSourceChange(w, id)
    expect([text('a.csv'), text('b.csv')]).toEqual(['a.csv before', 'b.csv before'])
  })
  it.each([['an added record', 'z.md', 'z edited'], ['a removed one', 'y.md', 'y back']])('that finds %s changed as it runs is taken back, and the change stays', async (_, name, edit) => {
    const id = await finished([['a', 'a after'], ['note', null, 'y.md'], ['note', 'z', 'z.md']])
    let first = true
    w.sourceWritten = () => { if (first) { first = false; writeFileSync(at('item', 'records', name), edit) } }
    await expect(undoSourceChange(w, id)).rejects.toMatchObject({ code: 'changed-since' })
    expect([text('a.csv'), text('item', 'records', name)]).toEqual(['a after', edit])
    expect(read(id)).toMatchObject({ state: 'complete' })
  })
  it('that can\'t be logged is taken back', async () => {
    const id = await finished([['a', 'a after']])
    const logs = at('item', '.history')
    w.sourceWritten = () => { rmSync(logs, { recursive: true, force: true }); writeFileSync(logs, 'no folder here') }
    await expect(undoSourceChange(w, id)).rejects.toThrow()
    expect(text('a.csv')).toBe('a after')
    expect(read(id)).toMatchObject({ state: 'complete' })
    expect(read(id).undoing).toBeUndefined()
  })
})

it('at the next start, a file whose second step was journalled but never swapped goes back to before the first', async () => {
  const change = await changed([['a', 'one']])
  change.beforeSwap('a')(at('a.csv'), readOnce(at('a.csv')), fingerprintOf(Buffer.from('two')))
  const [outcome] = await recoverAll()
  expect(outcome).toMatchObject({ putBack: ['a'], leftChanged: [] })
  expect(text('a.csv')).toBe('a.csv before')
})

it('at the next start, own records go back though no connection of the item says where they are', async () => {
  await changed([['note', 'x after', 'x.md'], ['note', null, 'y.md']])
  const seen: string[] = []
  const reopened = { ...w, bindings: { a: w.bindings.a }, trackRecordWrite: (path: string) => { seen.push(path.slice(root.length + 1)) } }
  const [outcome] = await recoverAll(reopened)
  expect(outcome).toMatchObject({ putBack: ['note'], leftChanged: [] })
  expect([text('item', 'records', 'x.md'), text('item', 'records', 'y.md')]).toEqual(['x.md before', 'y.md before'])
  expect(seen.sort()).toEqual(['item/records/x.md', 'item/records/y.md'])
})
