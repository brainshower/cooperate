// Tests for the records-file engine (JSON and YAML): reading nested values, surgical writes that
// keep the file's layout and every key the contract doesn't know, identifier matching, file
// fields, and the safe-write steps. Plain node: `node kit/json/json-connector.test.mjs`.
import { URL } from 'node:url'
import { it as test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync, statSync, chmodSync, mkdirSync, symlinkSync, lstatSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, basename } from 'node:path'
import YAML from 'yaml'
import { jsonConnector } from './recordsFile'
import { runAction } from '../../../actions/runner'
import { englishT } from '../../../../shared/i18n'
import { fileDiff } from '../../../../test/fileDiff'

const ROOT = resolve(new URL('../fixtures', import.meta.url).pathname)
const work = mkdtempSync(join(tmpdir(), 'json-connector-test-'))
const throwsCode = (fn, code) => assert.rejects(async () => fn(), (e) => { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return true })
const noCopyLeft = () => assert.deepEqual(readdirSync(work).filter(f => f.endsWith('.tmp')), [], 'no copy left behind')

const sample = readFileSync(join(ROOT, 'samples/books/books.json'), 'utf8')
const data = JSON.parse(sample)
assert.equal(sample, JSON.stringify(data, null, 2) + '\n', 'the sample is JSON.stringify with 2 spaces and a final newline')
// The same books as YAML, as a reading app keeps them: a comment line, block lists indented
// under their keys. Written out here, not by the yaml library the engine uses.
const yamlText = [
  '# Reading list, kept by the reading app',
  'version: 2',
  'updated: 2026-11-20',
  'books:',
  '  - isbn: 978-0-00-000001-1',
  '    title: The Quiet Orchard',
  '    authors:',
  '      - name: Mara Ellison',
  '    year: 2019',
  '    status: read',
  '    rating: 4',
  '    tags:',
  '      - fiction',
  '  - isbn: 978-0-00-000002-8',
  '    title: Maps of Small Rivers',
  '    authors:',
  '      - name: Tobias Wren',
  '      - name: Ines Calder',
  '    year: 2022',
  '    status: reading',
  '    tags:',
  '      - nature',
  '      - essays',
  '  - isbn: 978-0-00-000003-5',
  '    title: Practical Bookbinding',
  '    authors:',
  '      - name: Hal Prentice',
  '    year: 2015',
  '    status: to-read',
  '    tags: []',
  '',
].join('\n')


const contract = (over = {}, fieldsOver = {}) => ({
  format: 'json', records: 'books', identifier: 'isbn', normalize: 'digits',
  fields: {
    isbn: { path: 'isbn', type: 'text', required: true },
    title: { path: 'title', type: 'text', required: true },
    authors: { path: 'authors[].name', type: 'list', of: 'text', required: true },
    year: { path: 'year', type: 'number', whole: true },
    status: { path: 'status', type: 'choice', allowed: ['to-read', 'reading', 'read'], required: true },
    rating: { path: 'rating', type: 'number', min: 1, max: 5, whole: true },
    tags: { path: 'tags', type: 'list', of: 'text' },
    ...fieldsOver,
  },
  fileFields: { updated: { path: 'updated', type: 'date', onWrite: 'today' } },
  check: { path: 'version', equals: 2 },
  ...over,
})
const yamlContract = (over = {}, fieldsOver = {}) => contract({ format: 'yaml', ...over }, fieldsOver)
let n = 0
function fresh(text = sample, c = contract(), ext = c.format === 'yaml' ? 'yaml' : 'json') {
  const p = join(work, `books-${++n}.${ext}`); writeFileSync(p, text)
  return { p, c: jsonConnector(p, c) }
}
const TODAY = '2026-11-25'
const yamlUpdated = { line: 3, removed: ['updated: 2026-11-20\n'], added: [`updated: ${TODAY}\n`] }
const with_ = (f) => { const d = globalThis.structuredClone(data); f(d); return d }
const book = (d, i) => d.books[i]
// The text of record i in a 2-space JSON file, as JSON.stringify lays it out.
const recordText = (d, i) => JSON.stringify(d.books[i], null, 2).split('\n').join('\n    ')

globalThis.console.log('Records-file connector (JSON and YAML)')

test('reads the books, with authors[].name as a list and absent keys as empty', async () => {
  const { c } = fresh()
  const rows = c.read()
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0], { id: '978-0-00-000001-1', fields: { isbn: '978-0-00-000001-1', title: 'The Quiet Orchard', authors: ['Mara Ellison'], year: 2019, status: 'read', rating: 4, tags: ['fiction'] } })
  assert.deepEqual(rows[1].fields.authors, ['Tobias Wren', 'Ines Calder'])
  assert.equal(rows[1].fields.rating, null, 'no rating key reads as empty')
  assert.deepEqual(rows[2].fields.tags, [], 'an empty list stays a list')
  assert.deepEqual(c.check(), [])
  assert.deepEqual(Object.keys(c.snapshot()), ['978-0-00-000001-1', '978-0-00-000002-8', '978-0-00-000003-5'])
  assert.deepEqual(c.fileFields(), { updated: '2026-11-20' })
  assert.equal(c.spec().kind, 'records-file')
  assert.deepEqual(c.allowed(), { status: ['to-read', 'reading', 'read'] })
  assert.deepEqual(c.discover().keys, ['isbn', 'title', 'authors', 'year', 'status', 'rating', 'tags'])
})

test('reads the YAML version the same way', async () => {
  const { c } = fresh(yamlText, yamlContract())
  assert.deepEqual(c.read(), [
    { id: '978-0-00-000001-1', fields: { isbn: '978-0-00-000001-1', title: 'The Quiet Orchard', authors: ['Mara Ellison'], year: 2019, status: 'read', rating: 4, tags: ['fiction'] } },
    { id: '978-0-00-000002-8', fields: { isbn: '978-0-00-000002-8', title: 'Maps of Small Rivers', authors: ['Tobias Wren', 'Ines Calder'], year: 2022, status: 'reading', rating: null, tags: ['nature', 'essays'] } },
    { id: '978-0-00-000003-5', fields: { isbn: '978-0-00-000003-5', title: 'Practical Bookbinding', authors: ['Hal Prentice'], year: 2015, status: 'to-read', rating: null, tags: [] } },
  ])
  assert.deepEqual(c.check(), [])
  assert.deepEqual(c.fileFields(), { updated: '2026-11-20' })
})

test('a set changes only the given keys, keeps every other byte, and sets updated to today', async () => {
  const { p, c } = fresh(); c.read()
  const out = await c.write([{ op: 'set', id: '978-0-00-000002-8', fields: { status: 'read', rating: 5 } }], { today: TODAY })
  assert.deepEqual(out, { changed: ['978-0-00-000002-8'] })
  const after = readFileSync(p, 'utf8')
  // status stays where it was; rating, which the book didn't have, goes at the end of the book.
  const expected = with_(d => { d.updated = TODAY; book(d, 1).status = 'read'; book(d, 1).rating = 5 })
  assert.equal(after, JSON.stringify(expected, null, 2) + '\n')
  assert.ok(after.includes(recordText(data, 0)) && after.includes(recordText(data, 2)), 'the other books are byte for byte the same')
  assert.deepEqual(Object.keys(JSON.parse(after).books[1]), ['isbn', 'title', 'authors', 'year', 'status', 'tags', 'rating'])
  // A key the book already has changes in place.
  await c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 2 } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), JSON.stringify(with_(d => { d.updated = TODAY; book(d, 1).status = 'read'; book(d, 1).rating = 5; book(d, 0).rating = 2 }), null, 2) + '\n')
})

test('without { today }, updated is today\'s local date', async () => {
  const { p, c } = fresh(); c.read()
  await c.write([{ op: 'set', id: '978-0-00-000003-5', fields: { status: 'reading' } }])
  const now = new Date(); const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).updated, local)
})

test('an add appends a book with the contract\'s keys in field order, and no rating key when none is given', async () => {
  const { p, c } = fresh(); c.read()
  const out = await c.write([{ op: 'add', fields: { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: ['Ana Ruiz', 'Bo Lind'], year: 2024, status: 'to-read', tags: ['history'] } }], { today: TODAY })
  assert.deepEqual(out, { changed: ['978-0-00-000004-2'] })
  const after = readFileSync(p, 'utf8')
  const added = { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: [{ name: 'Ana Ruiz' }, { name: 'Bo Lind' }], year: 2024, status: 'to-read', tags: ['history'] }
  assert.equal(after, JSON.stringify(with_(d => { d.updated = TODAY; d.books.push(added) }), null, 2) + '\n')
  assert.ok(!('rating' in JSON.parse(after).books[3]), 'no rating key, not "rating": null')
  assert.ok(Object.keys(c.snapshot()).includes(out.changed[0]), 'changed uses the snapshot\'s id form')
})

test('a remove drops just that book', async () => {
  const { p, c } = fresh(); c.read()
  assert.deepEqual(await c.write([{ op: 'remove', id: '978-0-00-000002-8' }], { today: TODAY }), { changed: ['978-0-00-000002-8'] })
  assert.equal(readFileSync(p, 'utf8'), JSON.stringify(with_(d => { d.updated = TODAY; d.books.splice(1, 1) }), null, 2) + '\n')
  // The last one, and then all of them: an empty list is written as [].
  await c.write([{ op: 'remove', id: '978-0-00-000003-5' }], { today: TODAY })
  await c.write([{ op: 'remove', id: '978-0-00-000001-1' }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), JSON.stringify(with_(d => { d.updated = TODAY; d.books = [] }), null, 2) + '\n')
  // And an add to an empty list lays the book out in the file's indent.
  await c.write([{ op: 'add', fields: { isbn: '1', title: 'T', authors: ['A'], status: 'read' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), JSON.stringify(with_(d => { d.updated = TODAY; d.books = [{ isbn: '1', title: 'T', authors: [{ name: 'A' }], status: 'read' }] }), null, 2) + '\n')
})

test('ISBNs match with and without hyphens; changed keeps the file\'s form', async () => {
  const { p, c } = fresh(); c.read()
  const out = await c.write([{ op: 'set', id: '9780000000011', fields: { rating: 5 } }], { today: TODAY })
  assert.deepEqual(out, { changed: ['978-0-00-000001-1'] })
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).books[0].rating, 5)
  await c.write([{ op: 'remove', id: ' 978 0 00 000003 5 ' }], { today: TODAY })
  assert.equal(c.read().length, 2)
  await throwsCode(() => c.write([{ op: 'add', fields: { isbn: '9780000000028', title: 'Again', authors: ['X'], status: 'read' } }]), 'duplicate')
  // With "case", hyphens count.
  const plain = fresh(sample, contract({ normalize: 'case' })); plain.c.read()
  await throwsCode(() => plain.c.write([{ op: 'set', id: '9780000000011', fields: { rating: 5 } }]), 'not-found')
  await plain.c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 5 } }], { today: TODAY })
})

