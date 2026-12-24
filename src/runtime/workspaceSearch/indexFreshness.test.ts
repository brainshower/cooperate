// Keeping the index fresh without reading what did not change: unchanged files
// are never opened, media is skipped by name, cloud-only files are left in the
// cloud, and new files are read in the background while searches report progress.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { rgPath } from '@vscode/ripgrep'
import { macOnlineOnly, unsearchableByName, workspaceSearch, workspaceStatus, type WorkspaceSearchConfig } from './index'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
let config: WorkspaceSearchConfig
let cloud: Set<string>
beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('index-freshness-'))
  cloud = new Set()
  config = {
    rgPath, exclusions: ['node_modules'],
    validate: async file => { const safe = await fs.realpath(file); if (safe !== root && !safe.startsWith(root + path.sep)) throw new Error('outside scope'); return safe },
    onlineOnly: async files => new Set(files.map(file => file.path).filter(file => cloud.has(file))),
  }
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })

const at = (file: string): string => path.join(root, file)
async function put(file: string, text: string): Promise<void> { await fs.mkdir(path.dirname(at(file)), { recursive: true }); await fs.writeFile(at(file), text) }
/** Every file the indexer opened, by any route. */
function opened(): () => string[] {
  const open = vi.spyOn(fs, 'open')
  const read = vi.spyOn(fs, 'readFile')
  return () => [...open.mock.calls, ...read.mock.calls].map(([file]) => String(file))
}
function sectionRow(file: string): unknown {
  const db = new DatabaseSync(at('.cooperate/workspace-search.sqlite'))
  try { return db.prepare('SELECT rowid FROM sections WHERE path=?').get(at(file)) } finally { db.close() }
}

test('a search opens no file that has not changed since the last one', async () => {
  await put('notes/plan.md', 'the vendor renewal plan')
  await put('notes/other.txt', 'nothing here')
  expect((await workspaceSearch(root, { query: 'vendor' }, config)).hits).toHaveLength(1)
  const files = opened()
  expect((await workspaceSearch(root, { query: 'vendor' }, config)).hits).toHaveLength(1)
  expect((await workspaceSearch(root, { query: 'vendor', mode: 'literal' }, config)).hits).toHaveLength(1)
  expect(files().filter(file => file.startsWith(root) && !file.includes(`${path.sep}.cooperate${path.sep}`))).toStrictEqual([])
})

test('a changed file is read again; a file touched without a change keeps its index', async () => {
  await put('plan.md', 'alpha')
  await workspaceSearch(root, { query: 'alpha' }, config)
  const before = sectionRow('plan.md')
  const later = new Date(Date.now() + 5000)
  await fs.utimes(at('plan.md'), later, later)
  expect((await workspaceSearch(root, { query: 'alpha' }, config)).hits).toHaveLength(1)
  expect(sectionRow('plan.md')).toStrictEqual(before)
  await put('plan.md', 'gamma delta')
  expect((await workspaceSearch(root, { query: 'gamma' }, config)).hits).toHaveLength(1)
  expect((await workspaceSearch(root, { query: 'alpha' }, config)).hits).toStrictEqual([])
})

test('video, audio, images and archives are skipped by name without being opened', async () => {
  for (const name of ['clip.m4v', 'call.mp3', 'shot.PNG', 'backup.zip']) await put(name, 'needle text')
  await put('real.txt', 'needle text')
  const files = opened()
  const result = await workspaceSearch(root, { query: 'needle' }, config)
  expect(result.hits.map(hit => path.basename(hit.path))).toStrictEqual(['real.txt'])
  expect(result.stats).toMatchObject({ total: 1, indexed: 1 })
  expect(files().some(file => /clip|call|shot|backup/.test(file))).toBe(false)
  expect((await workspaceSearch(root, { query: 'clip', mode: 'filename' }, config)).hits).toHaveLength(1)
  expect(unsearchableByName('a/b/Movie.MOV')).toBe(true)
  expect(unsearchableByName('a/b/report.pdf')).toBe(false)
  expect(unsearchableByName('notes.svg')).toBe(false)
})

