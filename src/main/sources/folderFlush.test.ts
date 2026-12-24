import { mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { readOnce, sourceText } from './fileSafety'
import * as metadata from './fileMetadata'
import { placeNew, swapper, tempBeside } from './safeWrite'

vi.mock(import('./fileMetadata'), async importOriginal => {
  const actual = await importOriginal<typeof import('./fileMetadata')>()
  return { ...actual, flushFolder: vi.fn(actual.flushFolder), syncPath: vi.fn(actual.syncPath) }
})

let dir: string
let file: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'folder-flush-')))
  file = join(dir, 'people.csv')
  writeFileSync(file, 'old')
  vi.mocked(metadata.flushFolder).mockClear()
  vi.mocked(metadata.syncPath).mockClear()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('fully flushes the folder after the swap has landed, before reporting success', () => {
  const seen: string[] = []
  vi.mocked(metadata.flushFolder).mockImplementation(path => { if (path === dir) seen.push(readFileSync(file, 'utf8')) })
  const tmp = tempBeside(file)
  writeFileSync(tmp, 'new')
  swapper(file, tmp, readOnce(file).fp, Buffer.from('new')).commit()
  expect(seen).toStrictEqual(['new'])
  expect(metadata.syncPath).not.toHaveBeenCalledWith(dir)
})

test('fully flushes the folder after placing a new file', () => {
  const dest = join(dir, 'new.csv')
  const seen: boolean[] = []
  vi.mocked(metadata.flushFolder).mockImplementation(path => { if (path === dir) seen.push(readFileSync(dest, 'utf8') === 'new') })
  const tmp = tempBeside(dest)
  writeFileSync(tmp, 'new')
  placeNew(tmp, dest)
  expect(seen).toStrictEqual([true])
})

test('puts the previous contents back when the folder flush after a swap fails', () => {
  vi.mocked(metadata.flushFolder).mockImplementationOnce(() => { throw new Error('the drive went away') })
  const tmp = tempBeside(file)
  writeFileSync(tmp, 'new')
  expect(() => swapper(file, tmp, readOnce(file).fp, Buffer.from('new')).commit())
    .toThrow(expect.objectContaining({ code: 'write-failed', message: sourceText({key:'sources:safeWrite.notDurableRestored',params:{file:'people.csv'}}) }))
  expect(readFileSync(file, 'utf8')).toBe('old')
})