test('a duplicate is refused: an add of a book that\'s there, and a set that makes two the same', async () => {
  const { p, c } = fresh(); c.read()
  await throwsCode(() => c.write([{ op: 'add', fields: { isbn: '978-0-00-000001-1', title: 'Twin', authors: ['X'], status: 'read' } }]), 'duplicate')
  await throwsCode(() => c.write([{ op: 'set', id: '978-0-00-000002-8', fields: { isbn: '9780000000011' } }]), 'contract')
  assert.equal(readFileSync(p, 'utf8'), sample)
  noCopyLeft()
  // A file that already has the same ISBN twice (written two ways) is flagged by check.
  const twice = with_(d => { d.books[2].isbn = '9780000000011' })
  const t = fresh(JSON.stringify(twice, null, 2) + '\n')
  assert.deepEqual(t.c.check(), [
    { id: '978-0-00-000001-1', row: 0, field: 'isbn', problem: englishT('engines:shared.usedTwice') },
    { id: '9780000000011', row: 2, field: 'isbn', problem: englishT('engines:shared.usedTwice') },
  ])
  t.c.read()
  await throwsCode(() => t.c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 5 } }]), 'duplicate')
  // But a write elsewhere isn't blocked by a duplicate that was there before.
  await t.c.write([{ op: 'set', id: '978-0-00-000002-8', fields: { status: 'read' } }], { today: TODAY })
})

test('a version that isn\'t 2 is a contract error, and check reports it', async () => {
  const v3 = sample.replace('"version": 2', '"version": 3')
  const { p, c } = fresh(v3)
  assert.throws(() => c.read(), (e) => e.code === 'contract' && e.message.includes(englishT('engines:records.checkMismatch', { expected: '2', found: '3' })))
  assert.deepEqual(c.check(), [{ id: null, field: 'version', problem: englishT('engines:records.checkMismatch', { expected: '2', found: '3' }) }])
  await throwsCode(() => c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 5 } }]), 'contract')
  assert.equal(readFileSync(p, 'utf8'), v3)
  const none = fresh(sample.replace('"version": 2,\n  ', ''))
  assert.throws(() => none.c.read(), (e) => e.code === 'contract' && e.message === `${basename(none.p)} isn't the file the contract was written for: version must be 2, and the file has null.`)
})

test('keys the contract doesn\'t know are kept, in the books and at the top level', async () => {
  const extra = with_(d => {
    d.app = { theme: 'dark', lastOpened: '2026-11-21T08:00:00Z' }
    book(d, 1).shelf = 'B2'; book(d, 1).authors[1].role = 'illustrator'; book(d, 1).notes = { private: true }
    book(d, 0).progress = 1.0
  })
  // The other app writes 1.0 and an escaped character, which JSON.stringify wouldn't.
  const text = JSON.stringify(extra, null, 2).replace('"progress": 1', '"progress": 1.0').replace('"B2"', '"B\\u0032"') + '\n'
  const { p, c } = fresh(text); c.read()
  await c.write([{ op: 'set', id: '978-0-00-000002-8', fields: { status: 'read', authors: ['Ines Calder', 'Tobias Wren', 'New Person'] } }], { today: TODAY })
  const after = readFileSync(p, 'utf8')
  assert.ok(after.includes('"progress": 1.0'), 'an untouched book keeps its text')
  assert.ok(after.includes('"shelf": "B\\u0032"'), 'an untouched key in a changed book keeps its text')
  const got = JSON.parse(after)
  assert.deepEqual(got.app, extra.app)
  assert.deepEqual(Object.keys(got), ['version', 'updated', 'books', 'app'])
  assert.deepEqual(Object.keys(got.books[1]), ['isbn', 'title', 'authors', 'year', 'status', 'tags', 'shelf', 'notes'])
  assert.deepEqual(got.books[1].notes, { private: true })
  // Authors keep the object they came from, with its role.
  assert.deepEqual(got.books[1].authors, [{ name: 'Ines Calder', role: 'illustrator' }, { name: 'Tobias Wren' }, { name: 'New Person' }])
})

test('indentation is kept: 2 spaces, 4 spaces and tabs; and a one-line file; CRLF and no final newline', async () => {
  const plan = [
    { op: 'set', id: '978-0-00-000003-5', fields: { status: 'read', rating: 3, tags: ['craft', 'how-to'] } },
    { op: 'add', fields: { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: ['Ana Ruiz'], status: 'to-read' } },
  ]
  const expected = with_(d => { d.updated = TODAY; Object.assign(book(d, 2), { status: 'read', tags: ['craft', 'how-to'], rating: 3 }); d.books.push({ isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: [{ name: 'Ana Ruiz' }], status: 'to-read' }) })
  for (const [unit, end, eol] of [[2, '\n', '\n'], [4, '\n', '\n'], ['\t', '\n', '\n'], [4, '', '\n'], [2, '\r\n', '\r\n'], [0, '', '\n']]) {
    const lay = (d) => (unit === 0 ? JSON.stringify(d) : JSON.stringify(d, null, unit).split('\n').join(eol)) + end
    const { p, c } = fresh(lay(data)); c.read()
    await c.write(plan, { today: TODAY })
    assert.equal(readFileSync(p, 'utf8'), lay(expected), `indent ${JSON.stringify(unit)}, ending ${JSON.stringify(end)}`)
  }
})

test('an empty value: left out by default, written as null with "absent": "null"', async () => {
  const { p, c } = fresh(); c.read()
  await c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: null, year: undefined } }], { today: TODAY })
  const got = JSON.parse(readFileSync(p, 'utf8')).books[0]
  assert.ok(!('rating' in got) && !('year' in got), 'clearing removes the key')
  const nul = fresh(sample, contract({}, { rating: { path: 'rating', type: 'number', min: 1, max: 5, whole: true, absent: 'null' } })); nul.c.read()
  await nul.c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: null } }, { op: 'add', fields: { isbn: '5', title: 'T', authors: ['A'], status: 'read' } }], { today: TODAY })
  const books = JSON.parse(readFileSync(nul.p, 'utf8')).books
  assert.equal(books[0].rating, null)
  assert.deepEqual(Object.keys(books[3]), ['isbn', 'title', 'authors', 'status', 'rating'])
})

test('nested paths read and write; a list at the top of the file; a dotted records path', async () => {
  const nested = { meta: { version: 2 }, library: { books: [{ isbn: '1', info: { title: 'A' }, status: 'read' }] } }
  const c0 = { format: 'json', records: 'library.books', identifier: 'isbn', check: { path: 'meta.version', equals: 2 }, fields: { isbn: { path: 'isbn', type: 'text' }, title: { path: 'info.title', type: 'text' }, sub: { path: 'info.sub', type: 'text' } } }
  const { p, c } = fresh(JSON.stringify(nested, null, 2), c0); c.read()
  await c.write([{ op: 'set', id: '1', fields: { title: 'B', sub: 'S' } }, { op: 'add', fields: { isbn: '2', title: 'C' } }])
  assert.equal(readFileSync(p, 'utf8'), JSON.stringify({ meta: { version: 2 }, library: { books: [{ isbn: '1', info: { title: 'B', sub: 'S' }, status: 'read' }, { isbn: '2', info: { title: 'C' } }] } }, null, 2))
  const top = fresh(JSON.stringify(data.books, null, 2) + '\n', contract({ records: '', fileFields: {}, check: undefined })); top.c.read()
  await top.c.write([{ op: 'remove', id: '978-0-00-000001-1' }])
  assert.equal(readFileSync(top.p, 'utf8'), JSON.stringify(data.books.slice(1), null, 2) + '\n')
})

test('YAML: a set keeps the comment, the other books\' bytes, and changes updated in place', async () => {
  const { p, c } = fresh(yamlText, yamlContract()); c.read()
  const out = await c.write([{ op: 'set', id: '9780000000028', fields: { status: 'read', rating: 5 } }], { today: TODAY })
  assert.deepEqual(out, { changed: ['978-0-00-000002-8'] })
  assert.deepEqual(fileDiff(yamlText, readFileSync(p)), [
    yamlUpdated,
    { line: 20, removed: ['    status: reading\n'], added: ['    status: read\n'] },
    { line: 24, removed: [], added: ['    rating: 5\n'] },
  ])
})

test('YAML: comments and styles the library wouldn\'t write are kept, in untouched and touched books', async () => {
  const hand = [
    '# Reading list, kept by the reading app',
    'version: 2',
    "updated: '2026-11-20'   # set by the app",
    'books:',
    '- isbn: "978-0-00-000001-1"',
    '  title: The Quiet Orchard',
    '  authors: [{name: Mara Ellison}]',
    '  year: 2019',
    '  status: read     # finished in March',
    '  rating: 4',
    '  tags: [fiction]',
    '',
    '# Borrowed from the library',
    '- isbn: "978-0-00-000002-8"',
    '  title: Maps of Small Rivers',
    '  authors:',
    '  - name: Tobias Wren',
    '  - name: Ines Calder',
    '  year: 2022',
    '  status: reading  # halfway',
    '  tags: [nature, essays]',
    '- isbn: "978-0-00-000003-5"',
    '  title: Practical Bookbinding',
    '  authors: [{name: Hal Prentice}]',
    '  year: 2015',
    '  status: to-read',
    '  tags: []',
    '# end of list',
    '',
  ].join('\n')
  const { p, c } = fresh(hand, yamlContract()); c.read()
  await c.write([{ op: 'set', id: '978-0-00-000002-8', fields: { status: 'read', rating: 5 } }, { op: 'add', fields: { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: ['Ana Ruiz'], status: 'to-read' } }], { today: TODAY })
  const after = readFileSync(p, 'utf8')
  const lines = after.split('\n')
  assert.equal(lines[2], "updated: '2026-11-25'   # set by the app", 'quotes and comment kept')
  assert.equal(after.slice(0, after.indexOf('# Borrowed')), hand.slice(0, hand.indexOf('# Borrowed')).replace('2026-11-20', TODAY), 'everything before the changed book is the same')
  assert.ok(after.includes('  status: read  # halfway\n'), 'a changed value keeps its comment and the spacing before it')
  assert.ok(after.includes('  tags: [nature, essays]\n'), 'a flow list in a changed book stays a flow list')
  assert.ok(after.includes(hand.slice(hand.indexOf('- isbn: "978-0-00-000003-5"'), hand.indexOf('# end of list'))), 'the untouched book after it is byte for byte the same')
  assert.ok(after.endsWith('# end of list\n'))
  assert.deepEqual(YAML.parse(after).books[3], { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: [{ name: 'Ana Ruiz' }], status: 'to-read' })
  assert.deepEqual(c.check(), [])
})

