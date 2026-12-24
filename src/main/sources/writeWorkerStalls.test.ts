// The write worker under strain (writeWorker.ts, writeJobs.ts, sourceWriteWorker.ts): a refresh
// or another write while one is mid-swap, a worker that exits just before or after its swap or
// stops answering, a write that waits too long, and a 100,000-row workbook written with the main
// thread held only briefly. Engine lane only (scripts/engineTests.mjs): each case stops or stalls
// a real worker thread. The quick cases are in writeWorker.test.ts.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { beforeEach, expect, it } from 'vitest'
import { workspaceAction } from '../actions/workspaceAction'
import { readMarkdownFolder } from './folderObservation'
import { markdownFolder } from './engines/markdownFolder/markdownFolder'
import { forDisplay, isParsed, swapping } from './parsedSources'
import { interruptedSourceChanges } from './snapshots'
import { copiesBeside, csvContract, csvSource, ctx, notesContract, PEOPLE, schema, until, writeWorkerHarness } from '../../test/writeWorkerHarness'

const { act, paths, useFaultyWorker, fired, workspace } = writeWorkerHarness()
let root: string, people: string, places: string, notes: string
beforeEach(() => ({ root, people, places, notes } = paths()))

it('a refresh asked for mid-write waits for the write, and nothing read meanwhile is kept', async () => {
  const first = join(notes, 'note-1.md')
  useFaultyWorker({ at: 'stall-after-swap', file: first, ms: 1500 })
  const writing = act('retitle', { a: 'First', b: 'Second' })
  // The first page is swapped, the second isn't yet.
  await until(fired)
  expect(swapping(notes)).toBe(true)
  const half = readMarkdownFolder(notes)
  expect(half.files.map(f => f.bytes!.toString()).filter(t => /title: (First|Second)/.test(t))).toHaveLength(1)
  const refreshed = act('refresh', {})
  // A read that takes no hold (a band's, the watcher's) may see the half-swapped folder; it isn't kept.
  const shown = forDisplay(() => markdownFolder(notes, notesContract as never).read())
  expect(shown.map(row => row.fields.title)).toEqual(['First', 'Note 2', 'Note 3'])
  const key = JSON.stringify(['markdown-folder', notes, notesContract])
  expect(isParsed(key, half.fp)).toBe(false)
  await writing
  const { result } = await refreshed as { result: { notes: { rows: Array<{ fields: { title: string } }> } } }
  expect(result.notes.rows.map(row => row.fields.title)).toEqual(['First', 'Second', 'Note 3'])
  expect(isParsed(key, half.fp)).toBe(false)
  expect(swapping(notes)).toBe(false)
})

for (const at of ['before-swap', 'after-swap'] as const) it(`a worker that stops ${at === 'before-swap' ? 'just before' : 'just after'} the swap leaves the file as it was, and the next write goes ahead`, async () => {
  useFaultyWorker({ at, file: people })
  await expect(act('rename', { id: 'one', name: 'Lost' })).rejects.toMatchObject({ code: 'write-failed' })
  // Untouched, or put back from the change's journal; no copy is left, and no change is pending.
  expect(readFileSync(people, 'utf8')).toBe(PEOPLE)
  expect(copiesBeside(root)).toEqual([])
  expect(interruptedSourceChanges(root)).toEqual([])
  // The hold was released: the next write takes its turn at once, in a new worker.
  const next = await act('rename', { id: 'one', name: 'Kept' }, { waitMs: 1000 })
  expect(next).toMatchObject({ ok: true, changed: ['people:one'] })
  expect(readFileSync(people, 'utf8')).toContain('one,Kept\r\n')
})

it('a worker that stops answering mid-commit is stopped, the pages it swapped are put back, and the next write goes ahead', async () => {
  useFaultyWorker({ at: 'stall-after-swap', file: join(notes, 'note-1.md') }, 1500)
  const before = readMarkdownFolder(notes).fp
  await expect(act('retitle', { a: 'Lost', b: 'Lost too' })).rejects.toMatchObject({ code: 'write-failed' })
  expect(readMarkdownFolder(notes).fp).toBe(before)
  expect(copiesBeside(notes)).toEqual([])
  expect(interruptedSourceChanges(root)).toEqual([])
  expect(await act('retitle', { a: 'One', b: 'Two' }, { waitMs: 1000 })).toMatchObject({ ok: true })
  expect(readFileSync(join(notes, 'note-2.md'), 'utf8')).toContain('title: Two')
})

it('a write to one file goes ahead while a write to another is mid-swap', async () => {
  useFaultyWorker({ at: 'stall-after-swap', file: people, ms: 4000 })
  const slow = act('rename', { id: 'one', name: 'Slow' })
  await until(fired)
  let slowDone = false
  void slow.then(() => { slowDone = true }, () => { slowDone = true })
  expect(await act('renamePlace', { id: 'here', name: 'Away' })).toMatchObject({ ok: true })
  expect(slowDone).toBe(false)
  expect(readFileSync(places, 'utf8')).toContain('here,Away')
  expect(await slow).toMatchObject({ ok: true })
})

it('a write whose turn doesn\'t come in time is refused as busy and never runs after the one it waited for', async () => {
  useFaultyWorker({ at: 'stall-after-swap', file: people, ms: 1500 })
  const first = act('rename', { id: 'one', name: 'First turn' })
  await until(fired)
  await expect(act('rename', { id: 'two', name: 'Too late' }, { waitMs: 200 })).rejects.toMatchObject({ code: 'busy' })
  expect(await first).toMatchObject({ ok: true })
  expect(readFileSync(people, 'utf8')).toBe('Id,Name\r\none,First turn\r\ntwo,Second\r\n')
  // Writes take their turns in order: a refused write still waiting would run before this one.
  const next = await act('rename', { id: 'two', name: 'Next' })
  expect(next).toMatchObject({ ok: true })
  expect(readFileSync(people, 'utf8')).toBe('Id,Name\r\none,First turn\r\ntwo,Next\r\n')
  // Undoing it puts back what it replaced: the first write's file, with nothing in between.
  await act('undo', { change: next.change })
  expect(readFileSync(people, 'utf8')).toBe('Id,Name\r\none,First turn\r\ntwo,Second\r\n')
})

it('a 100,000-row workbook is written with the main thread held only briefly', async () => {
  const path = join(root, 'big.xlsx')
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('List')
  sheet.addRow(['Id', 'Name'])
  for (let i = 1; i <= 100_000; i++) sheet.addRow(['r' + i, 'Person ' + i])
  await book.xlsx.writeFile(path)
  writeFileSync(join(root, 'big.json'), JSON.stringify({ sheet: 'List', identifier: 'id', fields: csvContract.fields }))
  const big = { ...schema, sources: { people: { ...csvSource('People', 'big.json'), formats: ['xlsx'] } } }
  let last = performance.now(), longest = 0
  const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }, 1)
  try {
    await new Promise(r => setTimeout(r, 20))
    longest = 0; last = performance.now()
    const reply = await workspaceAction({ schema: big as never, codeFolder: root, name: 'rename', input: { id: 'r50000', name: 'Renamed' }, readOnly: false, ctx,
      workspace: { ...workspace(), bindings: { people: { entryId: 'big1', path, access: 'read-write', tested: true } } } })
    expect(reply).toMatchObject({ ok: true, changed: ['people:r50000'] })
  } finally { clearInterval(ticker) }
  // On the main thread this write held it for over a second; now only the rows the action reads,
  // and the copy's snapshot and parse handed back, are taken in here, each in one piece.
  expect(longest).toBeLessThan(400)
}, 120_000)
