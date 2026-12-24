// What each JSON and YAML write does to a file a person keeps by hand or an app writes (Test Plan
// T-U-048, T-U-050): the whole file is compared before and after, line by line with each line's
// ending, and the expected change is written out by hand, never by the yaml or JSON library the
// engine uses. Anything else the write changed fails the test. All data is made up.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { jsonConnector } from './recordsFile'
import { fileDiff } from '../../../../test/fileDiff'

let work
beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'records-write-diffs-')) })
afterEach(() => rmSync(work, { recursive: true, force: true }))
const TODAY = '2026-11-27'
const contract = (format) => ({
  format, records: 'books', identifier: 'isbn', normalize: 'digits',
  fields: {
    isbn: { path: 'isbn', type: 'text', required: true }, title: { path: 'title', type: 'text', required: true },
    authors: { path: 'authors[].name', type: 'list', of: 'text', required: true }, year: { path: 'year', type: 'number', whole: true },
    status: { path: 'status', type: 'choice', allowed: ['to-read', 'reading', 'read'], required: true },
    rating: { path: 'rating', type: 'number', min: 1, max: 5, whole: true }, tags: { path: 'tags', type: 'list', of: 'text' },
  },
  fileFields: { updated: { path: 'updated', type: 'date', onWrite: 'today' } }, check: { path: 'version', equals: 2 },
})
async function written(text, format, plan, name = 'books.' + format) {
  const p = join(work, name); writeFileSync(p, text)
  const engine = jsonConnector(p, contract(format)); engine.read()
  await engine.write(plan, { today: TODAY })
  return readFileSync(p)
}

// ---- YAML kept by hand: comments, a blank line between books, lists indented under their key --
const yaml =
  '# Reading list. Kept by hand; the app fills in "updated".\n' +
  'version: 2\n' +
  'updated: 2026-11-20\n' +
  '\n' +
  'books:\n' +
  '  # Finished in March.\n' +
  '  - isbn: 978-0-00-000001-1\n' +
  '    title: The Quiet Orchard\n' +
  '    authors:\n' +
  '      - name: Mara Ellison\n' +
  '    year: 2019\n' +
  '    status: read\n' +
  '    rating: 4\n' +
  '    tags: [fiction]\n' +
  '\n' +
  '  - isbn: 978-0-00-000002-8\n' +
  '    title: "Maps of Small Rivers"\n' +
  '    authors:\n' +
  '      - name: Tobias Wren\n' +
  '      - name: Ines Calder\n' +
  '    year: 2022\n' +
  '    status: reading   # halfway\n' +
  '    tags: [nature, essays]\n' +
  '\n' +
  '  - isbn: 978-0-00-000003-5\n' +
  '    title: Practical Bookbinding\n' +
  '    authors:\n' +
  '      - name: Hal Prentice\n' +
  '    year: 2015\n' +
  '    status: to-read\n' +
  '    tags: []\n'
const yamlUpdated = { line: 3, removed: ['updated: 2026-11-20\n'], added: ['updated: 2026-11-27\n'] }

it('T-U-048 YAML by hand: a set changes its values in place, keeps the comment beside one, and adds a new key at the end of the book', async () => {
  const after = await written(yaml, 'yaml', [{ op: 'set', id: '978-0-00-000002-8', fields: { status: 'read', rating: 5 } }])
  expect(fileDiff(yaml, after)).toEqual([
    yamlUpdated,
    { line: 22, removed: ['    status: reading   # halfway\n'], added: ['    status: read   # halfway\n'] },
    { line: 24, removed: [], added: ['    rating: 5\n'] },
  ])
})

it('T-U-048 YAML by hand: a text with ": " in it is quoted, and a flow list stays a flow list', async () => {
  const after = await written(yaml, 'yaml', [{ op: 'set', id: '978-0-00-000001-1', fields: { title: 'The Quiet Orchard: A Novel', tags: ['fiction', 'favourite'] } }])
  expect(fileDiff(yaml, after)).toEqual([
    yamlUpdated,
    { line: 8, removed: ['    title: The Quiet Orchard\n'], added: ['    title: "The Quiet Orchard: A Novel"\n'] },
    { line: 14, removed: ['    tags: [fiction]\n'], added: ['    tags: [fiction, favourite]\n'] },
  ])
})

it('T-U-048 YAML by hand: leaving a field empty takes out only its line', async () => {
  const after = await written(yaml, 'yaml', [{ op: 'set', id: '978-0-00-000002-8', fields: { year: null } }])
  expect(fileDiff(yaml, after)).toEqual([yamlUpdated, { line: 21, removed: ['    year: 2022\n'], added: [] }])
})