test('YAML: an add and a remove', async () => {
  const { p, c } = fresh(yamlText, yamlContract()); c.read()
  await c.write([{ op: 'remove', id: '978-0-00-000001-1' }, { op: 'add', fields: { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: ['Ana Ruiz'], status: 'to-read' } }], { today: TODAY })
  assert.deepEqual(fileDiff(yamlText, readFileSync(p)), [
    yamlUpdated,
    { line: 5, added: [], removed: ['  - isbn: 978-0-00-000001-1\n', '    title: The Quiet Orchard\n', '    authors:\n', '      - name: Mara Ellison\n', '    year: 2019\n', '    status: read\n', '    rating: 4\n', '    tags:\n', '      - fiction\n'] },
    { line: 31, removed: [], added: ['  - isbn: 978-0-00-000004-2\n', '    title: Salt and Ledger\n', '    authors:\n', '      - name: Ana Ruiz\n', '    status: to-read\n'] },
  ])
})

test('YAML: CRLF line endings are kept; records in a flow list are written by the Document, comments kept', async () => {
  const crlf = yamlText.split('\n').join('\r\n')
  const a = fresh(crlf, yamlContract()); a.c.read()
  await a.c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 2 } }], { today: TODAY })
  assert.deepEqual(fileDiff(crlf, readFileSync(a.p)), [
    { line: 3, removed: ['updated: 2026-11-20\r\n'], added: [`updated: ${TODAY}\r\n`] },
    { line: 11, removed: ['    rating: 4\r\n'], added: ['    rating: 2\r\n'] },
  ])
  const flow = '# kept by hand\nversion: 2\nupdated: 2026-11-20\nbooks: [{isbn: "1", title: A, authors: [{name: X}], status: read}]  # one book\n'
  const b = fresh(flow, yamlContract()); b.c.read()
  await b.c.write([{ op: 'add', fields: { isbn: '2', title: 'B', authors: ['Y'], status: 'to-read' } }], { today: TODAY })
  assert.deepEqual(fileDiff(flow, readFileSync(b.p)), [{ line: 3, removed: ['updated: 2026-11-20\n', 'books: [{isbn: "1", title: A, authors: [{name: X}], status: read}]  # one book\n'], added: [
    `updated: ${TODAY}\n`,
    // The new book joins the flow list on its line; "Y" is quoted, as a YAML 1.1 reader takes a
    // plain Y for yes.
    'books: [{isbn: "1", title: A, authors: [{name: X}], status: read}, {isbn: "2", title: B, authors: [{name: "Y"}], status: to-read}]  # one book\n',
  ] }])
})

test('a missing file is no-file; invalid JSON and YAML are contract errors with a plain message', async () => {
  const c = jsonConnector(join(work, 'nothing.json'), contract())
  assert.throws(() => c.read(), (e) => e.code === 'no-file' && e.message === 'nothing.json isn\'t there.')
  assert.throws(() => c.check(), (e) => e.code === 'no-file')
  await throwsCode(() => c.write([{ op: 'remove', id: '1' }]), 'no-file')
  const bad = fresh(sample.replace('"status": "read",', '"status": "read"'))
  assert.throws(() => bad.c.read(), (e) => e.code === 'contract' && e.message === `${basename(bad.p)} isn't valid JSON (line 15, column 7).`)
  await throwsCode(() => bad.c.write([{ op: 'remove', id: '978-0-00-000001-1' }]), 'contract')
  const empty = fresh('')
  assert.throws(() => empty.c.read(), (e) => e.code === 'contract' && e.message === `${basename(empty.p)} is empty.`)
  const badYaml = fresh('version: 2\nbooks:\n  - isbn: "1\n', yamlContract())
  assert.throws(() => badYaml.c.read(), (e) => e.code === 'contract' && e.message === `${basename(badYaml.p)} isn't valid YAML (line 4, column 1). Fix it, or ask the app that writes it to, then try again.`)
  const notList = fresh('{"version": 2, "books": {}}', contract({ fileFields: {} }))
  assert.throws(() => notList.c.read(), (e) => e.code === 'contract' && e.message === `There's no list of records at "books" in ${basename(notList.p)}.`)
})

test('a write that would break a rule is refused and the file is untouched; unknown ids and fields are errors', async () => {
  const { p, c } = fresh(); c.read()
  await throwsCode(() => c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 7 } }]), 'contract')
  await throwsCode(() => c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { status: 'lost' } }]), 'contract')
  await throwsCode(() => c.write([{ op: 'add', fields: { isbn: '9', title: 'No author', status: 'read' } }]), 'contract')
  await throwsCode(() => c.write([{ op: 'add', fields: { title: 'No ISBN', authors: ['A'], status: 'read' } }]), 'contract')
  await throwsCode(() => c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { colour: 'red' } }]), 'invalid-plan')
  await throwsCode(() => c.write([{ op: 'set', id: '000', fields: { rating: 1 } }]), 'not-found')
  assert.equal(readFileSync(p, 'utf8'), sample)
  noCopyLeft()
})

test('verify is called on the copy before the swap; a verify that throws leaves the file untouched', async () => {
  const { p, c } = fresh(); c.read()
  chmodSync(p, 0o640)
  let seen = null
  await c.write([{ op: 'set', id: '978-0-00-000003-5', fields: { status: 'reading' } }], {
    today: TODAY,
    verify: (after, ids) => {
      seen = { after, ids, onDisk: readFileSync(p, 'utf8'), copies: readdirSync(work).filter(f => f.endsWith('.tmp')).length }
    },
  })
  assert.equal(seen.onDisk, sample, 'the original was still in place when verify ran')
  assert.equal(seen.copies, 1, 'the copy was there')
  assert.deepEqual(seen.ids, ['978-0-00-000003-5'])
  assert.equal(JSON.parse(seen.after['978-0-00-000003-5']).status, 'reading')
  assert.deepEqual(seen.after, c.snapshot(), 'what verify saw is what landed')
  assert.equal(statSync(p).mode & 0o777, 0o640, 'the file\'s mode is kept')
  noCopyLeft()
  const before = readFileSync(p, 'utf8')
  await assert.rejects(() => c.write([{ op: 'remove', id: '978-0-00-000001-1' }], { verify: () => { throw new Error('no thanks') } }), /no thanks/)
  assert.equal(readFileSync(p, 'utf8'), before)
  noCopyLeft()
})

test('a file changed since it was read is refused, before and during the write', async () => {
  const { p, c } = fresh(); c.read()
  writeFileSync(p, sample.replace('"Hal Prentice"', '"H. Prentice"'))
  await throwsCode(() => c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 5 } }]), 'changed-since')
  c.read()
  await throwsCode(() => c.write([{ op: 'set', id: '978-0-00-000001-1', fields: { rating: 5 } }], { verify: () => writeFileSync(p, sample) }), 'changed-since')
  assert.equal(readFileSync(p, 'utf8'), sample)
  noCopyLeft()
})

test('through CoOperate\'s action runner, the updated date counts as part of the intended change', async () => {
  const { p, c } = fresh()
  const ext = {
    schema: { id: 'books', actions: { rate: { access: 'write', uses: ['books'], inputs: { isbn: { type: 'record', in: 'books', required: true }, rating: { type: 'number', required: true } } } } },
    code: { rate: (input) => ({ plan: { books: [{ op: 'set', id: input.isbn, fields: { rating: input.rating } }] }, result: 'ok' }) },
  }
  c.read()
  const out = await runAction(ext, 'rate', { isbn: '978-0-00-000001-1', rating: 5 }, { books: c }, { ctx: { today: TODAY, now: `${TODAY}T10:00:00Z` } })
  assert.deepEqual(out.changed, ['books:978-0-00-000001-1'])
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).books[0].rating, 5)
})

test('contract mistakes are contract errors', async () => {
  const bad = (over, fieldsOver) => () => fresh(sample, contract(over, fieldsOver)).c.read()
  for (const [over, fieldsOver] of [
    [{ format: 'toml' }], [{ identifier: 'code' }], [{ normalize: 'soundex' }],
    [{}, { year: { path: 'year', type: 'integer' } }], [{}, { status: { path: 'status', type: 'choice' } }],
    [{}, { title: { path: 'authors[].name', type: 'text' } }], [{}, { tags: { path: 'a[].b[].c', type: 'list' } }],
    [{ fileFields: { updated: { path: 'updated', onWrite: 'now' } } }], [{ check: { path: 'version' } }],
  ]) assert.throws(bad(over, fieldsOver), (e) => e.code === 'contract', JSON.stringify([over, fieldsOver]))
})

// ---------- The shared write interface: plan mistakes, prepare and commit, the file itself ----------
// Made-up records for the tests below: a small stock list.
const items = (over = {}, fieldsOver = {}) => ({
  format: 'json', records: 'items', identifier: 'id',
  fields: {
    id: { path: 'id', type: 'text', required: true },
    name: { path: 'name', type: 'text' },
    qty: { path: 'qty', type: 'number' },
    due: { path: 'due', type: 'date' },
    done: { path: 'done', type: 'yesno' },
    counts: { path: 'counts', type: 'list', of: 'number' },
    ...fieldsOver,
  },
  ...over,
})
const file = (text, c, ext = c.format === 'yaml' ? 'yaml' : 'json') => { const p = join(work, `f-${++n}.${ext}`); writeFileSync(p, text); return { p, c: jsonConnector(p, c) } }
const untouched = (p, text) => { assert.equal(readFileSync(p, 'utf8'), text, 'the file is as it was'); noCopyLeft() }
const stock = '{\n  "items": [\n    { "id": "a1", "name": "Pen", "qty": 2 },\n    { "id": "b2", "name": "Ink", "qty": 5 }\n  ]\n}\n'