test('a cloud-only file is never opened, never found, and counted apart; once on this computer it is read', async () => {
  await put('remote.md', 'faraway needle')
  await put('local.md', 'nearby needle')
  cloud.add(at('remote.md'))
  const files = opened()
  const result = await workspaceSearch(root, { query: 'needle' }, config)
  expect(result.hits.map(hit => path.basename(hit.path))).toStrictEqual(['local.md'])
  expect(result.stats).toMatchObject({ total: 1, indexed: 1, onlineOnly: 1 })
  expect((await workspaceSearch(root, { query: 'needle', mode: 'literal' }, config)).hits.map(hit => path.basename(hit.path))).toStrictEqual(['local.md'])
  expect(files().some(file => file.endsWith('remote.md'))).toBe(false)
  // The name is still known.
  expect((await workspaceSearch(root, { query: 'remote', mode: 'filename' }, config)).hits).toHaveLength(1)
  cloud.clear()
  const downloaded = await workspaceSearch(root, { query: 'faraway' }, config)
  expect(downloaded.hits).toHaveLength(1)
  expect(downloaded.stats.onlineOnly).toBeUndefined()
})

test('a file indexed while on this computer stays searchable after it moves to the cloud, without being opened', async () => {
  await put('plan.md', 'alpha')
  await workspaceSearch(root, { query: 'alpha' }, config)
  // Same size and time, different bytes: proof the text comes from the index.
  const { mtimeMs } = await fs.stat(at('plan.md'))
  await fs.writeFile(at('plan.md'), 'omega')
  await fs.utimes(at('plan.md'), mtimeMs / 1000, mtimeMs / 1000)
  cloud.add(at('plan.md'))
  expect((await workspaceSearch(root, { query: 'alpha' }, config)).hits).toHaveLength(1)
  expect((await workspaceSearch(root, { query: 'alpha', mode: 'literal' }, config)).hits).toHaveLength(1)
  expect((await workspaceSearch(root, { query: 'omega', mode: 'literal' }, config)).hits).toStrictEqual([])
})

test('a search that cannot wait answers from the index as it stands and reports progress', async () => {
  await put('ready.md', 'needle ready')
  await workspaceSearch(root, { query: 'needle' }, config)
  for (let index = 0; index < 5; index++) await put(`new-${index}.md`, `needle fresh ${index}`)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const readFile = fs.readFile.bind(fs)
  vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => { await gate; return readFile(...args) })
  const early = await workspaceSearch(root, { query: 'needle' }, { ...config, indexWaitMs: 20 })
  expect(early.hits.map(hit => path.basename(hit.path))).toStrictEqual(['ready.md'])
  expect(early.stats.indexing).toStrictEqual({ done: 0, total: 5 })
  release()
  const done = await workspaceStatus(root, config)
  expect(done.indexing).toBeUndefined()
  const late = await workspaceSearch(root, { query: 'needle' }, { ...config, indexWaitMs: 20 })
  expect(late.hits).toHaveLength(6)
  expect(late.stats.indexing).toBeUndefined()
})

test('a file removed while waiting to be read is forgotten, not reported unreadable', async () => {
  await put('keep.md', 'keep')
  await put('gone.md', 'gone')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const open = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => { await gate; return open(...args) })
  await workspaceSearch(root, { query: 'keep' }, { ...config, indexWaitMs: 0 })
  await fs.rm(at('gone.md'))
  release()
  const status = await workspaceStatus(root, config)
  expect(status).toMatchObject({ total: 1, indexed: 1, failed: 0, failures: [] })
})