it('T-U-048 YAML by hand: an add appends a book at the list\'s indent, with the contract\'s keys in field order', async () => {
  const after = await written(yaml, 'yaml', [{ op: 'add', fields: { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: ['Ana Ruiz', 'Bo Lind'], year: 2024, status: 'to-read', tags: ['history'] } }])
  // A new book is laid out in block style; nothing before it moves.
  expect(fileDiff(yaml, after)).toEqual([yamlUpdated, { line: 32, removed: [], added: [
    '  - isbn: 978-0-00-000004-2\n', '    title: Salt and Ledger\n', '    authors:\n', '      - name: Ana Ruiz\n', '      - name: Bo Lind\n',
    '    year: 2024\n', '    status: to-read\n', '    tags:\n', '      - history\n',
  ] }])
})

it('T-U-048 YAML by hand: a remove takes its book with the comment above it and one blank line, and leaves the others\' text', async () => {
  const first = await written(yaml, 'yaml', [{ op: 'remove', id: '978-0-00-000001-1' }], 'first.yaml')
  expect(fileDiff(yaml, first)).toEqual([yamlUpdated, { line: 6, added: [], removed: [
    '  # Finished in March.\n', '  - isbn: 978-0-00-000001-1\n', '    title: The Quiet Orchard\n', '    authors:\n', '      - name: Mara Ellison\n',
    '    year: 2019\n', '    status: read\n', '    rating: 4\n', '    tags: [fiction]\n', '\n',
  ] }])
  const middle = await written(yaml, 'yaml', [{ op: 'remove', id: '978-0-00-000002-8' }], 'middle.yaml')
  expect(fileDiff(yaml, middle)).toEqual([yamlUpdated, { line: 15, added: [], removed: [
    '\n', '  - isbn: 978-0-00-000002-8\n', '    title: "Maps of Small Rivers"\n', '    authors:\n', '      - name: Tobias Wren\n', '      - name: Ines Calder\n',
    '    year: 2022\n', '    status: reading   # halfway\n', '    tags: [nature, essays]\n',
  ] }])
})

it('T-U-050 YAML by hand with CRLF: a set and an add keep every line\'s CRLF, and an undo puts the file back byte for byte', async () => {
  const crlf = yaml.replaceAll('\n', '\r\n')
  const p = join(work, 'crlf.yaml'); writeFileSync(p, crlf)
  const engine = jsonConnector(p, contract('yaml')); engine.read()
  await engine.write([], { today: TODAY })
  expect(readFileSync(p, 'latin1')).toBe(crlf)
  const done = (await engine.prepare([{ op: 'set', id: '978-0-00-000003-5', fields: { status: 'reading' } }, { op: 'add', fields: { isbn: '1', title: 'Kept', authors: ['Ana Ruiz'], status: 'read' } }], { today: TODAY })).commit()
  expect(fileDiff(crlf, readFileSync(p))).toEqual([
    { line: 3, removed: ['updated: 2026-11-20\r\n'], added: ['updated: 2026-11-27\r\n'] },
    { line: 30, removed: ['    status: to-read\r\n'], added: ['    status: reading\r\n'] },
    { line: 32, removed: [], added: ['  - isbn: "1"\r\n', '    title: Kept\r\n', '    authors:\r\n', '      - name: Ana Ruiz\r\n', '    status: read\r\n'] },
  ])
  done.restore()
  expect(readFileSync(p, 'latin1')).toBe(crlf)
  expect(readdirSync(work)).toEqual(['crlf.yaml'])
})

// ---- JSON as an editor keeps it: four spaces, short lists on one line -------------------------
const json =
  '{\n' +
  '    "version": 2,\n' +
  '    "updated": "2026-11-20",\n' +
  '    "books": [\n' +
  '        {\n' +
  '            "isbn": "978-0-00-000001-1",\n' +
  '            "title": "The Quiet Orchard",\n' +
  '            "authors": [{ "name": "Mara Ellison" }],\n' +
  '            "year": 2019,\n' +
  '            "status": "read",\n' +
  '            "rating": 4,\n' +
  '            "tags": ["fiction"]\n' +
  '        },\n' +
  '        {\n' +
  '            "isbn": "978-0-00-000002-8",\n' +
  '            "title": "Maps of Small Rivers",\n' +
  '            "authors": [{ "name": "Tobias Wren" }, { "name": "Ines Calder" }],\n' +
  '            "year": 2022,\n' +
  '            "status": "reading",\n' +
  '            "tags": ["nature", "essays"]\n' +
  '        }\n' +
  '    ]\n' +
  '}\n'