test('plan mistakes are invalid-plan, with a plain message, and the file is untouched', async () => {
  const { p, c } = file(stock, items()); c.read()
  const list = (what) => `A plan is a list of steps, such as [{ "op": "set", "id": "…", "fields": { … } }], not ${what}.`
  const byIdOrRow = (op) => `Step 1 of the plan: a ${op} names its record by id, or by row for a record whose id is missing or used more than once`
  const addFields = 'Step 1 of the plan: an add needs the new record\'s fields, such as { "id": "…" }.'
  const notRow = (value) => `Step 1 of the plan: ${value} isn't a row. Use the row check() gives for the record.`
  const plans = [
    [{ op: 'add', fields: { id: 'c3' } }, list('an object')], ['remove a1', list('"remove a1"')], [null, list('null')],
    [[null], 'Step 1 of the plan is null; a step is an object with an op: add, set or remove.'],
    [[{ op: 'delete', id: 'a1' }], 'Step 1 of the plan: a step is add, set or remove, not "delete".'],
    [[{ op: 'set', fields: { name: 'x' } }], byIdOrRow('set') + '.'], [[{ op: 'remove' }], byIdOrRow('remove') + '.'],
    [[{ op: 'set', id: 'a1', row: 0, fields: {} }], byIdOrRow('set') + ', not both.'],
    [[{ op: 'add', row: 0, fields: { id: 'c3' } }], 'Step 1 of the plan: an add makes a new record, so it has no row. Give the new record\'s id in its fields.'],
    [[{ op: 'add' }], addFields], [[{ op: 'add', fields: 'c3' }], addFields],
    [[{ op: 'set', id: 'a1', fields: { colour: 'red' } }], 'Step 1 of the plan gives colour, which isn\'t a field in the contract. The fields are id, name, qty, due, done, counts.'],
    [[{ op: 'set', id: 'a1', fields: 'Pen' }], 'Step 1 of the plan: a set\'s fields are an object of field names and values, not "Pen".'],
    [[{ op: 'remove', row: 'first' }], notRow('"first"')], [[{ op: 'remove', row: 1.5 }], notRow('1.5')],
  ]
  for (const [plan, message] of plans) {
    await assert.rejects(async () => c.write(plan, { today: TODAY }), (e) => { assert.equal(e.code, 'invalid-plan', `${JSON.stringify(plan)}: ${e.code} ${e.message}`); assert.equal(e.message, message); return true })
  }
  await throwsCode(() => c.prepare({ op: 'remove', id: 'a1' }), 'invalid-plan')
  untouched(p, stock)
})

test('prepare writes and checks the copy and calls verify, but doesn\'t swap it in; commit does, and restore puts the file back', async () => {
  const { p, c } = file(stock, items()); c.read()
  let seen = null
  const prep = await c.prepare([{ op: 'set', id: 'a1', fields: { name: 'Pencil' } }], { today: TODAY, verify: (after, ids) => { seen = { after, ids } } })
  assert.deepEqual(prep.changed, ['a1'])
  assert.deepEqual(seen.ids, ['a1'])
  assert.equal(JSON.parse(seen.after.a1).name, 'Pencil')
  assert.equal(readFileSync(p, 'utf8'), stock, 'not swapped in yet')
  assert.equal(readdirSync(work).filter(f => f.endsWith('.tmp')).length, 1, 'the checked copy waits beside the file')
  const done = await prep.commit()
  assert.deepEqual(done.changed, ['a1'])
  assert.equal(readFileSync(p, 'utf8'), stock.replace('"Pen"', '"Pencil"'))
  noCopyLeft()
  await assert.rejects(async () => prep.commit(), 'a second commit is refused')
  await done.restore()
  assert.equal(readFileSync(p, 'utf8'), stock, 'restore puts the old bytes back')
  // The connector's last read is the file as it is again, so a write goes ahead.
  assert.deepEqual(await c.write([{ op: 'set', id: 'b2', fields: { qty: 6 } }], { today: TODAY }), { changed: ['b2'] })
})

test('discard removes the copy; a commit after another app saved is refused; an empty plan commits nothing', async () => {
  const { p, c } = file(stock, items()); c.read()
  const a = await c.prepare([{ op: 'remove', id: 'a1' }], { today: TODAY })
  a.discard(); untouched(p, stock)
  const b = await c.prepare([{ op: 'remove', id: 'a1' }], { today: TODAY })
  const saved = stock.replace('"Ink"', '"Blue ink"'); writeFileSync(p, saved)
  await throwsCode(() => b.commit(), 'changed-since')
  b.discard(); untouched(p, saved)
  c.read()
  let ids = null
  const e = await c.prepare([], { verify: (after, i) => { ids = i } })
  assert.deepEqual(ids, []); assert.deepEqual(e.changed, [])
  assert.deepEqual((await e.commit()).changed, [])
  untouched(p, saved)
})

test('a read-only file and a file open in another app are refused; a symlink\'s real file is written', async () => {
  const ro = file(stock, items()); ro.c.read(); chmodSync(ro.p, 0o444)
  await throwsCode(() => ro.c.write([{ op: 'set', id: 'a1', fields: { qty: 3 } }], { today: TODAY }), 'read-only-file')
  untouched(ro.p, stock); chmodSync(ro.p, 0o644)
  const lk = file(stock, items()); lk.c.read()
  const lock = join(work, `.~lock.${basename(lk.p)}#`); writeFileSync(lock, 'someone,2026-11-25')
  await throwsCode(() => lk.c.write([{ op: 'set', id: 'a1', fields: { qty: 3 } }], { today: TODAY }), 'open-elsewhere')
  rmSync(lock); untouched(lk.p, stock)
  const real = join(work, `real-${++n}`); mkdirSync(real); const target = join(real, 'stock.json'); writeFileSync(target, stock)
  const link = join(work, `link-${n}.json`); symlinkSync(target, link)
  const c = jsonConnector(link, items())
  assert.equal(c.spec().target, realpathSync(target), 'spec names the real file')
  assert.equal(file(stock, items()).c.spec().target.endsWith('.json'), true)
  c.read(); await c.write([{ op: 'set', id: 'a1', fields: { qty: 3 } }], { today: TODAY })
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link')
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).items[0].qty, 3, 'the real file was written')
  assert.deepEqual(readdirSync(real), ['stock.json'], 'no copy left beside the real file')
})

// ---------- Fixing rows by position ----------
test('check gives each record problem its row; a record with a duplicate or missing id is fixed by row, others by id', async () => {
  const text = JSON.stringify({ items: [{ id: 'a1', name: 'Pen' }, { id: 'A1', name: 'Pen copy' }, { name: 'No id' }, { id: 'b2', name: 'Ink' }, 'a stray line'] }, null, 2) + '\n'
  const { p, c } = file(text, items())
  assert.deepEqual(c.check(), [
    { id: 'a1', row: 0, field: 'id', problem: englishT('engines:shared.usedTwice') },
    { id: 'A1', row: 1, field: 'id', problem: englishT('engines:shared.usedTwice') },
    { id: null, row: 2, field: 'id', problem: 'required' },
    { id: null, row: 4, field: null, problem: englishT('engines:records.notRecord') },
  ])
  c.read()
  await throwsCode(() => c.write([{ op: 'remove', id: 'a1' }]), 'duplicate')
  await throwsCode(() => c.write([{ op: 'set', row: 3, fields: { name: 'x' } }]), 'invalid-plan')
  await throwsCode(() => c.write([{ op: 'set', row: 9, fields: { name: 'x' } }]), 'not-found')
  await throwsCode(() => c.write([{ op: 'set', row: 4, fields: { name: 'x' } }]), 'contract')
  await throwsCode(() => c.write([{ op: 'remove', row: 1 }, { op: 'remove', row: 1 }]), 'not-found')
  untouched(p, text)
  const out = await c.write([{ op: 'remove', row: 1 }, { op: 'set', row: 2, fields: { id: 'c3' } }, { op: 'remove', row: 4 }], { today: TODAY })
  assert.deepEqual(out.changed.sort(), ['', 'A1', 'c3'].sort())
  assert.equal(readFileSync(p, 'utf8'), JSON.stringify({ items: [{ id: 'a1', name: 'Pen' }, { name: 'No id', id: 'c3' }, { id: 'b2', name: 'Ink' }] }, null, 2) + '\n')
  assert.deepEqual(c.check(), [])
})

test('through the action runner, one of two records with the same id is removed by its row', async () => {
  const text = JSON.stringify({ items: [{ id: 'a1', name: 'Pen' }, { id: 'a1', name: 'Pen (entered twice)' }, { id: 'b2', name: 'Ink' }] }, null, 2) + '\n'
  const { p, c } = file(text, items())
  assert.equal(Object.keys(c.snapshot()).length, 2)
  const ext = {
    schema: { id: 'stock', actions: { tidy: { access: 'write', uses: ['s'] } } },
    code: { tidy: async (i, { s }) => { const twice = (await s.check()).filter(x => x.problem === englishT('engines:shared.usedTwice')); return { plan: { s: [{ op: 'remove', row: twice[1].row }] }, result: 'ok' } } },
  }
  c.read()
  const out = await runAction(ext, 'tidy', {}, { s: c }, { ctx: { today: TODAY, now: `${TODAY}T10:00:00Z` } })
  assert.deepEqual(out.changed, ['s:a1'])
  assert.deepEqual(JSON.parse(readFileSync(p, 'utf8')).items.map(x => x.name), ['Pen', 'Ink'])
})

// ---------- Records kept as an object, keyed by their identifier ----------
const shelf = (over = {}) => ({ format: 'json', records: 'books', keyedBy: 'isbn', normalize: 'digits', fields: { isbn: { type: 'text', required: true }, title: { path: 'title', type: 'text', required: true }, year: { path: 'year', type: 'number', whole: true } }, ...over })
const shelfText = '{\n  "version": 1,\n  "books": {\n    "978-1": { "title": "Fern Hollow", "year": 2011, "shelf": "A" },\n    "978-2": { "title": "Tide Tables", "year": 2019 }\n  }\n}\n'