test('an index without sizes and times is upgraded without re-extracting unchanged files', async () => {
  await put('plan.md', 'alpha')
  await put('away.md', 'beta')
  await workspaceSearch(root, { query: 'alpha' }, config)
  const db = new DatabaseSync(at('.cooperate/workspace-search.sqlite'))
  db.exec('UPDATE manifest SET size=NULL, mtime=NULL')
  db.close()
  const before = sectionRow('plan.md')
  cloud.add(at('away.md'))
  const result = await workspaceSearch(root, { query: 'alpha beta' }, config)
  expect(result.hits.map(hit => path.basename(hit.path)).sort()).toStrictEqual(['away.md', 'plan.md'])
  expect(sectionRow('plan.md')).toStrictEqual(before)
  expect(result.stats.onlineOnly).toBeUndefined()
})

test('on macOS, only files with no blocks on disk are asked about, and a local one is not cloud-only', async () => {
  await put('local.md', 'x')
  const file = at('local.md')
  await expect(macOnlineOnly([{ path: file, size: 1, blocks: 8 }])).resolves.toStrictEqual(new Set())
  // A local file reported with no blocks: the flag check still says local.
  await expect(macOnlineOnly([{ path: file, size: 1, blocks: 0 }])).resolves.toStrictEqual(new Set())
  await expect(macOnlineOnly([{ path: at('missing.md'), size: 1, blocks: 0 }])).resolves.toStrictEqual(new Set())
  // Inside a cloud storage folder every file is asked about, blocks or not.
  await put('Library/CloudStorage/Drive/notes.md', 'x')
  await expect(macOnlineOnly([{ path: at('Library/CloudStorage/Drive/notes.md'), size: 1, blocks: 8 }])).resolves.toStrictEqual(new Set())
})

test('searching again while files are being read neither recounts nor rereads them', async () => {
  for (let index = 0; index < 5; index++) await put(`new-${index}.md`, `needle ${index}`)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const readFile = fs.readFile.bind(fs)
  const read = vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => { await gate; return readFile(...args) })
  const quick = { ...config, indexWaitMs: 20 }
  expect((await workspaceSearch(root, { query: 'needle' }, quick)).stats.indexing).toStrictEqual({ done: 0, total: 5 })
  expect((await workspaceSearch(root, { query: 'needle' }, quick)).stats.indexing).toStrictEqual({ done: 0, total: 5 })
  release()
  await workspaceStatus(root, config)
  const reads = read.mock.calls.map(([file]) => String(file)).filter(file => file.startsWith(root))
  expect(reads).toHaveLength(5)
  expect(new Set(reads).size).toBe(5)
  expect((await workspaceSearch(root, { query: 'needle' }, quick)).hits).toHaveLength(5)
})

test('an index without the path-to-row map gets one, and removing and changing files still works', async () => {
  await put('plan.md', 'alpha')
  await put('gone.md', 'beta')
  await workspaceSearch(root, { query: 'alpha' }, config)
  const db = new DatabaseSync(at('.cooperate/workspace-search.sqlite'))
  db.exec('DROP TABLE section_rows')
  db.close()
  await fs.rm(at('gone.md'))
  await put('plan.md', 'gamma')
  expect((await workspaceSearch(root, { query: 'beta' }, config)).hits).toStrictEqual([])
  expect((await workspaceSearch(root, { query: 'alpha' }, config)).hits).toStrictEqual([])
  expect((await workspaceSearch(root, { query: 'gamma' }, config)).hits).toHaveLength(1)
  expect((await workspaceSearch(root, { query: 'gamma', mode: 'literal' }, config)).hits).toHaveLength(1)
  const check = new DatabaseSync(at('.cooperate/workspace-search.sqlite'))
  try {
    const sections = check.prepare('SELECT rowid, path FROM sections ORDER BY rowid').all()
    expect(check.prepare('SELECT rowid, path FROM section_rows ORDER BY rowid').all()).toStrictEqual(sections)
  } finally { check.close() }
})
