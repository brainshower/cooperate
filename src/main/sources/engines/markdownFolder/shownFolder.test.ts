// A folder that is only shown reads again only the pages that changed (parsedSources.ts); anything but
// plain, unchanged files makes it read in full. All notes are made up.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { observeShownSource, readMarkdownFolder, trustedFolderFingerprint } from '../../folderObservation'
import { forDisplay, forgetParsedSources } from '../../parsedSources'
import * as safety from '../../fileSafety'
import { markdownFolder } from './markdownFolder'

vi.mock('../../fileSafety', async original => ({ ...await original<typeof safety>() }))
let root: string
const reads: string[] = []
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'shown-notes-')))
  for (const id of ['a', 'b']) writeFileSync(join(root, id + '.md'), `---\nid: ${id}\n---\nBody ${id}`)
  forgetParsedSources()
  reads.length = 0
  const real = safety.readOnce
  vi.spyOn(safety, 'readOnce').mockImplementation(path => { reads.push(path); return real(path) })
})
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })
const contract = { identifier: 'id', fields: { id: { type: 'text' } } }
// A read's signature counts only once the file has settled a while.
const settle = () => { vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000) }

it('T-U-051 trusts pages unchanged since they were read in full, and reads only a changed one', () => {
  settle()
  const full = readMarkdownFolder(root)
  reads.length = 0
  expect(trustedFolderFingerprint(root)).toBeUndefined()
  expect(forDisplay(() => trustedFolderFingerprint(root))).toBe(full.fp)
  expect(reads).toEqual([])
  writeFileSync(join(root, 'b.md'), '---\nid: b\n---\nAnother body')
  const now = forDisplay(() => trustedFolderFingerprint(root))
  expect(reads).toEqual([join(root, 'b.md')])
  expect(now).not.toBe(full.fp)
  expect(now).toBe(readMarkdownFolder(root).fp)
})
it('T-U-051 a link, a page that became one, or a folder that is gone is never trusted', () => {
  settle()
  readMarkdownFolder(root)
  symlinkSync(join(root, 'a.md'), join(root, 'link.md'))
  reads.length = 0
  expect(forDisplay(() => trustedFolderFingerprint(root))).toBeUndefined()
  expect(reads).toEqual([])
  unlinkSync(join(root, 'link.md'))
  expect(forDisplay(() => trustedFolderFingerprint(root))).toBeDefined()
  // A page that stopped being a plain file between the listing and its read.
  writeFileSync(join(root, 'c.md'), 'C')
  vi.mocked(safety.readOnce).mockImplementation(path => ({ path: path + '.moved', bytes: Buffer.from('C'), fp: 'f'.repeat(64), fileId: { device: '1', inode: '1' }, signature: { text: '', mtimeNs: 0n, ctimeNs: 0n } }))
  expect(forDisplay(() => trustedFolderFingerprint(root))).toBeUndefined()
  expect(forDisplay(() => trustedFolderFingerprint(join(root, 'gone')))).toBeUndefined()
})
it('T-U-051 the watcher\'s look at a source: a file is read, a folder by its unchanged pages, or in full', () => {
  settle()
  const full = readMarkdownFolder(root), info = statSync(root, { bigint: true }), fileId = { device: String(info.dev), inode: String(info.ino) }
  reads.length = 0
  expect(observeShownSource(root)).toEqual({ path: root, fp: full.fp, fileId })
  expect(reads).toEqual([])
  expect(observeShownSource(join(root, 'a.md'))).toMatchObject({ path: join(root, 'a.md'), bytes: Buffer.from('---\nid: a\n---\nBody a') })
  symlinkSync(join(root, 'a.md'), join(root, 'link.md'))
  expect(observeShownSource(root)).toEqual(readMarkdownFolder(root))
  const alias = join(root, 'alias'); mkdirSync(alias); rmSync(alias, { recursive: true }); symlinkSync(root, alias)
  unlinkSync(join(root, 'link.md'))
  expect(observeShownSource(alias)).toEqual({ path: root, fp: full.fp, fileId })
})
it('T-U-051 two items on one folder are read by their own contracts, and the summary is what a read, check and snapshot give', () => {
  const one = markdownFolder(root, contract), two = markdownFolder(root, { identifier: 'id', fields: { id: { type: 'text' } }, body: 'text' })
  expect(one.read()[0].fields).toEqual({ id: 'a' })
  expect(two.read()[0].fields).toEqual({ id: 'a', text: 'Body a' })
  expect(one.read()[0].fields).toEqual({ id: 'a' })
  const { key, value } = two.summary()
  expect(key).toBe(two.parsedKey())
  expect(value).toEqual({ rows: two.read(), problems: two.check(), snapshot: two.snapshot() })
})