test('keyed records: read, check, and set, add and remove with surgical writes', async () => {
  const { p, c } = file(shelfText, shelf())
  assert.deepEqual(c.read(), [
    { id: '978-1', fields: { isbn: '978-1', title: 'Fern Hollow', year: 2011 } },
    { id: '978-2', fields: { isbn: '978-2', title: 'Tide Tables', year: 2019 } },
  ])
  assert.deepEqual(c.check(), [])
  assert.deepEqual(Object.keys(c.snapshot()), ['978-1', '978-2'])
  assert.ok(c.find('9781'))
  const out = await c.write([{ op: 'set', id: '9781', fields: { year: 2012 } }, { op: 'add', fields: { isbn: '978-3', title: 'Salt Roads' } }, { op: 'remove', id: '978-2' }], { today: TODAY })
  assert.deepEqual(out.changed.sort(), ['978-1', '978-2', '978-3'])
  assert.equal(readFileSync(p, 'utf8'), '{\n  "version": 1,\n  "books": {\n    "978-1": { "title": "Fern Hollow", "year": 2012, "shelf": "A" },\n    "978-3": {\n      "title": "Salt Roads"\n    }\n  }\n}\n')
  // A new identifier renames the key where it is.
  await c.write([{ op: 'set', id: '978-1', fields: { isbn: '978-0' } }], { today: TODAY })
  assert.ok(readFileSync(p, 'utf8').includes('\n    "978-0": { "title": "Fern Hollow", "year": 2012, "shelf": "A" },\n    "978-3"'))
  await throwsCode(() => c.write([{ op: 'add', fields: { isbn: '9783', title: 'Again' } }]), 'duplicate')
  await throwsCode(() => c.write([{ op: 'set', id: '978-0', fields: { isbn: '9783' } }]), 'contract')
  await throwsCode(() => c.write([{ op: 'set', id: '978-0', fields: { isbn: null } }]), 'contract')
  await throwsCode(() => c.write([{ op: 'set', id: '978-0', fields: { title: null } }]), 'contract')
})

test('keyed records: the same id twice is reported with each key as its row, and fixed by row; a key written twice is fixed by position', async () => {
  const text = '{"books": {"978-5": {"title": "Fern Hollow"}, "9785": {"title": "Fern Hollow (again)"}, "978-6": {"title": "Tide Tables"}}}'
  const { p, c } = file(text, shelf())
  assert.deepEqual(c.check(), [
    { id: '978-5', row: '978-5', field: 'isbn', problem: englishT('engines:shared.usedTwice') },
    { id: '9785', row: '9785', field: 'isbn', problem: englishT('engines:shared.usedTwice') },
  ])
  c.read()
  await throwsCode(() => c.write([{ op: 'remove', row: '978-6' }]), 'invalid-plan')
  await c.write([{ op: 'remove', row: '9785' }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), '{"books": {"978-5": {"title": "Fern Hollow"}, "978-6": {"title": "Tide Tables"}}}')
  const twice = '{"books": {"x1": {"title": "A"}, "x1": {"title": "B"}}}'
  const t = file(twice, shelf({ normalize: 'case' }))
  assert.deepEqual(t.c.check().map(x => x.row), [0, 1])
  t.c.read()
  await t.c.write([{ op: 'remove', row: 0 }], { today: TODAY })
  assert.equal(readFileSync(t.p, 'utf8'), '{"books": {"x1": {"title": "B"}}}')
})

test('keyed records in YAML: comments and other records\' bytes are kept; a key YAML 1.1 would misread is quoted', async () => {
  const text = 'version: 1\nbooks:\n  # first shelf\n  "978-1":\n    title: Fern Hollow   # signed\n    year: 2011\n  "978-2":\n    title: Tide Tables\n    year: 2019\n'
  const { p, c } = file(text, shelf({ format: 'yaml', normalize: 'case' }))
  assert.deepEqual(c.read().map(r => r.id), ['978-1', '978-2'])
  await c.write([{ op: 'set', id: '978-2', fields: { year: 2020 } }, { op: 'add', fields: { isbn: 'no', title: 'Yes' } }], { today: TODAY })
  const after = readFileSync(p, 'utf8')
  assert.ok(after.startsWith('version: 1\nbooks:\n  # first shelf\n  "978-1":\n    title: Fern Hollow   # signed\n    year: 2011\n  "978-2":\n    title: Tide Tables\n    year: 2020\n'), after)
  for (const version of ['1.1', '1.2']) assert.deepEqual(YAML.parse(after, { version }).books.no, { title: 'Yes' }, after)
  await c.write([{ op: 'remove', id: '978-1' }], { today: TODAY })
  assert.deepEqual(Object.keys(YAML.parse(readFileSync(p, 'utf8')).books), ['978-2', 'no'])
})

test('keyed records: contract mistakes and a file whose records aren\'t an object', async () => {
  for (const over of [{ fields: { isbn: { path: 'isbn', type: 'text' }, title: { type: 'text' } } }, { identifier: 'title' }, { keyedBy: 'code' }, { fields: { isbn: { type: 'number' }, title: { type: 'text' } } }]) {
    assert.throws(() => file(shelfText, shelf(over)).c.read(), (e) => e.code === 'contract', JSON.stringify(over))
  }
  const listed = file('{"books": [{"isbn": "1"}]}', shelf())
  assert.throws(() => listed.c.read(), (e) => e.code === 'contract' && e.message === `There's no object of records, keyed by isbn, at "books" in ${basename(listed.p)}.`)
  file(stock, items()).c.read()
  const keyed = file('{"items": {"a": {}}}', items())
  assert.throws(() => keyed.c.read(), (e) => e.code === 'contract' && e.message === `There's no list of records at "items" in ${basename(keyed.p)}.`)
})

