// The parse cache (parsedSources.ts): the same bytes are parsed once, and nothing kept is ever
// served for a file whose bytes have changed.
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { csvConnector } from './engines/csv/csvConnector'
import { forDisplay, forgetParsedSources, noteSeen, PARSED_LIMIT, parsedSource, parsedSourceCounts, RACY_MS, signatureOf } from './parsedSources'
import { fingerprintOf, SourceError } from './fileSafety'

let dir: string
let file: string
const contract = { identifier: 'id', fields: { id: { column: 'ID', type: 'text' as const }, name: { column: 'Name', type: 'text' as const } } }
const names = (rows: Array<{ fields: Record<string, unknown> }>) => rows.map(row => row.fields.name)

beforeEach(() => {
  forgetParsedSources()
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'parsed-sources-')))
  file = join(dir, 'people.csv')
  writeFileSync(file, 'ID,Name\na,Ann\nb,Bo\n')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})
/** As if the file was last changed long ago, so its signature can stand for it. */
const later = () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + RACY_MS * 4) }

test('parses the same bytes once for every read, check and snapshot, and again once they change', () => {
  const people = csvConnector(file, contract)
  expect(names(people.read())).toStrictEqual(['Ann', 'Bo'])
  people.check(); people.snapshot(); csvConnector(file, contract).read()
  expect(parsedSourceCounts().parsed).toBe(1)
  writeFileSync(file, 'ID,Name\na,Ann\nb,Bea\n')
  expect(names(people.read())).toStrictEqual(['Ann', 'Bea'])
  expect(parsedSourceCounts().parsed).toBe(2)
})

test('sees an outside edit that keeps the size and the modified time', () => {
  const people = csvConnector(file, contract)
  const { mtime } = statSync(file)
  utimesSync(file, mtime, new Date(mtime.getTime() - 60_000))
  later()
  forDisplay(() => people.read())
  expect(forDisplay(() => names(people.read()))).toStrictEqual(['Ann', 'Bo'])
  expect(parsedSourceCounts().unread).toBe(1)
  // Same length, same modified time: only the content (and the changed time) differ.
  const before = statSync(file)
  writeFileSync(file, 'ID,Name\na,Ann\nb,Cy\n')
  utimesSync(file, before.atime, before.mtime)
  expect(statSync(file).size).toBe(before.size)
  expect(statSync(file).mtimeMs).toBe(before.mtimeMs)
  expect(forDisplay(() => names(people.read()))).toStrictEqual(['Ann', 'Cy'])
  expect(names(people.read())).toStrictEqual(['Ann', 'Cy'])
})

test('only trusts a signature once the file has settled, and never outside a display read', () => {
  const people = csvConnector(file, contract)
  forDisplay(() => people.read())
  forDisplay(() => people.read())
  // Just written: its times are too recent to stand for its content.
  expect(parsedSourceCounts().unread).toBe(0)
  later()
  forDisplay(() => people.read())
  forDisplay(() => people.read())
  expect(parsedSourceCounts().unread).toBe(1)
  // A read that checks something always reads and hashes the file.
  const read = parsedSourceCounts()
  people.snapshot(); people.check()
  expect(parsedSourceCounts().unread).toBe(read.unread)
})

test('sees a file renamed over the source, and reuses the parse only for identical bytes', () => {
  const people = csvConnector(file, contract)
  later()
  forDisplay(() => people.read()); forDisplay(() => people.read())
  const other = join(dir, 'other.csv')
  writeFileSync(other, 'ID,Name\na,Ann\nb,Di\n')
  renameSync(other, file)
  expect(forDisplay(() => names(people.read()))).toStrictEqual(['Ann', 'Di'])
  const copy = join(dir, 'copy.csv')
  writeFileSync(copy, readFileSync(file))
  renameSync(copy, file)
  const parsed = parsedSourceCounts().parsed
  expect(names(people.read())).toStrictEqual(['Ann', 'Di'])
  expect(parsedSourceCounts().parsed).toBe(parsed)
})

