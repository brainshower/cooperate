// The private copies a write makes beside a file: what they may be called, whose they are, and the mode
// a new file takes when a removed one is put back.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { readMetadata, syncPath } from './fileMetadata'
import { sourceText } from './fileSafety'
import { discardSourceCopy, placeNew, removeLeftoverCopies, tempBeside, writingElsewhere } from './safeWrite'

// Another process can take a copy away at any moment: just before it's looked at, or just after.
const taken = vi.hoisted(() => ({ before: '', after: '' }))
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, lstatSync: (path: string, options?: never) => {
    if (path === taken.before) fs.rmSync(path)
    const info = fs.lstatSync(path, options)
    if (path === taken.after) fs.rmSync(path)
    return info
  } }
})
vi.mock('./fileMetadata', async original => {
  const metadata = await original<typeof import('./fileMetadata')>()
  return { ...metadata, syncPath: vi.fn(metadata.syncPath) }
})

let dir: string, file: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'copy-names-')))
  file = join(dir, 'people.csv'); writeFileSync(file, 'x')
})
afterEach(() => { taken.before = taken.after = ''; rmSync(dir, { recursive: true, force: true }) })
const UUID = '0b6f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4'
const leave = (name: string) => { const path = join(dir, name); writeFileSync(path, 'left'); return path }

test.each(['.tmp', '.tmp.xlsx', '.csv', '.tsv'])('a copy ending in %s is hidden, named from its file, and swept when left behind', ending => {
  const copy = tempBeside(file, ending)
  expect(basename(copy)).toMatch(new RegExp(`^\\.people\\.csv\\.[0-9a-f-]{36}${ending.replaceAll('.', '\\.')}$`))
  writeFileSync(copy, 'mine')
  expect(removeLeftoverCopies(file)).toStrictEqual([])
  discardSourceCopy(copy)
  const left = leave(`.people.csv.${UUID}${ending}`)
  expect(removeLeftoverCopies(file)).toStrictEqual([left])
  expect(readdirSync(dir)).toStrictEqual(['people.csv'])
})
test('no other ending is a copy\'s, and a name that only looks like one is left', () => {
  expect(() => tempBeside(file, '.html')).toThrow(sourceText({ key: 'sources:safeWrite.badEnding', params: { ending: '.html' } }))
  const kept = [`.people.csv.${UUID}xtmp`, `.people.csv.${UUID}.tmpxxlsx`, `.people.csv.${UUID}`, `.people.csv.${UUID}.tmp.csv`, `.people.csv.tmp`, `a.people.csv.${UUID}.tmp`]
  kept.forEach(leave)
  expect(removeLeftoverCopies(file)).toStrictEqual([])
  expect(readdirSync(dir).sort()).toStrictEqual([...kept, 'people.csv'].sort())
})
test('a file being written by the write worker keeps its copies until every such write has ended', () => {
  const left = leave(`.people.csv.${UUID}.tmp`)
  writingElsewhere(file, true); writingElsewhere(file, true)
  expect(removeLeftoverCopies(file)).toStrictEqual([])
  writingElsewhere(file, false)
  expect(removeLeftoverCopies(file)).toStrictEqual([])
  writingElsewhere(file, false)
  expect(removeLeftoverCopies(file)).toStrictEqual([left])
  // One end too many is no write.
  leave(`.people.csv.${UUID}.tmp`)
  writingElsewhere(file, false)
  expect(removeLeftoverCopies(file)).toStrictEqual([left])
  // A folder's copies, of any file in it.
  const other = leave(`.other.md.${UUID}.tmp`)
  writingElsewhere(dir, true)
  expect(removeLeftoverCopies(dir)).toStrictEqual([])
  expect(removeLeftoverCopies(file)).toStrictEqual([])
  writingElsewhere(dir, false)
  expect(removeLeftoverCopies(dir)).toStrictEqual([other])
})
test('a file that is gone is swept by its name; a folder that is gone has nothing; another failure is an error', () => {
  const left = leave(`.gone.csv.${UUID}.tmp`), kept = leave(`.people.csv.${UUID}.tmp`)
  mkdirSync(join(dir, `.gone.csv.${UUID.replace('0b', '0c')}.tmp`))
  expect(removeLeftoverCopies(join(dir, 'gone.csv'))).toStrictEqual([left])
  expect(existsSync(kept)).toBe(true)
  expect(removeLeftoverCopies(join(dir, 'nowhere', 'people.csv'))).toStrictEqual([])
  expect(() => removeLeftoverCopies(join(file, 'inside.csv'))).toThrow(/ENOTDIR/)
})
test('a removed file put back has the metadata it was removed with', () => {
  chmodSync(file, 0o640)
  const metadata = readMetadata(file)
  rmSync(file)
  const copy = tempBeside(join(dir), '.tmp')
  writeFileSync(copy, 'x', { mode: 0o600 })
  placeNew(copy, file, metadata)
  expect((statSync(file).mode & 0o777).toString(8)).toBe('640')
})
test('a copy another process takes away meanwhile stops nothing, and only a folder that changed is flushed', () => {
  vi.mocked(syncPath).mockClear()
  taken.before = leave(`.people.csv.${UUID}.tmp`)
  expect(removeLeftoverCopies(file)).toStrictEqual([])
  expect(syncPath).not.toHaveBeenCalled()
  taken.after = leave(`.people.csv.${UUID}.csv`)
  expect(removeLeftoverCopies(file)).toStrictEqual([taken.after])
  expect(syncPath).toHaveBeenCalledExactlyOnceWith(dir)
  expect(readdirSync(dir)).toStrictEqual(['people.csv'])
})