// ---------- Numbers ----------
test('large integer ids stay two ids; an untouched number too long for JavaScript keeps its exact text', async () => {
  const text = '{"items":[{"id":9007199254740993,"name":"a","ref":12345678901234567890,"pi":3.14159265358979323846,"w":1.10},{"id":9007199254740992,"name":"b"}]}'
  const { p, c } = file(text, items())
  assert.deepEqual(c.read().map(r => r.id), ['9007199254740993', '9007199254740992'])
  assert.deepEqual(c.check(), [])
  assert.deepEqual(Object.keys(c.snapshot()), ['9007199254740993', '9007199254740992'])
  assert.ok(c.find('9007199254740993') && !c.find('9007199254740994'))
  await c.write([{ op: 'set', id: '9007199254740993', fields: { name: 'A' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), text.replace('"name":"a"', '"name":"A"'))
  await c.write([{ op: 'remove', id: '9007199254740992' }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), '{"items":[{"id":9007199254740993,"name":"A","ref":12345678901234567890,"pi":3.14159265358979323846,"w":1.10}]}')
})

test('a number field that can\'t be held exactly is a problem, not a rounding; setting it fixes it', async () => {
  const text = '{"items":[{"id":"a","qty":12345678901234567890,"counts":[1,9007199254740993]},{"id":"b","qty":0.1}]}'
  const { p, c } = file(text, items())
  assert.deepEqual(c.check(), [
    { id: 'a', row: 0, field: 'qty', problem: englishT('engines:records.inexact') },
    { id: 'a', row: 0, field: 'counts', problem: englishT('engines:records.inexact') },
  ])
  const a = c.read()[0]
  assert.equal(a.fields.qty, '12345678901234567890', 'read as its exact text, not a rounded number')
  // Not as in the POC: a problem already there stops no change to another field (REQ-012 c4, §5.4).
  await c.write([{ op: 'set', id: 'a', fields: { name: 'x' } }], { today: TODAY })
  assert.ok(readFileSync(p, 'utf8').includes('12345678901234567890') && readFileSync(p, 'utf8').includes('[1,9007199254740993]'), 'the exact digits stay')
  await throwsCode(() => c.write([{ op: 'set', id: 'a', fields: { qty: 'many' } }]), 'contract')
  await c.write([{ op: 'set', id: 'a', fields: { qty: 5, counts: [1, 2] } }], { today: TODAY })
  assert.deepEqual(c.check(), [])
})

test('YAML: large integer ids stay two, and an untouched one in a changed record keeps every digit', async () => {
  const text = 'items:\n  - id: 9007199254740993\n    name: a\n    ref: 12345678901234567890\n  - id: 9007199254740992\n    name: b\n'
  const { p, c } = file(text, items({ format: 'yaml' }))
  assert.deepEqual(c.read().map(r => r.id), ['9007199254740993', '9007199254740992'])
  assert.deepEqual(c.check(), [])
  await c.write([{ op: 'set', id: '9007199254740993', fields: { name: 'A' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), text.replace('name: a', 'name: A'))
})

test('NaN and Infinity are refused as invalid-value, in a set, an add and a list', async () => {
  for (const format of ['json', 'yaml']) {
    const text = format === 'json' ? stock : 'items:\n  - id: a1\n    name: Pen\n    qty: 2\n  - id: b2\n    name: Ink\n    qty: 5\n'
    const { p, c } = file(text, items({ format })); c.read()
    for (const plan of [
      [{ op: 'set', id: 'a1', fields: { qty: NaN } }], [{ op: 'set', id: 'a1', fields: { qty: Infinity } }],
      [{ op: 'set', id: 'a1', fields: { qty: -Infinity } }], [{ op: 'add', fields: { id: 'c3', qty: Infinity } }],
      [{ op: 'set', id: 'a1', fields: { counts: [1, NaN] } }], [{ op: 'set', id: 'a1', fields: { name: NaN } }],
    ]) await throwsCode(() => c.write(plan, { today: TODAY }), 'invalid-value')
    untouched(p, text)
  }
})

// ---------- Text ----------
test('empty text stays empty text: "" and spaces are written as given; only null or undefined leaves the key out', async () => {
  const { p, c } = file(stock, items()); c.read()
  await c.write([{ op: 'set', id: 'a1', fields: { name: '' } }, { op: 'set', id: 'b2', fields: { name: '   ' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), stock.replace('"Pen"', '""').replace('"Ink"', '"   "'))
  assert.deepEqual(c.read().map(r => r.fields.name), ['', '   '])
  assert.deepEqual(c.check(), [])
  await c.write([{ op: 'set', id: 'a1', fields: { name: null } }, { op: 'add', fields: { id: 'c3', name: '' } }], { today: TODAY })
  const got = JSON.parse(readFileSync(p, 'utf8')).items
  assert.ok(!('name' in got[0])); assert.equal(got[2].name, '')
  // A required text that's empty is still a problem.
  const req = file(stock, items({}, { name: { path: 'name', type: 'text', required: true } })); req.c.read()
  await throwsCode(() => req.c.write([{ op: 'set', id: 'a1', fields: { name: ' ' } }]), 'contract')
  // YAML the same.
  const y = file('items:\n  - id: a1\n    name: Pen\n', items({ format: 'yaml' })); y.c.read()
  await y.c.write([{ op: 'set', id: 'a1', fields: { name: '' } }], { today: TODAY })
  assert.equal(readFileSync(y.p, 'utf8'), 'items:\n  - id: a1\n    name: ""\n')
  assert.equal(y.c.read()[0].fields.name, '')
})

test('an object or a list for a text, number or date field is a problem in check, and refused in a plan as invalid-value', async () => {
  const text = '{"items":[{"id":"a","name":{"first":"Al"},"qty":[1],"due":{"y":2026}},{"id":"b"}]}'
  const { p, c } = file(text, items())
  assert.deepEqual(c.check(), [
    { id: 'a', row: 0, field: 'name', problem: 'not text' },
    { id: 'a', row: 0, field: 'qty', problem: englishT('engines:records.notANumber') },
    { id: 'a', row: 0, field: 'due', problem: englishT('engines:shared.notADate') },
  ])
  c.read()
  for (const fields of [{ name: { first: 'x' } }, { name: ['x'] }, { qty: [1] }, { qty: { n: 1 } }, { due: {} }, { due: ['2026-01-01'] }, { done: { yes: true } }, { counts: [[1]] }, { counts: { a: 1 } }]) {
    await throwsCode(() => c.write([{ op: 'set', id: 'b', fields }], { today: TODAY }), 'invalid-value')
  }
  await throwsCode(() => c.write([{ op: 'add', fields: { id: 'c', name: ['x'] } }], { today: TODAY }), 'invalid-value')
  untouched(p, text)
})

test('a record with a key written twice is a problem; a set to it is refused, not a copy lost; the rest can be written', async () => {
  // Refused on purpose: readers disagree on which of the two values counts, so a change to one
  // could be read as no change, or the other value silently lost.
  const text = '{"items":[{"id":"a","name":"First","name":"Second"},{"id":"b","name":"Ok"}]}'
  const { p, c } = file(text, items())
  assert.deepEqual(c.check(), [{ id: 'a', row: 0, field: 'name', problem: englishT('engines:records.keyTwice', { key: 'name' }) }])
  c.read()
  await throwsCode(() => c.write([{ op: 'set', id: 'a', fields: { qty: 1 } }]), 'contract')
  untouched(p, text)
  await c.write([{ op: 'set', id: 'b', fields: { qty: 1 } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), '{"items":[{"id":"a","name":"First","name":"Second"},{"id":"b","name":"Ok","qty":1}]}')
  await c.write([{ op: 'remove', id: 'a' }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), '{"items":[{"id":"b","name":"Ok","qty":1}]}')
  // Nested, and in YAML.
  const nested = file('{"items":[{"id":"a","meta":{"x":1,"x":2}}]}', items())
  assert.deepEqual(nested.c.check(), [{ id: 'a', row: 0, field: null, problem: englishT('engines:records.keyTwice', { key: 'meta.x' }) }])
  const yText = 'items:\n  - id: a\n    name: First\n    name: Second\n  - id: b\n'
  const y = file(yText, items({ format: 'yaml' }))
  assert.deepEqual(y.c.check(), [{ id: 'a', row: 0, field: 'name', problem: englishT('engines:records.keyTwice', { key: 'name' }) }])
  y.c.read()
  await throwsCode(() => y.c.write([{ op: 'set', id: 'a', fields: { qty: 1 } }]), 'contract')
  untouched(y.p, yText)
  await y.c.write([{ op: 'set', id: 'b', fields: { qty: 1 } }], { today: TODAY })
  assert.equal(readFileSync(y.p, 'utf8'), yText + '    qty: 1\n')
})

test('a key written twice outside the records is a problem, and a write is refused', async () => {
  const text = '{"items":[{"id":"a"}],"owner":"Kim","owner":"Lee"}'
  const { p, c } = file(text, items())
  assert.deepEqual(c.check(), [{ id: null, field: null, problem: englishT('engines:records.fileKeyTwiceProblem', { key: 'owner' }) }])
  c.read()
  await throwsCode(() => c.write([{ op: 'set', id: 'a', fields: { qty: 1 } }]), 'contract')
  untouched(p, text)
})

// ---------- JSON variants that aren't plain JSON ----------
test('JSON comments read and round-trip; JSON Lines are identified and refused', async () => {
  for (const text of ['// kept by the stock app\n{"items": []}\n', '{"items": [ /* none yet */ ]}', '{\n  "items": [] // none\n}']) {
    const {p, c} = file(text, items()); assert.deepEqual(c.read(), []); await c.write([]); assert.equal(readFileSync(p, 'utf8'), text)
  }
  for (const lines of [file('{"id":"a"}\n{"id":"b"}\n', items({ records: '' })), file('{"id":"a"}\n', items({ records: '' }), 'jsonl')]) {
    assert.throws(() => lines.c.read(), (e) => e.code === 'contract' && e.message === `${basename(lines.p)} is JSON Lines, not one JSON document.`)
  }
  // A string holding // isn't a comment.
  assert.deepEqual(file('{"items": [{"id": "http://a/b"}]}', items()).c.read().map(r => r.id), ['http://a/b'])
})

// ---------- YAML: what other YAML readers see ----------
test('YAML: text a YAML 1.1 reader would misread is quoted, so PyYAML, Ruby and Go read the same text', async () => {
  const text = 'items:\n  - id: a\n    name: x\n'
  const { p, c } = file(text, items({ format: 'yaml' })); c.read()
  const words = ['yes', 'No', 'ON', 'off', 'y', 'N', 'True', 'Null', '~', '12:30', '1:20:30', '2026-01-01', '2026-1-1', '2026-01-01 10:00', '0123', '0o17', '0x1F', '0b101', '1_000', '+12', '.inf', '-.NaN', '1e3', '<<', '=']
  await c.write(words.map((w, i) => ({ op: 'add', fields: { id: `n${i}`, name: w } })), { today: TODAY })
  const after = readFileSync(p, 'utf8')
  for (const version of ['1.1', '1.2']) assert.deepEqual(YAML.parse(after, { version }).items.slice(1).map(r => r.name), words, `${version}:\n${after}`)
  assert.ok(after.startsWith(text), 'the record already there keeps its bytes')
  // A plain value set to such text is quoted too; a quoted one keeps its quotes.
  await c.write([{ op: 'set', id: 'a', fields: { name: 'off' } }, { op: 'set', id: 'n1', fields: { name: 'Plain words' } }], { today: TODAY })
  const again = readFileSync(p, 'utf8')
  assert.ok(again.startsWith('items:\n  - id: a\n    name: "off"\n'), again)
  assert.ok(again.includes('name: "Plain words"\n'))
  assert.equal(YAML.parse(again, { version: '1.1' }).items[0].name, 'off')
})

test('YAML: a field the file writes as plain yes/no or plain dates keeps doing so, as the app that wrote it reads them', async () => {
  const text = 'items:\n  - id: a\n    done: yes\n    due: 2026-01-05\n'
  const c0 = items({ format: 'yaml' }, { done: { path: 'done', type: 'yesno', values: ['yes', 'no'] } })
  const { p, c } = file(text, c0); c.read()
  await c.write([{ op: 'set', id: 'a', fields: { done: false, due: '2026-02-01' } }, { op: 'add', fields: { id: 'b', done: true, due: '2026-03-01', name: 'no' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), 'items:\n  - id: a\n    done: no\n    due: 2026-02-01\n  - id: b\n    name: "no"\n    due: 2026-03-01\n    done: yes\n')
  // With no example in the file, a date is quoted, so a YAML 1.1 reader gets the text.
  const q = file('items:\n  - id: a\n', items({ format: 'yaml' })); q.c.read()
  await q.c.write([{ op: 'set', id: 'a', fields: { due: '2026-02-01' } }], { today: TODAY })
  assert.equal(YAML.parse(readFileSync(q.p, 'utf8'), { version: '1.1' }).items[0].due, '2026-02-01')
})

test('YAML: merge keys (<<) are applied on read; a write keeps the merge and only overrides what the plan changes', async () => {
  const text = 'defaults: &d\n  qty: 1\n  done: no\nitems:\n  - <<: *d\n    id: a\n    name: Alpha\n  - id: b\n    name: Beta\n    qty: 3\n'
  const c0 = items({ format: 'yaml' }, { done: { path: 'done', type: 'yesno', values: ['yes', 'no'] } })
  const { p, c } = file(text, c0)
  assert.deepEqual(c.read()[0].fields, { id: 'a', name: 'Alpha', qty: 1, due: null, done: false, counts: null })
  assert.deepEqual(c.check(), [])
  await c.write([{ op: 'set', id: 'a', fields: { name: 'Alpha 2', qty: 1 } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), text.replace('Alpha', 'Alpha 2'))
  await c.write([{ op: 'set', id: 'a', fields: { qty: 5 } }], { today: TODAY })
  const after = readFileSync(p, 'utf8')
  assert.equal(after, text.replace('Alpha', 'Alpha 2').replace('    name: Alpha 2\n', '    name: Alpha 2\n    qty: 5\n'))
  assert.equal(c.read()[0].fields.qty, 5)
  assert.equal(YAML.parse(after, { merge: true }).defaults.qty, 1, 'the shared values are untouched')
  // Refused on purpose: a takes done from the shared defaults (<<), so leaving it out of a alone
  // can't be written: the merge would still give a its done.
  await assert.rejects(async () => c.write([{ op: 'set', id: 'a', fields: { done: null } }], { today: TODAY }), (e) => e.code === 'cant-move' && e.message === 'The record a takes done from values it shares with other records (<<), so done can\'t be left out of it alone. Change it in the file itself.')
  untouched(p, after)
  // A %YAML 1.1 file the same.
  const old = file('%YAML 1.1\n---\ndefaults: &d\n  qty: 2\nitems:\n  - <<: *d\n    id: a\n', items({ format: 'yaml' }))
  assert.equal(old.c.read()[0].fields.qty, 2)
})

test('YAML: a record that other values alias can\'t be changed or removed (cant-move), and the file is untouched', async () => {
  // Refused on purpose: "*first" and "*n" are the same values, not copies, so changing or
  // removing the record would change "favourite" and record c too.
  const text = 'items:\n  - &first\n    id: a\n    name: Alpha\n  - id: b\n    name: &n Beta\n  - id: c\n    name: *n\n  - &unused\n    id: d\n    name: Delta\nfavourite: *first\n'
  const { p, c } = file(text, items({ format: 'yaml' }))
  assert.deepEqual(c.read().map(r => r.fields.name), ['Alpha', 'Beta', 'Beta', 'Delta'])
  const shared = (record, anchor) => `The record ${record} holds values that other parts of ${basename(p)} share (the anchor &${anchor}), so it can't be changed or removed here without changing them too. Change it in the file itself.`
  for (const [step, message] of [[{ op: 'remove', id: 'a' }, shared('a', 'first')], [{ op: 'set', id: 'a', fields: { name: 'A' } }, shared('a', 'first')], [{ op: 'set', id: 'b', fields: { name: 'B' } }, shared('b', 'n')], [{ op: 'remove', id: 'b' }, shared('b', 'n')]]) {
    await assert.rejects(async () => c.write([step], { today: TODAY }), (e) => { assert.equal(e.code, 'cant-move', `${JSON.stringify(step)}: ${e.message}`); assert.equal(e.message, message); return true })
  }
  untouched(p, text)
  // The record that only uses the alias can change, and so can one whose anchor nothing uses.
  await c.write([{ op: 'set', id: 'c', fields: { name: 'Gamma' } }, { op: 'set', id: 'd', fields: { name: 'D' } }], { today: TODAY })
  assert.deepEqual(c.read().map(r => r.fields.name), ['Alpha', 'Beta', 'Gamma', 'D'])
  await c.write([{ op: 'remove', id: 'c' }], { today: TODAY })
  assert.equal(YAML.parse(readFileSync(p, 'utf8')).favourite.id, 'a')
})

test('YAML: 1.1 timestamps and !!timestamp values in a date field read as YYYY-MM-DD, and a set keeps the file\'s form', async () => {
  const text = '%YAML 1.1\n---\nitems:\n  - id: a\n    due: 2026-01-05\n  - id: b\n    due: !!timestamp 2026-02-07\n'
  const { p, c } = file(text, items({ format: 'yaml' }))
  assert.deepEqual(c.read().map(r => r.fields.due), ['2026-01-05', '2026-02-07'])
  assert.deepEqual(c.check(), [])
  await c.write([{ op: 'set', id: 'a', fields: { due: '2026-03-01' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), text.replace('2026-01-05', '2026-03-01'))
  const plain = file('items:\n  - id: a\n    due: !!timestamp 2026-02-07\n    name: x\n', items({ format: 'yaml' }))
  assert.equal(plain.c.read()[0].fields.due, '2026-02-07')
  assert.deepEqual(plain.c.check(), [])
  plain.c.read(); await plain.c.write([{ op: 'set', id: 'a', fields: { name: 'z' } }], { today: TODAY })
  assert.equal(readFileSync(plain.p, 'utf8'), 'items:\n  - id: a\n    due: !!timestamp 2026-02-07\n    name: z\n')
})

// ---------- YAML: comments between records ----------
const readingList = `# My reading list
books:
  # --- Fiction ---
  - id: b1
    title: Alpha
    notes:
      - one
      # - two (later)
  # --- Non-fiction ---
  # keep these sorted by year
  - id: b2
    title: Beta

# Poetry, from here on
  - id: b3
    title: Gamma # short
  - id: b4
    title: Delta
# the end
`
const readingListContract = { format: 'yaml', records: 'books', identifier: 'id', fields: { id: { type: 'text' }, title: { type: 'text' } } }

test('YAML: a comment directly above a record stays with it: removing the record above keeps it, removing its record takes it', async () => {
  const cut = (t, ...parts) => parts.reduce((x, p) => { assert.ok(x.includes(p), p); return x.replace(p, '') }, t)
  const run = async (plan) => { const { p, c } = file(readingList, readingListContract); c.read(); await c.write(plan, { today: TODAY }); return readFileSync(p, 'utf8') }
  // b1's heading and the comment inside its notes go with b1; b2's heading stays with b2.
  assert.equal(await run([{ op: 'remove', id: 'b1' }]), cut(readingList, '  # --- Fiction ---\n  - id: b1\n    title: Alpha\n    notes:\n      - one\n      # - two (later)\n'))
  assert.equal(await run([{ op: 'remove', id: 'b2' }]), cut(readingList, '  # --- Non-fiction ---\n  # keep these sorted by year\n  - id: b2\n    title: Beta\n\n'))
  // A heading at the file's left edge is still the heading of the record under it.
  assert.equal(await run([{ op: 'remove', id: 'b3' }]), cut(readingList, '# Poetry, from here on\n  - id: b3\n    title: Gamma # short\n'))
  assert.equal(await run([{ op: 'remove', id: 'b4' }]), cut(readingList, '  - id: b4\n    title: Delta\n'))
  // The file's own opening comments stay, whatever happens to the first record.
  const top = '# Stock, kept by hand\n- id: a\n  name: A\n# about b\n- id: b\n  name: B\n'
  const t1 = file(top, { format: 'yaml', records: '', identifier: 'id', fields: { id: { type: 'text' }, name: { type: 'text' } } }); t1.c.read()
  await t1.c.write([{ op: 'remove', id: 'a' }], { today: TODAY })
  assert.equal(readFileSync(t1.p, 'utf8'), '# Stock, kept by hand\n# about b\n- id: b\n  name: B\n')
  t1.c.read(); await t1.c.write([{ op: 'set', id: 'b', fields: { name: 'B2' } }], { today: TODAY })
  assert.equal(readFileSync(t1.p, 'utf8'), '# Stock, kept by hand\n# about b\n- id: b\n  name: B2\n')
  assert.equal(await run([{ op: 'remove', id: 'b1' }, { op: 'remove', id: 'b2' }]), cut(readingList, '  # --- Fiction ---\n  - id: b1\n    title: Alpha\n    notes:\n      - one\n      # - two (later)\n', '  # --- Non-fiction ---\n  # keep these sorted by year\n  - id: b2\n    title: Beta\n\n'))
  // Sets keep every comment, the changed record's own heading included, byte for byte.
  assert.equal(await run([{ op: 'set', id: 'b1', fields: { title: 'Alpha 2' } }]), readingList.replace('title: Alpha\n', 'title: Alpha 2\n'))
  assert.equal(await run([{ op: 'set', id: 'b3', fields: { title: 'Gamma 2' } }]), readingList.replace('title: Gamma # short', 'title: Gamma 2 # short'))
  assert.equal(await run([{ op: 'set', id: 'b2', fields: { title: 'Beta 2' } }, { op: 'set', id: 'b4', fields: { title: 'Delta 2' } }]), readingList.replace('Beta\n', 'Beta 2\n').replace('Delta\n', 'Delta 2\n'))
  // An add goes after the last record; comments stay where they are.
  assert.equal(await run([{ op: 'add', fields: { id: 'b5', title: 'Epsilon' } }]), readingList.replace('    title: Delta\n', '    title: Delta\n  - id: b5\n    title: Epsilon\n'))
  assert.equal(await run([{ op: 'remove', id: 'b4' }, { op: 'add', fields: { id: 'b5', title: 'Epsilon' } }]), readingList.replace('  - id: b4\n    title: Delta\n', '  - id: b5\n    title: Epsilon\n'))
  // Keyed records: a comment above a key goes with that record.
  const keyedText = 'books:\n  b1:\n    title: Alpha\n  # --- Non-fiction ---\n  b2:\n    title: Beta\n  b3:\n    title: Gamma\n'
  const k = file(keyedText, { format: 'yaml', records: 'books', keyedBy: 'id', fields: { id: { type: 'text' }, title: { type: 'text' } } }); k.c.read()
  await k.c.write([{ op: 'remove', id: 'b1' }], { today: TODAY })
  assert.equal(readFileSync(k.p, 'utf8'), keyedText.replace('  b1:\n    title: Alpha\n', ''))
  await k.c.write([{ op: 'remove', id: 'b2' }], { today: TODAY })
  assert.equal(readFileSync(k.p, 'utf8'), 'books:\n  b3:\n    title: Gamma\n')
  // No final newline, and CRLF.
  const bare = readingList.replace(/\n$/, '').replace('\n# the end', '')
  const nf = file(bare, readingListContract); nf.c.read(); await nf.c.write([{ op: 'add', fields: { id: 'b5', title: 'E' } }], { today: TODAY })
  assert.equal(readFileSync(nf.p, 'utf8'), bare + '\n  - id: b5\n    title: E')
  nf.c.read(); await nf.c.write([{ op: 'remove', id: 'b5' }], { today: TODAY })
  assert.equal(readFileSync(nf.p, 'utf8'), bare)
  const crlf = readingList.replace(/\n/g, '\r\n')
  const cr = file(crlf, readingListContract); cr.c.read(); await cr.c.write([{ op: 'remove', id: 'b2' }], { today: TODAY })
  assert.equal(readFileSync(cr.p, 'utf8'), cut(readingList, '  # --- Non-fiction ---\n  # keep these sorted by year\n  - id: b2\n    title: Beta\n\n').replace(/\n/g, '\r\n'))
  const cr2 = file(crlf, readingListContract); cr2.c.read(); await cr2.c.write([{ op: 'set', id: 'b2', fields: { title: 'Beta 2' } }, { op: 'set', id: 'b1', fields: { title: 'Alpha 2' } }], { today: TODAY })
  assert.equal(readFileSync(cr2.p, 'utf8'), crlf.replace('Beta\r\n', 'Beta 2\r\n').replace('Alpha\r\n', 'Alpha 2\r\n'))
})

test('YAML: the check refuses a copy whose comments or blank lines between records changed, beside touched records or not', async () => {
  const tampered = (from, to) => (f) => { const t = readFileSync(f, 'utf8'); assert.ok(t.includes(from), from); writeFileSync(f, t.replace(from, to)) }
  const cases = [
    [[{ op: 'set', id: 'b1', fields: { title: 'A' } }], tampered('# --- Non-fiction ---', '# --- Fiction too ---')],
    [[{ op: 'set', id: 'b2', fields: { title: 'B' } }], tampered('# --- Non-fiction ---', '# --- Fiction too ---')],
    [[{ op: 'set', id: 'b2', fields: { title: 'B' } }], tampered('B\n\n# Poetry', 'B\n# Poetry')],
    [[{ op: 'remove', id: 'b1' }], tampered('# Poetry, from here on\n', '')],
    [[{ op: 'set', id: 'b1', fields: { title: 'A' } }], tampered('      # - two (later)\n', '')],
    [[{ op: 'set', id: 'b4', fields: { title: 'D' } }], tampered('# the end', '# the start')],
    [[{ op: 'add', fields: { id: 'b5', title: 'E' } }], tampered('  # keep these sorted by year\n', '')],
    [[{ op: 'set', id: 'b4', fields: { title: 'D' } }], tampered('      # - two (later)\n', '')],
    [[{ op: 'set', id: 'b1', fields: { title: 'A' } }], tampered('Gamma # short', 'Gamma # long')],
    [[{ op: 'remove', id: 'b1' }], tampered('Beta\n\n', 'Beta\n')],
  ]
  for (const [plan, tamper] of cases) {
    const { p, c } = file(readingList, readingListContract); c.read()
    await throwsCode(() => c.write(plan, { today: TODAY, tamper }), 'check-failed').catch(e => { throw new Error(`${JSON.stringify(plan)}: ${e.message}`) })
    untouched(p, readingList)
  }
})

// ---------- YAML: the fields a set leaves alone ----------
const bookshelf = { format: 'yaml', records: 'books', identifier: 'id', fields: { id: { type: 'text' }, title: { type: 'text' }, status: { type: 'text' }, note: { type: 'text' }, publisher: { type: 'text', path: 'publisher.name' } } }
const shelfFile = (fields) => `books:\n  - id: a\n    title: First\n${fields}  - id: b\n    title: Second\n`

test('YAML: a set keeps the exact text of each field it doesn\'t change: number spellings, tags, folded text and comment spacing', async () => {
  const examples = [
    ['a zip a YAML 1.1 reader reads as octal', '    zip: 012345\n'],
    ['a hexadecimal number', '    flags: 0x1F\n'],
    ['an exponent with a plus sign', '    big: 1.0e+3\n'],
    ['a tagged string', '    code: !!str 12\n'],
    ['folded text the app wrapped itself', '    blurb: >-\n      A long folded paragraph that the\n      app wrapped at its own width.\n'],
    ['spaces before a comment', '    owner: Ann   # trailing\n'],
    ['a single-quoted value', "    shelf: 'top'\n"],
    ['a flow list with its own spacing', '    tags: [ one,two ]\n'],
  ]
  for (const [what, field] of examples) {
    const text = shelfFile(field)
    const { p, c } = file(text, bookshelf); c.read()
    await c.write([{ op: 'set', id: 'a', fields: { title: 'First 2' } }], { today: TODAY })
    assert.equal(readFileSync(p, 'utf8'), text.replace('title: First\n', 'title: First 2\n'), what)
  }
  // All of them in one record, with the changed field after them.
  const all = 'books:\n  - id: a\n    zip: 012345\n    flags: 0x1F\n    big: 1.0e+3\n    code: !!str 12\n    blurb: >-\n      A long folded paragraph that the\n      app wrapped at its own width.\n    owner: Ann   # trailing\n    title: First\n'
  const { p, c } = file(all, bookshelf); c.read()
  await c.write([{ op: 'set', id: 'a', fields: { title: 'First 2' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), all.replace('title: First\n', 'title: First 2\n'))
  assert.equal(YAML.parse(readFileSync(p, 'utf8'), { version: '1.1' }).books[0].zip, YAML.parse(all, { version: '1.1' }).books[0].zip, 'a YAML 1.1 reader reads the same zip')
})

test('YAML: a changed field keeps the comment beside it, its spacing, and the comment line above it', async () => {
  const text = 'books:\n  - id: a\n    # the working title\n    title: Draft   # rename later\n    status: reading  # halfway\n    zip: 012345\n'
  const { p, c } = file(text, bookshelf); c.read()
  await c.write([{ op: 'set', id: 'a', fields: { title: 'Final', status: 'read' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), text.replace('Draft', 'Final').replace('reading', 'read'))
})

test('YAML: a set that adds, leaves out or changes a nested field keeps the text of the fields around it', async () => {
  const text = 'books:\n  - id: a\n    title: First\n    note: Gone soon\n    zip: 012345\n    publisher:\n      name: Old House\n      city: 0777   # an office code\n    flags: 0x1F\n'
  const { p, c } = file(text, bookshelf); c.read()
  await c.write([{ op: 'set', id: 'a', fields: { note: null, status: 'read', publisher: 'New House' } }], { today: TODAY })
  assert.equal(readFileSync(p, 'utf8'), text.replace('    note: Gone soon\n', '').replace('Old House', 'New House') + '    status: read\n')
})

test('YAML: a record whose layout can\'t be edited in place (explicit ? keys) is refused with a reason, and the file is untouched', async () => {
  // Still refused, though there is one right result (": First" becomes ": First 2"): the engine
  // edits a record pair by pair, and it has no way yet to find an explicit "? key" pair's value on
  // its own ": " line. A gap to close in the engine, not a reason; the Markdown engine removes
  // such a pair already.
  const text = 'books:\n  - ? id\n    : a\n    ? title\n    : First\n    zip: 012345\n'
  const { p, c } = file(text, bookshelf); c.read()
  await assert.rejects(async () => c.write([{ op: 'set', id: 'a', fields: { title: 'First 2' } }], { today: TODAY }), (e) => { assert.equal(e.code, 'cant-move', e.message); assert.equal(e.message, `The record a in ${basename(p)} is laid out in a way that can't be changed without rewriting fields the change doesn't touch (explicit "? key" pairs, tabs, or keys out of line). Change it in the original file.`); return true })
  untouched(p, text)
})

test('YAML: the check refuses a copy where a field the plan didn\'t change has new text, even with the same value', async () => {
  const text = shelfFile('    zip: 012345\n    flags: 0x1F\n    owner: Ann   # trailing\n')
  const tampered = (from, to) => (f) => { const t = readFileSync(f, 'utf8'); assert.ok(t.includes(from), from); writeFileSync(f, t.replace(from, to)) }
  for (const [from, to] of [['zip: 012345', 'zip: 12345'], ['0x1F', '0x1f'], ['Ann   # trailing', 'Ann # trailing']]) {
    const { p, c } = file(text, bookshelf); c.read()
    await assert.rejects(async () => c.write([{ op: 'set', id: 'a', fields: { title: 'First 2' } }], { today: TODAY, tamper: tampered(from, to) }), (e) => { assert.equal(e.code, 'check-failed', `${from}: ${e.message}`); assert.ok(e.details.some(d => /a \(.*text/.test(d)), JSON.stringify(e.details)); return true })
    untouched(p, text)
  }
})

// ---------- Numbers with decimals, whatever their size ----------
test('a number field with decimals rounds values written with an exponent (5.55e-17, 1e21, 1e-7), in JSON and YAML', async () => {
  for (const format of ['json', 'yaml']) {
    const text = format === 'json' ? '{"accounts":[{"id":"a1","balance":10.5},{"id":"a2","balance":1e-7},{"id":"a3","balance":2.5E-9}]}\n' : 'accounts:\n  - id: a1\n    balance: 10.5\n  - id: a2\n    balance: 1e-7\n  - id: a3\n    balance: 2.5E-9\n'
    const { p, c } = file(text, { format, records: 'accounts', identifier: 'id', fields: { id: { type: 'text' }, balance: { type: 'number', decimals: 2, min: 0 } } })
    assert.deepEqual(c.read().map(r => r.fields.balance), [10.5, 0, 0], format)
    assert.deepEqual(c.check(), [], `${format}: values in the file with an exponent aren't problems`)
    await c.write([{ op: 'set', id: 'a1', fields: { balance: 0.1 + 0.2 - 0.3 } }], { today: TODAY })
    assert.equal(c.read()[0].fields.balance, 0, `${format}: 5.55e-17 rounds to 0`)
    assert.ok(readFileSync(p, 'utf8').includes(format === 'json' ? '"balance":0}' : 'balance: 0\n'), readFileSync(p, 'utf8'))
    await c.write([{ op: 'set', id: 'a1', fields: { balance: 1e21 } }], { today: TODAY })
    assert.equal(c.read()[0].fields.balance, 1e21, `${format}: 1e21 stays 1e21`)
    await c.write([{ op: 'set', id: 'a1', fields: { balance: 12.345 } }], { today: TODAY })
    assert.equal(c.read()[0].fields.balance, 12.35, `${format}: an ordinary value still rounds`)
    assert.deepEqual(c.check(), [])
  }
})

// ---------- What verify sees ----------
test('verify gets the copy\'s rows as a read of it gives them, duplicates and records with no id included, each with its row', async () => {
  const people = { records: 'people', identifier: 'id', fields: { id: { type: 'text', required: true }, phone: { type: 'text' } } }
  for (const format of ['json', 'yaml']) {
    const recs = [{ id: 'p1', phone: '111' }, { id: 'p2', phone: '222' }, { id: 'p2', phone: '333' }, { phone: '444' }, { phone: '555' }]
    const text = format === 'json' ? JSON.stringify({ people: recs }, null, 2) + '\n'
      : 'people:\n  - id: p1\n    phone: "111"\n  - id: p2\n    phone: "222"\n  - id: p2\n    phone: "333"\n  - phone: "444"\n  - phone: "555"\n'
    const { p, c } = file(text, { format, ...people }); c.read()
    let got = null
    const prep = await c.prepare([{ op: 'set', id: 'p1', fields: { phone: '999' } }], { today: TODAY, verify: (snap, changed, extra) => { got = { snap, changed, extra } } })
    assert.deepEqual(got.changed, ['p1'])
    assert.deepEqual(got.extra.rows, [
      { id: 'p1', row: 0, fields: { id: 'p1', phone: '999' } },
      { id: 'p2', row: 1, fields: { id: 'p2', phone: '222' } },
      { id: 'p2', row: 2, fields: { id: 'p2', phone: '333' } },
      { id: null, row: 3, fields: { id: null, phone: '444' } },
      { id: null, row: 4, fields: { id: null, phone: '555' } },
    ], format)
    prep.commit()
    const again = jsonConnector(p, { format, ...people })
    assert.deepEqual(got.snap, again.snapshot(), 'the snapshot is still the first argument')
    assert.deepEqual(got.extra.rows.map(({ id, fields }) => ({ id, fields })), again.read(), 'the rows are a read of the written copy')
    assert.deepEqual([...new Set(again.check().map(x => x.row))], [1, 2, 3, 4], 'each row is the row check() reports')
    // An empty plan's verify gets them too.
    let empty = null; await c.prepare([], { verify: (snap, changed, extra) => { empty = extra } })
    assert.deepEqual(empty.rows, got.extra.rows)
  }
  // Keyed records: a record's row is its key, or its index where the key is there twice.
  const { c } = file('{"people":{"p1":{"phone":"1"},"p2":{"phone":"2"},"p2":{"phone":"3"}}}\n', { format: 'json', records: 'people', keyedBy: 'id', fields: { id: { type: 'text' }, phone: { type: 'text' } } }); c.read()
  let rows = null; await c.prepare([{ op: 'set', id: 'p1', fields: { phone: '9' } }], { verify: (s0, ch, extra) => { rows = extra.rows } })
  assert.deepEqual(rows.map(r => [r.id, r.row, r.fields.phone]), [['p1', 'p1', '9'], ['p2', 1, '2'], ['p2', 2, '3']])
})

afterAll(() => rmSync(work, { recursive: true, force: true }))