test('serves the written records after CoOperate writes, and the original ones after undo', async () => {
  const people = csvConnector(file, contract)
  people.read()
  const written = (await people.prepare([{ op: 'set', id: 'b', fields: { name: 'Bea' } }])).commit()
  const parsed = parsedSourceCounts().parsed
  // The copy was parsed as it was read back before the swap: the next read is free.
  expect(names(people.read())).toStrictEqual(['Ann', 'Bea'])
  expect(parsedSourceCounts().parsed).toBe(parsed)
  written.restore()
  expect(names(people.read())).toStrictEqual(['Ann', 'Bo'])
  expect(readFileSync(file, 'utf8')).toBe('ID,Name\na,Ann\nb,Bo\n')
})

test('keeps serving the file as it is after a write that failed', async () => {
  const people = csvConnector(file, contract)
  people.read()
  await expect(people.prepare([{ op: 'set', id: 'b', fields: { name: 'Bea' } }], { verify: () => { throw new SourceError('check-failed', 'refused') } })).rejects.toThrow('refused')
  expect(names(people.read())).toStrictEqual(['Ann', 'Bo'])
  const prepared = await people.prepare([{ op: 'set', id: 'b', fields: { name: 'Bea' } }])
  writeFileSync(file, 'ID,Name\na,Ann\nb,Eve\n')
  expect(() => prepared.commit()).toThrow()
  expect(names(people.read())).toStrictEqual(['Ann', 'Eve'])
})

test('keeps two items on one file apart by contract, and each read is its own copy', () => {
  const first = csvConnector(file, contract)
  const second = csvConnector(file, { identifier: 'id', fields: { id: { column: 'ID', type: 'text' } } })
  expect(first.read()[0].fields).toStrictEqual({ id: 'a', name: 'Ann' })
  expect(second.read()[0].fields).toStrictEqual({ id: 'a' })
  const rows = first.read()
  rows[0].fields.name = 'Changed'
  const snapshot = first.snapshot()
  snapshot.a = 'changed'
  expect(first.snapshot().a).not.toBe('changed')
  expect(csvConnector(file, contract).read()[0].fields.name).toBe('Ann')
})

test('refuses a file that does not parse on every read, keeping nothing, and reads it once fixed', () => {
  writeFileSync(file, 'Other,Header\n1,2\n')
  const people = csvConnector(file, contract)
  expect(() => people.read()).toThrow(SourceError)
  expect(() => people.check()).toThrow(SourceError)
  expect(parsedSourceCounts()).toMatchObject({ parsed: 2, kept: 0 })
  writeFileSync(file, 'ID,Name\na,Ann\n')
  expect(names(people.read())).toStrictEqual(['Ann'])
})

test('keeps no more than its limit', () => {
  const big = PARSED_LIMIT.weight
  parsedSource(file, 'first', () => 1, () => big - 10)
  parsedSource(file, 'second', () => 2, () => 20)
  // The first no longer fits beside the second, so it is parsed again.
  let parsed = 0
  parsedSource(file, 'first', () => { parsed++; return 1 }, () => 1)
  expect(parsed).toBe(1)
  expect(parsedSourceCounts().weight).toBeLessThanOrEqual(big)
  for (let i = 0; i < PARSED_LIMIT.entries + 5; i++) parsedSource(file, 'key ' + i, () => i, () => 1)
  expect(parsedSourceCounts().kept).toBe(PARSED_LIMIT.entries)
})

test('keeps two versions of a file at most: as it is, and as it was before the last write', () => {
  const people = csvConnector(file, contract)
  for (const name of ['Bea', 'Cy', 'Di']) { writeFileSync(file, `ID,Name\na,Ann\nb,${name}\n`); people.read() }
  expect(parsedSourceCounts().kept).toBe(2)
})

test('only shows what a signature stands for: a check, and a write, read the file itself', async () => {
  const people = csvConnector(file, contract)
  people.read()
  const shown = fingerprintOf(readFileSync(file))
  writeFileSync(file, 'ID,Name\na,Ann\nb,Eve\n')
  // As if the file's signature still stood for the bytes shown before.
  noteSeen([[file, { signature: signatureOf(file)!, fp: shown, trusted: true }]])
  expect(forDisplay(() => names(people.read()))).toStrictEqual(['Ann', 'Bo'])
  // A check reads the file itself.
  expect(people.snapshot().b).toContain('Eve')
  // And a write planned from what was shown is refused: the file isn't what was read.
  await expect(people.prepare([{ op: 'set', id: 'b', fields: { name: 'Fay' } }])).rejects.toMatchObject({ code: 'changed-since' })
  expect(readFileSync(file, 'utf8')).toContain('Eve')
})
