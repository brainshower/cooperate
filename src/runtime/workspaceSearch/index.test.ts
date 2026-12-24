import { beforeEach, afterEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { rgPath } from '@vscode/ripgrep'
import { zipSync, strToU8 } from 'fflate'
import { workspaceSearch, workspaceRead, workspaceStatus, workspaceOutline, type WorkspaceSearchConfig } from './index'
import { OfficeParser } from 'officeparser'
import { hyphenatedPdf } from '../extract/fixtures/hyphenatedPdf'
import { columnShapesPdf } from '../extract/fixtures/columnShapesPdf'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
let root: string
let config: WorkspaceSearchConfig
beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('workspace-search-'))
  config = { rgPath, exclusions: ['node_modules'], validate: async file => { const safe = await fs.realpath(file); if (safe !== root && !safe.startsWith(root + path.sep)) throw new Error('outside scope'); return safe } }
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })
async function put(file: string, text: string | Buffer): Promise<void> { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), text) }
function word(body: string): Buffer {
  return Buffer.from(zipSync({ '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'), 'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`) }))
}
const paragraph = (text: string, heading = false) => `<w:p>${heading ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`
test('T-U-010 T-I-010/011/012/014: real FTS stemming, hash reconcile, unchanged parse, remove, failure and single text store', async () => {
  await put('plan.docx', word(paragraph('Plan', true) + paragraph('negotiating contracts')))
  await put('captions.srt', 'contract negotiation')
  await put('bad.doc', 'legacy')
  await put('image.bin', Buffer.from([1, 0, 9]))
  const parse = vi.spyOn(OfficeParser, 'parseOffice')
  const first = await workspaceSearch(root, { query: 'negotiate' }, config)
  expect(first.hits.some(hit => hit.path.endsWith('plan.docx'))).toBe(true)
  expect(first.stats).toMatchObject({ indexed: 2, total: 3, failed: 1, failures: [{ path: path.join(root, 'bad.doc'), reason: 'unsupported-format' }] })
  expect(parse).toHaveBeenCalledTimes(1)
  await workspaceSearch(root, { query: 'contract' }, config)
  expect(parse).toHaveBeenCalledTimes(1)
  await put('plan.docx', word(paragraph('Plan', true) + paragraph('renegotiated zebras')))
  const changed = await workspaceSearch(root, { query: 'zebra' }, config)
  expect(changed.hits).toHaveLength(1)
  expect(parse).toHaveBeenCalledTimes(2)
  await fs.rm(path.join(root, 'plan.docx'))
  expect((await workspaceSearch(root, { query: 'zebra' }, config)).hits).toHaveLength(0)
  const db = new DatabaseSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  expect(db.prepare("SELECT sql FROM sqlite_master WHERE name='sections'").get()!.sql).toContain('porter unicode61')
  expect(db.prepare('PRAGMA table_info(manifest)').all().map(row => row.name)).not.toContain('text')
  db.close()
  expect((await fs.readdir(path.join(root, TEST_PROJECT_DIR))).sort()).toEqual(['.gitignore', 'workspace-search.sqlite'])
})
test('T-U-011/023 T-I-013: exclusions, ignore changes, dot-folders, filters and symlink containment', async () => {
  await put('.gitignore', 'ignored.txt\n')
  for (const file of ['public.txt', 'ignored.txt', '.env', '.secret/private.txt', `${TEST_PROJECT_DIR}/management.txt`, 'node_modules/package.txt']) await put(file, 'needle')
  expect((await workspaceSearch(root, { query: 'needle' }, config)).hits.map(hit => path.basename(hit.path))).toEqual(['public.txt'])
  const all = await workspaceSearch(root, { query: 'needle', respectIgnore: false }, config)
  expect(all.hits.map(hit => path.basename(hit.path)).sort()).toEqual(['.env', 'ignored.txt', 'public.txt'])
  expect((await workspaceSearch(root, { query: 'needle', includes: ['ignored.txt'] }, config)).hits).toHaveLength(0)
  expect((await workspaceSearch(root, { query: 'needle', excludes: ['public.txt'] }, config)).hits).toHaveLength(0)
  await expect(workspaceRead(root, '.secret/private.txt', undefined, config)).rejects.toThrow('outside searchable')
  await fs.symlink(path.join(root, 'public.txt'), path.join(root, 'link.txt'))
  await expect(workspaceRead(root, 'link.txt', undefined, config)).rejects.toThrow('Symlink')
})
test('T-U-020/021/024: relevance grouping, query-relative scores, snippets, pagination and punctuation-safe natural query', async () => {
  await put('multi.docx', word(paragraph('First', true) + paragraph('negotiation '.repeat(60)) + paragraph('Second', true) + paragraph('negotiation')))
  for (let i = 0; i < 21; i++) await put(`document-${String(i).padStart(2, '0')}.txt`, 'negotiation document')
  const result = await workspaceSearch(root, { query: 'negotiation (OR!)' }, config)
  expect(new Set(result.hits.map(hit => hit.path)).size).toBe(20)
  expect(result.cursor).toBe('20')
  for (const hit of result.hits) { expect(hit.score).toBeGreaterThanOrEqual(0); expect(hit.score).toBeLessThanOrEqual(1); expect(hit.snippet.length).toBeLessThanOrEqual(240) }
  const multi = result.hits.filter(hit => hit.path.endsWith('multi.docx'))
  expect(multi).toHaveLength(2)
  expect(result.hits[0].path).toBe(path.join(root, 'multi.docx'))
  const db = new DatabaseSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  const raw = db.prepare("SELECT path,section,bm25(sections) raw FROM sections WHERE sections MATCH 'negotiation' ORDER BY raw,path").all()
  db.close()
  expect(result.hits[0].path).toBe(raw[0].path)
  expect(result.hits[0].score).toBe(1)
  for (const hit of result.hits) {
    const row = raw.find(row => row.path === hit.path && row.section === hit.section)!
    expect(hit.score).toBeCloseTo(Number(row.raw) / Number(raw[0].raw), 12)
    expect(hit.score).toBeGreaterThan(0)
  }
  expect(result.hits.every(hit => !('rank' in hit) && !('raw' in hit))).toBe(true)
  const scores = result.hits.map(hit => hit.score!)
  expect(scores[0]).toBeGreaterThan(scores.at(-1)!)
  const zero = await workspaceSearch(root, { query: 'absenttoken' }, config)
  expect(zero.hits).toEqual([])
  expect(zero.stats).toMatchObject({ indexed: 22, total: 22, failed: 0 })
  const next = await workspaceSearch(root, { query: 'negotiation', cursor: result.cursor }, config)
  expect(new Set(next.hits.map(hit => hit.path)).size).toBe(2)
  expect(next.hits.every(hit => !result.hits.some(old => old.path === hit.path))).toBe(true)
  expect(next.cursor).toBeUndefined()
  const unpaged = await workspaceSearch(root, { query: 'negotiation', limit: 100 }, config)
  expect([...result.hits, ...next.hits]).toEqual(unpaged.hits)
  expect(next.hits[0].score).toBeLessThan(1)
  expect((await workspaceSearch(root, { query: 'negotiation', limit: 100 }, config)).hits).toEqual(unpaged.hits)
  for (const filter of [{ excludes: ['multi.docx'] }, { includes: ['document-*.txt'] }]) {
    const filtered = await workspaceSearch(root, { query: 'negotiation', ...filter }, config)
    expect(filtered.hits[0].score).toBe(1)
    expect(filtered.hits.every(hit => hit.score === 1)).toBe(true)
  }
})
test('T-U-022 T-I-020/021/022: one rg semantics across text and office, direct handle reads, current cached read and stale refresh', async () => {
  await put('a.log', 'alpha Beta\nbetamax\nBETA\nrénovation résumé')
  await put('b.docx', word(paragraph('Plan', true) + paragraph('alpha Beta') + paragraph('betamax') + paragraph('BETA') + paragraph('rénovation résumé')))
  const result = await workspaceSearch(root, { query: 'Beta', mode: 'literal', matchCase: true, wholeWord: true }, config)
  expect(result.hits.map(hit => path.basename(hit.path))).toEqual(['a.log', 'b.docx'])
  const parse = vi.spyOn(OfficeParser, 'parseOffice')
  const office = result.hits[1]
  const read = await workspaceRead(root, office.path, office.section, config)
  expect(read.text).toContain('alpha Beta')
  expect(read.sections).toHaveLength(1)
  expect(parse).not.toHaveBeenCalled()
  expect((await workspaceSearch(root, { query: 'rénovation résumé', mode: 'literal' }, config)).hits).toHaveLength(2)
  expect((await fs.readdir(path.join(root, TEST_PROJECT_DIR))).sort()).toEqual(['.gitignore', 'workspace-search.sqlite'])
  expect((await workspaceSearch(root, { query: '^BETA$', mode: 'regex', matchCase: true }, config)).hits).toHaveLength(2)
  await put('b.docx', word(paragraph('Changed', true) + paragraph('new text')))
  expect((await workspaceRead(root, 'b.docx', undefined, config)).text).toContain('new text')
  expect(parse).toHaveBeenCalledTimes(1)
  await expect(workspaceRead(root, 'b.docx', office.section, config)).rejects.toThrow('Unknown section')
  await expect(workspaceSearch(root, { query: '[', mode: 'regex' }, config)).rejects.toThrow()
})
test('T-U-023/032/033 T-I-030: status and outline reveal failures/sections without body, binary filename hits, and invalid usage', async () => {
  await put('good.txt', 'needle')
  await put('bad.docx', 'broken')
  await put('photo.bin', Buffer.from([0]))
  await expect(workspaceStatus(root, config)).resolves.toMatchObject({ indexed: 1, total: 2, failed: 1, failures: [{ path: path.join(root, 'bad.docx'), reason: 'corrupt' }] })
  await expect(workspaceOutline(root, 'good.txt', config)).resolves.toEqual({ sections: [{ section: 'document', label: 'Document', kind: 'document' }], metadata: { sourcePath: path.join(root, 'good.txt'), format: 'text' } })
  for (const mode of ['rank', 'regex', 'literal', 'filename'] as const) expect((await workspaceSearch(root, { query: 'needle', mode }, config)).stats).toMatchObject({ indexed: 1, total: 2, failed: 1 })
  expect((await workspaceSearch(root, { query: 'photo', mode: 'filename' }, config)).hits[0].path).toBe(path.join(root, 'photo.bin'))
  expect((await workspaceSearch(root, { query: 'photo', mode: 'filename', excludes: ['*.bin'] }, config)).hits).toEqual([])
  await expect(workspaceRead(root, 'photo.bin', undefined, config)).rejects.toThrow('binary')
  await expect(workspaceSearch(root, { query: '' }, config)).rejects.toThrow('empty')
  expect(() => workspaceSearch(root, { query: 'q', limit: 0 }, config)).toThrow('limit')
  expect(() => workspaceSearch(root, { query: 'q', cursor: '-1' }, config)).toThrow('cursor')
})
test('T-I-013 database/management symlink escape rejected and concurrent submits serialize', async () => {
  await put('a.txt', 'needle')
  const [first, second] = await Promise.all([workspaceSearch(root, { query: 'needle' }, config), workspaceSearch(root, { query: 'needle' }, config)])
  expect(first).toEqual(second)
  await fs.rm(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  await fs.symlink(path.join(root, 'a.txt'), path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  await expect(workspaceSearch(root, { query: 'needle' }, config)).rejects.toThrow('database cannot be a symlink')
  await fs.rm(path.join(root, TEST_PROJECT_DIR), { recursive: true })
  await fs.symlink(os.tmpdir(), path.join(root, TEST_PROJECT_DIR))
  await expect(workspaceSearch(root, { query: 'needle' }, config)).rejects.toThrow('directory cannot be a symlink')
})

test('T-U-012 module import starts no implicit scanner; index appears only on explicit submit', async () => {
  await put('a.txt', 'needle')
  await expect(fs.stat(path.join(root, TEST_PROJECT_DIR))).rejects.toMatchObject({ code: 'ENOENT' })
  await workspaceSearch(root, { query: 'needle' }, config)
  expect((await fs.stat(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))).isFile()).toBe(true)
})

test('T-I-021 late matches in long plain/office lines retain match-centered snippets, including zero-width regex', async () => {
  const text = '界'.repeat(2100) + ' needle résumé'
  await put('a.txt', text)
  await put('b.docx', word(paragraph(text)))
  const result = await workspaceSearch(root, { query: 'needle', mode: 'literal', wholeWord: true }, config)
  expect(result.hits).toHaveLength(2)
  expect((await workspaceSearch(root, { query: 'needle\\s+résumé', mode: 'regex', wholeWord: true }, config)).hits).toHaveLength(2)
  expect(result.hits.every(hit => hit.snippet.includes('needle') && hit.snippet.length <= 240)).toBe(true)
  // The hit carries the match's real 1-based column on the source
  // line (2100 characters, a space, then the match → 2102), not a column
  // measured on the windowed snippet (which would be 61).
  expect(result.hits.map(hit => hit.column)).toEqual([2102, 2102])
  expect(result.hits.every(hit => hit.snippet.indexOf('needle') === 60)).toBe(true)
  expect((await workspaceSearch(root, { query: '^', mode: 'regex' }, config)).hits).toHaveLength(2)
})

test('T-I-003/012/030: protected, corrupt and legacy failures persist while valid documents remain searchable', async () => {
  await put('protected.pdf', await fs.readFile(new URL('../extract/fixtures/password-required.pdf', import.meta.url)))
  await put('corrupt.docx', 'not an archive')
  await put('legacy.doc', 'legacy')
  await put('valid.docx', word(paragraph('continuation needle')))
  const result = await workspaceSearch(root, { query: 'needle' }, config)
  expect(result.hits.map(hit => path.basename(hit.path))).toEqual(['valid.docx'])
  expect(result.stats).toMatchObject({ indexed: 1, total: 4, failed: 3 })
  expect(result.stats.failures).toEqual(expect.arrayContaining([
    { path: path.join(root, 'protected.pdf'), reason: 'password-protected' },
    { path: path.join(root, 'corrupt.docx'), reason: 'corrupt' },
    { path: path.join(root, 'legacy.doc'), reason: 'unsupported-format' },
  ]))
  expect((await workspaceStatus(root, config)).failures).toEqual(result.stats.failures)
  const db = new DatabaseSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  expect(db.prepare("SELECT state FROM manifest WHERE state = 'failed'").all()).toHaveLength(3)
  db.close()
})

test('T-U-011/023 T-I-013: filename positive includes cannot reintroduce ignored corpus entries; no-ignore admits them and retains hard exclusions', async () => {
  await put('.gitignore', 'ignored.txt\n')
  await put('ignored.txt', 'needle')
  await put('public.txt', 'needle')
  await put('photo.bin', Buffer.from([0, 1]))
  await put('node_modules/package.txt', 'needle')
  await put('.private/secret.txt', 'needle')
  await put(`${TEST_PROJECT_DIR}/management.txt`, 'needle')
  const options = { query: 'ignored', mode: 'filename' as const, includes: ['ignored.txt'] }
  const ignored = await workspaceSearch(root, options, config)
  expect(ignored.hits).toEqual([])
  expect(ignored.stats).toMatchObject({ indexed: 1, total: 1, failed: 0 })
  expect((await workspaceSearch(root, { ...options, respectIgnore: false }, config)).hits.map(hit => hit.path)).toEqual([path.join(root, 'ignored.txt')])
  for (const file of ['node_modules/package.txt', '.private/secret.txt', `${TEST_PROJECT_DIR}/management.txt`]) {
    const result = await workspaceSearch(root, { query: path.basename(file), mode: 'filename', includes: [file], respectIgnore: false }, config)
    expect(result.hits).toEqual([])
  }
  expect((await workspaceSearch(root, { query: 'photo', mode: 'filename', includes: ['*.bin'] }, config)).hits.map(hit => hit.path)).toEqual([path.join(root, 'photo.bin')])
})


test('T-U-003 T-I-013: sparse binary over 2 GiB is sniffed and skipped on cold and warm searches', async () => {
  await put('video.dat', Buffer.from([0]))
  await fs.truncate(path.join(root, 'video.dat'), Math.ceil(2.2 * 1024 ** 3))
  await put('ok.txt', 'needle')
  const read = vi.spyOn(fs, 'readFile')
  for (let i = 0; i < 2; i++) {
    await expect(workspaceStatus(root, config)).resolves.toEqual({ total: 1, indexed: 1, failed: 0, failures: [] })
  }
  expect(read.mock.calls.some(([file]) => file === path.join(root, 'video.dat'))).toBe(false)
  expect((await workspaceSearch(root, { query: 'video', mode: 'filename' }, config)).hits).toHaveLength(1)
  await put('video.dat', 'now searchable text')
  expect((await workspaceSearch(root, { query: 'searchable' }, config)).hits).toHaveLength(1)
})

test('T-I-013 oversized text has a defined size failure rather than unreadable', async () => {
  await put('large.txt', Buffer.alloc(8192, 65))
  await fs.truncate(path.join(root, 'large.txt'), 65 * 1024 ** 2)
  const read = vi.spyOn(fs, 'readFile')
  expect((await workspaceStatus(root, config)).failures).toEqual([{ path: path.join(root, 'large.txt'), reason: 'file-too-large' }])
  expect(read.mock.calls.some(([file]) => file === path.join(root, 'large.txt'))).toBe(false)
})


test('T-E-002 T-U-033: relative and aliased absolute reads/outline work through a symlinked workspace root', async () => {
  await put('doc.txt', 'alias needle')
  const alias = root + '-alias'
  await fs.symlink(root, alias, 'dir')
  try {
    const search = await workspaceSearch(alias, { query: 'needle' }, config)
    expect(search.hits[0].path).toBe(path.join(root, 'doc.txt'))
    for (const file of ['doc.txt', path.join(alias, 'doc.txt'), search.hits[0].path]) {
      await expect(workspaceRead(alias, file, undefined, config)).resolves.toMatchObject({ text: 'alias needle', sourcePath: path.join(root, 'doc.txt') })
      await expect(workspaceOutline(alias, file, config)).resolves.toMatchObject({ metadata: { sourcePath: path.join(root, 'doc.txt') }, sections: [{ section: 'document' }] })
    }
    await fs.symlink(path.join(root, 'doc.txt'), path.join(root, 'link.txt'))
    await expect(workspaceRead(alias, path.join(alias, 'link.txt'), undefined, config)).rejects.toThrow('Symlink')
    await put('.private/doc.txt', 'hidden')
    await expect(workspaceRead(alias, '.private/doc.txt', undefined, config)).rejects.toThrow('outside searchable')
    await expect(workspaceRead(alias, '../outside.txt', undefined, config)).rejects.toThrow('outside searchable')
  } finally { await fs.unlink(alias) }
})


test('T-I-001 words separated by DOCX breaks/tabs rank separately and formatted split runs stay intact', async () => {
  await put('breaks.docx', word('<w:p><w:r><w:t>alphaword</w:t><w:br/><w:t>betaword</w:t><w:tab/><w:t>gammaword</w:t><w:cr/><w:t>deltaword</w:t></w:r><w:r><w:t> nego</w:t></w:r><w:r><w:t>ti</w:t></w:r><w:r><w:t>ation</w:t></w:r></w:p>'))
  for (const query of ['alphaword', 'betaword', 'gammaword', 'deltaword', 'negotiation']) {
    expect((await workspaceSearch(root, { query }, config)).hits.map(hit => path.basename(hit.path))).toEqual(['breaks.docx'])
  }
  expect((await workspaceSearch(root, { query: 'betaword\tgammaword', mode: 'literal' }, config)).hits).toHaveLength(1)
})

test('an older extraction cache is rebuilt even when source hashes are unchanged', async () => {
  await put('plan.docx', word(paragraph('Current extraction')))
  await workspaceSearch(root, { query: 'Current' }, config)
  const db = new DatabaseSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  db.exec("UPDATE sections SET text='Obsolete extraction'; PRAGMA user_version=0;")
  db.close()
  const result = await workspaceSearch(root, { query: 'Current' }, config)
  expect(result.hits).toHaveLength(1)
  expect((await workspaceRead(root, 'plan.docx', undefined, config)).text).toContain('Current extraction')
})

// Asserted through search, not read. A repaired string that never
// reached the index would still fail here.
test('a word hyphenated across a PDF line break is found whole; compounds, column ends and page ends are not joined', async () => {
  await put('hyphenated.pdf', hyphenatedPdf())
  const hits = async (query: string, mode?: 'literal') => (await workspaceSearch(root, { query, mode }, config)).hits.map(hit => hit.section)
  await expect(hits('collection')).resolves.toEqual(['p1'])
  await expect(hits('collection', 'literal')).resolves.toEqual(['p1'])
  // Genuine compound: the hyphen survives and the halves stay separate words.
  await expect(hits('serious cross-site', 'literal')).resolves.toEqual(['p1'])
  await expect(hits('site')).resolves.toEqual(['p1'])
  await expect(hits('crosssite')).resolves.toEqual([])
  // Page end: the continuation is on the next page, not the next line.
  await expect(hits('quartermaster')).resolves.toEqual([])
  await expect(hits('quarter')).resolves.toEqual(['p1'])
  await expect(hits('master')).resolves.toEqual(['p2'])
  // Column end: the continuation is in the next column, not the next line.
  await expect(hits('zebrafish')).resolves.toEqual([])
  await expect(hits('zebra')).resolves.toEqual(['p2'])
  await expect(hits('fish')).resolves.toEqual(['p2'])
})

// A column beside figure labels, a pull quote or short reference lines
// is still a column. Asserted through search: merged rows weld `har-` to `ern`.
test('two columns beside a figure, a pull quote or short reference lines are read column by column', async () => {
  await put('shapes.pdf', columnShapesPdf())
  const hits = async (query: string, mode?: 'literal') => (await workspaceSearch(root, { query, mode }, config)).hits.map(hit => hit.section)
  await expect(hits('lantern', 'literal')).resolves.toEqual(['p1'])
  await expect(hits('harbour', 'literal')).resolves.toEqual(['p1'])
  await expect(hits('harern', 'literal')).resolves.toEqual([])
  await expect(hits('semaphore', 'literal')).resolves.toEqual(['p2'])
  await expect(hits('navigation', 'literal')).resolves.toEqual(['p3'])
  await expect(hits('estuaries', 'literal')).resolves.toEqual(['p3'])
  await expect(hits('estution', 'literal')).resolves.toEqual([])
  const text = (await workspaceRead(root, 'shapes.pdf', undefined, config)).text
  expect(text).toContain('Each station kept a tall semaphore\nmast on the highest ground.\nWatchers logged')
  expect(text).toContain('Lighthouses are\npatient, steady\nneighbours to a\nrestless ocean.')
})

// pdf.js reports the word space that the run geometry is too tight to show.
test('words set as separate tightly spaced PDF runs keep their word spaces', async () => {
  await put('shapes.pdf', columnShapesPdf())
  const hits = async (query: string) => (await workspaceSearch(root, { query, mode: 'literal' }, config)).hits.map(hit => hit.section)
  await expect(hits('beacon repairs')).resolves.toEqual(['p4'])
  await expect(hits('radiobeaconrepairs')).resolves.toEqual([])
})

// FTS indexes `verdigris20` as one token, so the cited word needs the space.
test('a word followed by a raised citation marker is found by ranked and whole-word literal search', async () => {
  await put('shapes.pdf', columnShapesPdf())
  const hits = async (options: Omit<Parameters<typeof workspaceSearch>[1], 'includes'>) => (await workspaceSearch(root, options, config)).hits.map(hit => hit.section)
  await expect(hits({ query: 'Verdigris' })).resolves.toEqual(['p4'])
  await expect(hits({ query: 'Verdigris', mode: 'literal', wholeWord: true })).resolves.toEqual(['p4'])
  await expect(hits({ query: 'Verdigris20', mode: 'literal' })).resolves.toEqual([])
  // Full size on the baseline: an identifier, not a marker.
  await expect(hits({ query: 'GRID7', mode: 'literal', wholeWord: true })).resolves.toEqual(['p4'])
})

test('an index built before citation markers were set apart is rebuilt although source hashes are unchanged', async () => {
  await put('shapes.pdf', columnShapesPdf())
  await workspaceSearch(root, { query: 'keeper' }, config)
  const db = new DatabaseSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  db.exec("UPDATE sections SET text='Notes cite the Verdigris20 signal survey'; PRAGMA user_version=3;")
  db.close()
  expect((await workspaceSearch(root, { query: 'Verdigris' }, config)).hits.map(hit => hit.section)).toEqual(['p4'])
})

test('an index built before two-column reading is rebuilt although source hashes are unchanged', async () => {
  await put('shapes.pdf', columnShapesPdf())
  await workspaceSearch(root, { query: 'keeper' }, config)
  const db = new DatabaseSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  db.exec("UPDATE sections SET text='the brass lant- Boats waited outside the old harern'; PRAGMA user_version=2;")
  db.close()
  expect((await workspaceSearch(root, { query: 'lantern', mode: 'literal' }, config)).hits.map(hit => hit.section)).toEqual(['p1'])
})

test('a word broken inside a hyphenated compound is found whole; state-of-the-art keeps its hyphen', async () => {
  await put('shapes.pdf', columnShapesPdf())
  const hits = async (query: string) => (await workspaceSearch(root, { query, mode: 'literal' }, config)).hits.map(hit => hit.section)
  await expect(hits('guided')).resolves.toEqual(['p4'])
  await expect(hits('the keeper-guided')).resolves.toEqual(['p4'])
  await expect(hits('the state-of-the-art')).resolves.toEqual(['p4'])
  await expect(hits('theart')).resolves.toEqual([])
})

test('an index built before de-hyphenation is rebuilt although source hashes are unchanged', async () => {
  await put('hyphenated.pdf', hyphenatedPdf())
  await workspaceSearch(root, { query: 'museum' }, config)
  const db = new DatabaseSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-search.sqlite`))
  db.exec("UPDATE sections SET text='every col- lection of field notes'; PRAGMA user_version=1;")
  db.close()
  expect((await workspaceSearch(root, { query: 'collection' }, config)).hits.map(hit => hit.section)).toEqual(['p1'])
})