const jsonUpdated = { line: 3, removed: ['    "updated": "2026-11-20",\n'], added: ['    "updated": "2026-11-27",\n'] }

it('T-U-048 JSON by hand: a set changes its value in place, and a new key goes last with the comma it needs', async () => {
  const after = await written(json, 'json', [{ op: 'set', id: '978-0-00-000002-8', fields: { status: 'read', rating: 5 } }])
  expect(fileDiff(json, after)).toEqual([jsonUpdated, { line: 19,
    removed: ['            "status": "reading",\n', '            "tags": ["nature", "essays"]\n'],
    added: ['            "status": "read",\n', '            "tags": ["nature", "essays"],\n', '            "rating": 5\n'] }])
})

it('T-U-048 JSON by hand: a one-line list is changed on its one line', async () => {
  const after = await written(json, 'json', [{ op: 'set', id: '978-0-00-000001-1', fields: { title: 'The Quiet Orchard: A Novel', tags: ['fiction', 'favourite'] } }])
  expect(fileDiff(json, after)).toEqual([
    jsonUpdated,
    { line: 7, removed: ['            "title": "The Quiet Orchard",\n'], added: ['            "title": "The Quiet Orchard: A Novel",\n'] },
    { line: 12, removed: ['            "tags": ["fiction"]\n'], added: ['            "tags": ["fiction", "favourite"]\n'] },
  ])
})

it('T-U-048 JSON by hand: an add appends a book at the file\'s indent; a remove takes out its book and one comma', async () => {
  const added = await written(json, 'json', [{ op: 'add', fields: { isbn: '978-0-00-000004-2', title: 'Salt and Ledger', authors: ['Ana Ruiz', 'Bo Lind'], year: 2024, status: 'to-read', tags: ['history'] } }], 'added.json')
  // The new book is laid out one value to a line, in the file's four spaces.
  expect(fileDiff(json, added)).toEqual([jsonUpdated, { line: 21, removed: [], added: [
    '        },\n', '        {\n', '            "isbn": "978-0-00-000004-2",\n', '            "title": "Salt and Ledger",\n', '            "authors": [\n',
    '                {\n', '                    "name": "Ana Ruiz"\n', '                },\n', '                {\n', '                    "name": "Bo Lind"\n', '                }\n',
    '            ],\n', '            "year": 2024,\n', '            "status": "to-read",\n', '            "tags": [\n', '                "history"\n', '            ]\n',
  ] }])
  const first = await written(json, 'json', [{ op: 'remove', id: '978-0-00-000001-1' }], 'first.json')
  expect(fileDiff(json, first)).toEqual([jsonUpdated, { line: 5, added: [], removed: [
    '        {\n', '            "isbn": "978-0-00-000001-1",\n', '            "title": "The Quiet Orchard",\n', '            "authors": [{ "name": "Mara Ellison" }],\n',
    '            "year": 2019,\n', '            "status": "read",\n', '            "rating": 4,\n', '            "tags": ["fiction"]\n', '        },\n',
  ] }])
  const last = await written(json, 'json', [{ op: 'remove', id: '978-0-00-000002-8' }], 'last.json')
  expect(fileDiff(json, last)).toEqual([jsonUpdated, { line: 13, added: [], removed: [
    '        },\n', '        {\n', '            "isbn": "978-0-00-000002-8",\n', '            "title": "Maps of Small Rivers",\n',
    '            "authors": [{ "name": "Tobias Wren" }, { "name": "Ines Calder" }],\n', '            "year": 2022,\n', '            "status": "reading",\n', '            "tags": ["nature", "essays"]\n',
  ] }])
})

it('T-U-050 JSON with comments and trailing commas, as an editor keeps it: a set keeps both, and nothing to change keeps every byte', async () => {
  const jsonc = readFileSync(join(import.meta.dirname, '../stress/corpus/records-file/editor.jsonc'), 'utf8')
  const items = { format: 'json', records: 'library.items', identifier: 'id', fields: { id: { path: 'id', type: 'text' }, name: { path: 'name', type: 'text' } } }
  const p = join(work, 'editor.jsonc'); writeFileSync(p, jsonc)
  const engine = jsonConnector(p, items); engine.read()
  await engine.write([])
  expect(readFileSync(p, 'utf8')).toBe(jsonc)
  await engine.write([{ op: 'set', id: 'b', fields: { name: 'Second, revised' } }])
  expect(fileDiff(jsonc, readFileSync(p))).toEqual([{ line: 6,
    removed: ['\t\t\t{"id":"b","name":"Second","vendor":{"keep":true}},\n'],
    added: ['\t\t\t{"id":"b","name":"Second, revised","vendor":{"keep":true}},\n'] }])
})
