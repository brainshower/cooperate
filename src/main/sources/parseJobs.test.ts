// The parse worker (sourceParseWorker.ts, parseJobs.ts): a connected source parsed off the main
// thread is kept here only under the fingerprint of the bytes the worker parsed.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import { csvConnector } from './engines/csv/csvConnector'
import { markdownFolder } from './engines/markdownFolder/markdownFolder'
import { forDisplay, forgetParsedSources, parsedSourceCounts } from './parsedSources'
import { parseSourceJob } from './parseJobs'
import { useParseWorker, warmParsedSources } from './parseWorker'

const csv: FileSourceDeclaration = { kind: 'spreadsheet', title: 'People', meaning: 'People', formats: ['csv'], access: 'read-write', contract: 'people.json' }
const contract = { identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } } }
let bundle: string
let dir: string
let file: string

beforeAll(() => {
  // Built as the app builds it, under node_modules so its imports resolve.
  const cache = resolve('node_modules/.cache')
  mkdirSync(cache, { recursive: true })
  bundle = mkdtempSync(join(cache, 'parse-worker-'))
  buildSync({ entryPoints: [resolve('src/main/sources/sourceParseWorker.ts')], outfile: join(bundle, 'worker.cjs'), bundle: true, packages: 'external',
    platform: 'node', format: 'cjs', logLevel: 'error', define: { __dirname: JSON.stringify(resolve('src/main/sources')) },
    alias: { 'electron-log/main': resolve('src/test/electronLogStub.ts'), 'electron-log': resolve('src/test/electronLogStub.ts') } })
})
afterAll(() => { useParseWorker(undefined); rmSync(bundle, { recursive: true, force: true }) })
beforeEach(() => {
  forgetParsedSources()
  useParseWorker(join(bundle, 'worker.cjs'))
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'parse-jobs-')))
  file = join(dir, 'people.csv')
  writeFileSync(file, 'ID,Name\na,Ann\nb,Bo\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('parses in the worker, so a read here finds the rows parsed', async () => {
  await warmParsedSources([{ path: file, source: csv, contract }])
  expect(csvConnector(file, contract).read().map(row => row.fields.name)).toStrictEqual(['Ann', 'Bo'])
  expect(parsedSourceCounts()).toMatchObject({ parsed: 0, reused: 1 })
  // Already parsed here: the worker isn't asked again.
  await warmParsedSources([{ path: file, source: csv, contract }])
  expect(parsedSourceCounts().kept).toBe(1)
})

test('never serves what the worker parsed once the file has changed', async () => {
  await warmParsedSources([{ path: file, source: csv, contract }])
  writeFileSync(file, 'ID,Name\na,Ann\nb,Bea\n')
  expect(forDisplay(() => csvConnector(file, contract).read()).map(row => row.fields.name)).toStrictEqual(['Ann', 'Bea'])
  expect(parsedSourceCounts().parsed).toBe(1)
})

test('leaves a file it cannot parse to the read here, which refuses it as before', async () => {
  writeFileSync(file, 'Other,Header\n1,2\n')
  await expect(parseSourceJob({ path: file, source: csv, contract })).resolves.toStrictEqual({ ok: false })
  await warmParsedSources([{ path: file, source: csv, contract }])
  expect(() => csvConnector(file, contract).read()).toThrow(/^Column missing: ID\.$/)
})

test('passes on the pages it read, so showing an unchanged folder reads none of them here', async () => {
  const folder = join(dir, 'notes')
  mkdirSync(folder)
  for (let i = 0; i < 20; i++) writeFileSync(join(folder, `note-${i}.md`), `---\nid: n${i}\ntitle: Note ${i}\n---\nText ${i}\n`)
  const pages = { identifier: 'id', fields: { id: { key: 'id', type: 'text' }, title: { key: 'title', type: 'text' } } }
  const source: FileSourceDeclaration = { kind: 'markdown-folder', title: 'Notes', meaning: 'Notes', access: 'read-write', contract: 'notes.json' }
  const reply = await parseSourceJob({ path: folder, source, contract: pages })
  expect(reply).toMatchObject({ ok: true, seen: expect.arrayContaining([[join(folder, 'note-0.md'), expect.objectContaining({ fp: expect.any(String) })]]) })
  // That job ran on this thread; now the worker's.
  forgetParsedSources()
  await warmParsedSources([{ path: folder, source, contract: pages }])
  expect(forDisplay(() => markdownFolder(folder, pages).read())).toHaveLength(20)
  expect(parsedSourceCounts().parsed).toBe(0)
})

test('does nothing without the worker, and leaves custom connectors to their sandbox', async () => {
  useParseWorker(null)
  await warmParsedSources([{ path: file, source: csv, contract }])
  useParseWorker(join(bundle, 'worker.cjs'))
  await warmParsedSources([{ path: file, source: { ...csv, connector: 'custom.mjs' }, contract }])
  expect(parsedSourceCounts().kept).toBe(0)
})
