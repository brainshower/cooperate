// A Markdown folder's write that fails part way: every note it can put back goes back, and a note
// that stays changed is never passed over in silence.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as metadata from '../../fileMetadata'
import { SourceRestoreError } from '../../safeWrite'
import { markdownFolder } from './markdownFolder'
import { desktopTrashOperations } from './trash'

let dir: string, folder: string, bin: string
const note = (id: string, name: string) => `---\nid: ${id}\nname: ${name}\n---\nBody\n`
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'markdown-put-back-')))
  folder = join(dir, 'notes')
  bin = join(dir, 'bin')
  for (const path of [folder, bin]) mkdirSync(path, { mode: 0o700 })
  for (const id of ['a', 'b', 'c']) writeFileSync(join(folder, id + '.md'), note(id, id))
})
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })
const open = (trash = desktopTrashOperations(() => ({ files: bin }))) => markdownFolder(folder, { identifier: 'id', fields: { id: { type: 'text' }, name: { type: 'text' } } }, trash)
const onDisk = () => Object.fromEntries(readdirSync(folder).sort().map(name => [name, readFileSync(join(folder, name), 'utf8')]))
const START = { 'a.md': note('a', 'a'), 'b.md': note('b', 'b'), 'c.md': note('c', 'c') }
const set = (id: string) => ({ op: 'set', id, fields: { name: 'New ' + id } })
const failed = (work: () => unknown) => { try { work() } catch (error) { return error as SourceRestoreError } throw new Error('It did not fail') }

it('one note that can\'t be put back doesn\'t keep the others from going back', async () => {
  const prepared = await open().prepare([set('a'), set('b'), set('c')])
  let calls = 0
  const error = failed(() => prepared.commit(undefined, () => {
    if (++calls < 3) return
    writeFileSync(join(folder, 'b.md'), note('b', 'Edited in that moment'))
    throw new Error('the disk failed')
  }))
  expect(error).toBeInstanceOf(SourceRestoreError)
  expect(onDisk()).toEqual({ ...START, 'b.md': note('b', 'Edited in that moment') })
})

it('an undo after the write puts back every note it can, and says the rest wasn\'t', async () => {
  const done = (await open().prepare([set('a'), set('b'), { op: 'remove', id: 'c' }])).commit()
  writeFileSync(join(folder, 'b.md'), note('b', 'Edited since'))
  expect(() => done.restore()).toThrow(expect.objectContaining({ code: 'changed-since' }))
  expect(onDisk()).toEqual({ ...START, 'b.md': note('b', 'Edited since') })
})

it('a new note the failed step took away again is not said to be changed', async () => {
  const prepared = await open().prepare([set('a'), { op: 'add', fields: { id: 'new', name: 'New' } }])
  const flush = metadata.flushFolder
  let flushes = 0
  vi.spyOn(metadata, 'flushFolder').mockImplementation(path => { if (++flushes > 1 && existsSync(join(folder, 'new.md'))) throw new Error('the drive went away'); flush(path) })
  expect(failed(() => prepared.commit())).not.toBeInstanceOf(SourceRestoreError)
  expect(onDisk()).toEqual(START)
})

it.each([['it is gone', true], ['it stays', false]])('a removal that fails says so: %s', async (_, gone) => {
  const real = desktopTrashOperations(() => ({ files: bin }))
  const trash = { ...real, returnToTrash: (...args: Parameters<typeof real.returnToTrash>) => { if (gone) real.returnToTrash(...args); throw new Error('the Trash failed') } }
  const prepared = await open(trash).prepare([set('a'), { op: 'remove', id: 'c' }])
  const error = failed(() => prepared.commit())
  expect(error instanceof SourceRestoreError).toBe(gone)
  expect(onDisk()).toEqual(gone ? { 'a.md': START['a.md'], 'b.md': START['b.md'] } : START)
})

it('a note someone else changed as its step failed isn\'t the write\'s: nothing is left to say', async () => {
  const prepared = await open().prepare([set('a'), set('b')])
  let calls = 0
  const error = failed(() => prepared.commit(undefined, () => {
    if (++calls < 2) return
    writeFileSync(join(folder, 'b.md'), note('b', 'Edited in that moment'))
    throw new Error('the disk failed')
  }))
  expect(error).not.toBeInstanceOf(SourceRestoreError)
  expect(onDisk()).toEqual({ ...START, 'b.md': note('b', 'Edited in that moment') })
})

it('a folder that changed before the first step is refused as that, with nothing to put back', async () => {
  const prepared = await open().prepare([set('a')])
  writeFileSync(join(folder, 'c.md'), note('c', 'Edited'))
  const error = failed(() => prepared.commit())
  expect(error).not.toBeInstanceOf(SourceRestoreError)
  expect(error).toMatchObject({ code: 'changed-since' })
})

it('a step that only repeats what the note says, and fails, leaves nothing to say', async () => {
  const prepared = await open().prepare([{ op: 'set', id: 'a', fields: { name: 'a' } }])
  expect(failed(() => prepared.commit(undefined, () => { throw new Error('the journal failed') }))).not.toBeInstanceOf(SourceRestoreError)
  expect(onDisk()).toEqual(START)
})
