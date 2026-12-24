import { afterAll, test as vitestTest } from 'vitest'
// Tests for the CSV engine's dialect settings (delimiter, decimal mark, date format, yes/no words)
// and its identifier rules; then encodings, quotes, line endings, plan mistakes and the file itself.
// Plain node: `node kit/csv/csv-connector.test.mjs`.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs, { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync, chmodSync, symlinkSync, realpathSync, lstatSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, basename } from 'node:path'
import { csvConnector, detectDelimiter } from './csvConnector'
import { englishT } from '../../../../shared/i18n'
// The converted POC CSV suite (Test Plan T-U-044): every case carries the ID.
const test = (name, fn) => vitestTest('T-U-044 ' + name, fn)

const ROOT = resolve(import.meta.dirname, '../fixtures')
const work = mkdtempSync(join(tmpdir(), 'csv-connector-test-'))
const BOM = '﻿'
// Writes are async; reads aren't. Either way the call must fail with this code.
const throwsCode = (fn, code) => assert.rejects(async () => fn(), (e) => { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return true })

// The expenses sample, with an added first column "Nr" (101..105) as the identifier.
const sample = readFileSync(join(ROOT, 'samples/expenses/expenses.csv'), 'utf8')
assert.ok(sample.startsWith(BOM) && sample.endsWith('\r\n'), 'the sample is BOM + CRLF')
const numbered = BOM + sample.slice(1).split('\r\n').map((l, i) => (l === '' ? l : `${i === 0 ? 'Nr' : 100 + i};${l}`)).join('\r\n')
// The records of a BOM + CRLF file, without the empty piece after the final CRLF.
const lines = (text) => text.slice(1).replace(/\r\n$/, '').split('\r\n')

const contract = (over = {}, fieldsOver = {}) => ({
  format: 'csv', delimiter: ';', decimal: ',', dateFormat: 'DD.MM.YYYY', headerRow: 1, identifier: 'nr',
  fields: {
    nr: { column: 'Nr', type: 'number', whole: true, required: true },
    date: { column: 'Datum', type: 'date', required: true },
    description: { column: 'Beschreibung', type: 'text', required: true },
    amount: { column: 'Betrag', type: 'number', min: 0, decimals: 2, required: true },
    category: { column: 'Kategorie', type: 'choice', allowed: ['Büro', 'Essen', 'Reise'], required: true },
    receipt: { column: 'Beleg', type: 'yesno', values: ['ja', 'nein'], required: true },
    ...fieldsOver,
  },
  ...over,
})
let n = 0
function fresh(text = numbered, c = contract()) {
  const p = join(work, `expenses-${++n}.csv`); writeFileSync(p, text)
  return { p, c: csvConnector(p, c) }
}
// After a write: every line but the ones named is byte for byte the same; BOM, CRLF, final CRLF kept.
function assertOnlyChanged(before, after, { changedAt = [], removedAt = [], added = 0 }) {
  assert.ok(after.startsWith(BOM), 'BOM kept')
  assert.ok(after.endsWith('\r\n') && !after.endsWith('\r\n\r\n'), 'one final CRLF kept')
  assert.ok(!/[^\r]\n/.test(after), 'every line ends in CRLF')
  const b = lines(before).filter((_, i) => !removedAt.includes(i)); const a = lines(after)
  assert.equal(a.length, b.length + added)
  b.forEach((l, i) => { if (!changedAt.includes(i)) assert.equal(a[i], l, `line ${i} unchanged`) })
}


test('reads a European CSV: decimal commas, DD.MM.YYYY dates, ja/nein, a quoted ";"', async () => {
  const { c } = fresh()
  const rows = c.read()
  assert.equal(rows.length, 5)
  assert.deepEqual(rows[0], { id: '101', fields: { nr: 101, date: '2026-11-03', description: 'Bäckerei Krume', amount: 4.8, category: 'Essen', receipt: false } })
  assert.deepEqual(rows[1].fields, { nr: 102, date: '2026-11-05', description: 'Bahn; Monatskarte', amount: 89, category: 'Reise', receipt: true })
  assert.equal(rows[4].fields.amount, 140)
  assert.deepEqual(c.check(), [])
  assert.deepEqual(Object.keys(c.snapshot()), ['101', '102', '103', '104', '105'])
})

test('a set rewrites only its line, with a decimal comma, DD.MM.YYYY and ja', async () => {
  const { p, c } = fresh(); c.read()
  const out = await c.write([{ op: 'set', id: 103, fields: { amount: 1234.5, date: '2026-12-01', receipt: false } }])
  assert.deepEqual(out, { changed: ['103'] })
  const after = readFileSync(p, 'utf8')
  assertOnlyChanged(numbered, after, { changedAt: [3] })
  assert.equal(lines(after)[3], '103;01.12.2026;Bürobedarf Klammer;1234,50;Büro;nein')
  const r = c.read().find(x => x.id === '103')
  assert.deepEqual(r.fields, { nr: 103, date: '2026-12-01', description: 'Bürobedarf Klammer', amount: 1234.5, category: 'Büro', receipt: false })
})

test('an add appends one line in the file\'s dialect and keeps the rest', async () => {
  const { p, c } = fresh(); c.read()
  const out = await c.write([{ op: 'add', fields: { nr: 106, date: '2026-11-24', description: 'Taxi; Flughafen', amount: 38.5, category: 'Reise', receipt: true } }])
  assert.deepEqual(out, { changed: ['106'] })
  const after = readFileSync(p, 'utf8')
  assertOnlyChanged(numbered, after, { added: 1 })
  assert.equal(lines(after)[6], '106;24.11.2026;"Taxi; Flughafen";38,50;Reise;ja')
  assert.ok(Object.keys(c.snapshot()).includes(out.changed[0]), 'changed uses the snapshot\'s id form')
})

test('a remove drops only its line', async () => {
  const { p, c } = fresh(); c.read()
  const out = await c.write([{ op: 'remove', id: '102' }])
  assert.deepEqual(out, { changed: ['102'] })
  assertOnlyChanged(numbered, readFileSync(p, 'utf8'), { removedAt: [2] })
  assert.deepEqual(Object.keys(c.snapshot()), ['101', '103', '104', '105'])
})

test('decimals: read rounded, written with exactly that many places; shortest form without', async () => {
  const { c } = fresh(numbered.replace('4,80', '4,806'))
  assert.equal(c.read()[0].fields.amount, 4.81)
  const plain = fresh(numbered, contract({}, { amount: { column: 'Betrag', type: 'number', min: 0 } }))
  plain.c.read(); await plain.c.write([{ op: 'set', id: '101', fields: { amount: 5 } }])
  assert.equal(lines(readFileSync(plain.p, 'utf8'))[1], '101;03.11.2026;Bäckerei Krume;5;Essen;nein')
  await plain.c.write([{ op: 'set', id: '101', fields: { amount: 0.125 } }])
  assert.equal(lines(readFileSync(plain.p, 'utf8'))[1].split(';')[3], '0,125')
})

test('number checks: thousands separators, min, whole, and "4.80" in a decimal-comma file', async () => {
  const { c } = fresh(numbered.replace('4,80', '1.234,50').replace('89,00', '-1,00').replace('23,45', '4.80').replace('\r\n105;', '\r\n105,5;'))
  const rows = c.read()
  assert.equal(rows[0].fields.amount, 1234.5)
  const problems = c.check().map(x => `${x.id} ${x.field} ${x.problem}`)
  assert.deepEqual(problems.sort(), ['102 amount', '103 amount', '105.5 nr'].map(head => head + ' ' + englishT('engines:shared.notValidNumber')))
})

test('the check catches a bad date (and a date in the wrong format)', async () => {
  const { c } = fresh(numbered.replace('12.11.2026', '31.02.2026').replace('19.11.2026', '2026-11-19'))
  assert.deepEqual(c.check(), [
    { id: '103', row: 4, field: 'date', problem: englishT('engines:shared.notADate') },
    { id: '104', row: 5, field: 'date', problem: englishT('engines:shared.notADate') },
  ])
})

test('a write that would produce a bad date is refused and the file is untouched', async () => {
  const { p, c } = fresh(); c.read()
  await throwsCode(() => c.write([{ op: 'set', id: '101', fields: { date: '3 Nov' } }]), 'contract')
  assert.equal(readFileSync(p, 'utf8'), numbered)
  assert.deepEqual(readdirSync(work).filter(f => f.endsWith('.tmp')), [], 'no copy left behind')
})

test('other date formats: MM/DD/YYYY, D.M.YYYY; ISO only without a dateFormat', async () => {
  const us = fresh(numbered.replace('03.11.2026', '11/03/2026'), contract({ dateFormat: 'MM/DD/YYYY' }))
  assert.equal(us.c.read()[0].fields.date, '2026-11-03')
  const short = fresh(numbered, contract({ dateFormat: 'D.M.YYYY' })); short.c.read()
  assert.equal(short.c.read()[0].fields.date, '2026-11-03', 'D.M.YYYY reads padded days too')
  await short.c.write([{ op: 'set', id: '101', fields: { date: '2026-01-05' } }])
  assert.equal(lines(readFileSync(short.p, 'utf8'))[1].split(';')[1], '5.1.2026')
  const iso = fresh(numbered.replace('03.11.2026', '2026-11-03'), contract({ dateFormat: undefined }))
  assert.equal(iso.c.read()[0].fields.date, '2026-11-03')
  assert.equal(iso.c.check().filter(x => x.field === 'date').length, 4, 'the four DD.MM.YYYY dates are problems')
})

test('yes/no words match ignoring case; anything else is a problem', async () => {
  const { c } = fresh(numbered.replace(';ja\r\n', ';JA\r\n').replace(';nein\r\n', ';vielleicht\r\n'))
  assert.equal(c.read()[1].fields.receipt, true)
  assert.deepEqual(c.check(), [{ id: '101', row: 2, field: 'receipt', problem: 'not ja or nein' }])
})

test('T-U-030 a choice typed in another case reads as the allowed value', async () => {
  const { c } = fresh(numbered.replace(';Essen;', ';essen;'))
  assert.equal(c.read()[0].fields.category, 'Essen')
  assert.deepEqual(c.check(), [])
})

test('a number identifier works for set and remove, by number or text', async () => {
  const { p, c } = fresh(); c.read()
  assert.deepEqual(await c.write([{ op: 'set', id: 104, fields: { category: 'Büro' } }]), { changed: ['104'] })
  assert.deepEqual(await c.write([{ op: 'remove', id: ' 105 ' }]), { changed: ['105'] })
  assert.deepEqual(Object.keys(c.snapshot()), ['101', '102', '103', '104'])
  assert.equal(lines(readFileSync(p, 'utf8'))[4], '104;19.11.2026;Café Mohn;12,50;Büro;nein')
  await throwsCode(() => c.write([{ op: 'remove', id: 999 }]), 'not-found')
})

test('T-U-030 text identifiers ignore case and spaces: lookup, duplicates, snapshot ids', async () => {
  const text = BOM + sample.slice(1).split('\r\n').map((l, i) => (l === '' ? l : `${i === 0 ? 'Code' : ['', 'AB-1', 'ab-2', 'Ab-3', 'aB-4', 'AB-5'][i]};${l}`)).join('\r\n')
  const k = contract({ identifier: 'code' }, { code: { column: 'Code', type: 'text', required: true } }); delete k.fields.nr
  const { c } = fresh(text, k)
  c.read()
  assert.ok(Object.keys(c.snapshot()).includes('AB-1'))
  await throwsCode(() => c.write([{ op: 'add', fields: { code: ' ab-1 ', date: '2026-11-24', description: 'x', amount: 1, category: 'Büro', receipt: true } }]), 'duplicate')
  assert.deepEqual(await c.write([{ op: 'set', id: 'ab-1', fields: { receipt: true } }]), { changed: ['AB-1'] }, 'changed is the snapshot key')
  // Two adds in one plan that differ only in case.
  await throwsCode(() => c.write([
    { op: 'add', fields: { code: 'NEW', date: '2026-11-24', description: 'x', amount: 1, category: 'Büro', receipt: true } },
    { op: 'add', fields: { code: 'new', date: '2026-11-24', description: 'y', amount: 1, category: 'Büro', receipt: true } },
  ]), 'duplicate')
})

test('a duplicate number id is refused', async () => {
  const { p, c } = fresh(); c.read()
  await throwsCode(() => c.write([{ op: 'add', fields: { nr: 101, date: '2026-11-24', description: 'x', amount: 1, category: 'Büro', receipt: true } }]), 'duplicate')
  assert.equal(readFileSync(p, 'utf8'), numbered)
})

test('the check flags an identifier used twice in the file', async () => {
  const { c } = fresh(numbered.replace('\r\n102;', '\r\n101;'))
  assert.deepEqual(c.check().map(x => x.id), ['101', '101'])
})

test('delimiter detection from the header: ";", tab, "|", ",", and not inside quotes', async () => {
  assert.equal(detectDelimiter('Datum;Beschreibung;Betrag'), ';')
  assert.equal(detectDelimiter('a\tb\tc'), '\t')
  assert.equal(detectDelimiter('a|b|c'), '|')
  assert.equal(detectDelimiter('name,email,company,status'), ',')
  assert.equal(detectDelimiter('"a;b;c";"d,e"'.replace(';"d', ',"d')), ',', 'semicolons inside quotes don\'t count')
  assert.equal(detectDelimiter('single'), ',')
  // No delimiter in the contract: the expenses copy is read as ";", and writes use it.
  const { p, c } = fresh(numbered, contract({ delimiter: undefined })); c.read()
  assert.equal(c.read()[1].fields.description, 'Bahn; Monatskarte')
  await c.write([{ op: 'set', id: '101', fields: { receipt: true } }])
  assert.equal(lines(readFileSync(p, 'utf8'))[1], '101;03.11.2026;Bäckerei Krume;4,80;Essen;ja')
  // A tab-separated file with a quoted newline.
  const tsv = 'Nr\tName\n1\t"two\nlines"\n2\tplain\n'
  const t = fresh(tsv, { identifier: 'nr', fields: { nr: { column: 'Nr', type: 'number' }, name: { column: 'Name', type: 'text' } } }); t.c.read()
  assert.equal(t.c.read()[0].fields.name, 'two\nlines')
  await t.c.write([{ op: 'set', id: 2, fields: { name: 'a\tb' } }])
  assert.equal(readFileSync(t.p, 'utf8'), 'Nr\tName\n1\t"two\nlines"\n2\t"a\tb"\n')
})

test('a missing file is a no-file error for read, check, snapshot and write', async () => {
  const p = join(work, 'gone.csv'); const c = csvConnector(p, contract())
  for (const call of [() => c.read(), () => c.check(), () => c.snapshot(), () => c.write([{ op: 'remove', id: '101' }])]) {
    await assert.rejects(async () => call(), (e) => e.code === 'no-file' && e.message === 'gone.csv isn\'t there.')
  }
  assert.ok(!existsSync(p))
})

test('allowedFrom and other settings a CSV can\'t have are contract errors', async () => {
  const { c } = fresh(numbered, contract({}, { category: { column: 'Kategorie', type: 'choice', allowedFrom: { sheet: 'Lists', column: 'A' } } }))
  await throwsCode(() => c.read(), 'contract')
  await throwsCode(() => fresh(numbered, contract({ decimal: ';' })).c.read(), 'contract')
  await throwsCode(() => fresh(numbered, contract({ delimiter: ';;' })).c.read(), 'contract')
  await throwsCode(() => fresh(numbered, contract({ dateFormat: 'DD.MM' })).c.read(), 'contract')
})

test('the people sample (no new settings) reads as before', async () => {
  const peopleContract = JSON.parse(readFileSync(join(ROOT, 'extensions/people-csv/sources/people.contract.json'), 'utf8'))
  const { c } = fresh(readFileSync(join(ROOT, 'samples/people-csv/people.csv'), 'utf8'), peopleContract)
  const rows = c.read()
  // What the engine read before the dialect settings were added.
  assert.deepEqual(rows, [
    { id: 'avery@northwind.example', fields: { name: 'Avery Hart', email: 'avery@northwind.example', company: 'Northwind', status: 'Lead' } },
    { id: 'blake@contoso.example', fields: { name: 'Blake Moreno', email: 'blake@contoso.example', company: 'Contoso, Inc.', status: 'Won' } },
    { id: 'kit@contoso.example', fields: { name: 'Kit "KC" Cole', email: 'kit@contoso.example', company: 'Contoso', status: 'Proposal' } },
    { id: 'emery@litware.example', fields: { name: 'Emery Shah', email: 'emery@litware.example', company: 'Litware', status: 'Won' } },
  ])
  assert.deepEqual(c.check(), [])
})

// Small made-up files, for the dialect, encoding and safety cases.
const small = { identifier: 'id', fields: { id: { column: 'ID', type: 'text', required: true }, name: { column: 'Name', type: 'text' }, qty: { column: 'Qty', type: 'number' } } }
function make(content, c = small) {
  const p = join(work, `small-${++n}.csv`); writeFileSync(p, content)
  return { p, c: csvConnector(p, c) }
}
const text = (p) => readFileSync(p, 'utf8')
const noCopyLeft = () => assert.deepEqual(readdirSync(work).filter(f => f.endsWith('.tmp')), [], 'no copy left behind')
// A write that must be refused with `code`, leaving the file byte for byte as it was.
async function refused(p, fn, code) {
  const was = readFileSync(p)
  await throwsCode(fn, code)
  assert.ok(readFileSync(p).equals(was), 'the file is untouched'); noCopyLeft()
}
const utf16 = (s, be = false) => { const le = Buffer.from(s, 'utf16le'); if (be) le.swap16(); return Buffer.concat([Buffer.from(be ? [0xfe, 0xff] : [0xff, 0xfe]), le]) }


test('a quote inside an unquoted field is just text, and the rest of the file still reads', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,55" TV,2\nA2,Radio,3\nA3,"Lamp, tall",4\n')
  assert.deepEqual(c.read().map(r => [r.id, r.fields.name]), [['A1', '55" TV'], ['A2', 'Radio'], ['A3', 'Lamp, tall']])
  await c.write([{ op: 'set', id: 'A3', fields: { qty: 9 } }])
  assert.equal(text(p), 'ID,Name,Qty\nA1,55" TV,2\nA2,Radio,3\nA3,"Lamp, tall",9\n')
})

test('a quoted field that is never closed is a contract error, never a swallowed file', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,"Pen,2\nA2,Radio,3\n')
  await throwsCode(() => c.read(), 'contract')
  await throwsCode(() => c.check(), 'contract')
  await refused(p, () => c.write([{ op: 'set', id: 'A2', fields: { qty: 1 } }]), 'contract')
})

test('a set keeps the other cells of its record exactly as written, quoting included', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,"Pen, ""blue""",2\nA2,"Ink",3\n'); c.read()
  await c.write([{ op: 'set', id: 'A2', fields: { qty: 4 } }])
  assert.equal(text(p), 'ID,Name,Qty\nA1,"Pen, ""blue""",2\nA2,"Ink",4\n')
  assert.equal(c.read()[0].fields.name, 'Pen, "blue"')
})

test('mixed CRLF and LF lines: all read, each untouched line keeps its own ending', async () => {
  const { p, c } = make('ID,Name,Qty\r\nA1,Pen,2\r\nA2,Radio,3\nA3,Lamp,4\r\n')
  assert.deepEqual(c.read().map(r => r.id), ['A1', 'A2', 'A3'])
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }, { op: 'add', fields: { id: 'A4', name: 'Fan', qty: 1 } }])
  assert.equal(text(p), 'ID,Name,Qty\r\nA1,Pen,5\r\nA2,Radio,3\nA3,Lamp,4\r\nA4,Fan,1\r\n', 'a new line takes the most common ending')
})

test('old Mac files (CR only) read and write with CR', async () => {
  const { p, c } = make('ID,Name,Qty\rA1,Pen,2\rA2,Radio,3\r')
  assert.deepEqual(c.read().map(r => [r.id, r.fields.qty]), [['A1', 2], ['A2', 3]])
  await c.write([{ op: 'set', id: 'A2', fields: { name: 'Clock' } }, { op: 'add', fields: { id: 'A3', name: 'Fan', qty: 1 } }])
  assert.equal(text(p), 'ID,Name,Qty\rA1,Pen,2\rA2,Clock,3\rA3,Fan,1\r')
})

test('a file without a final newline keeps none, after an add and after removing the last record', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\nA2,Radio,3'); c.read()
  await c.write([{ op: 'add', fields: { id: 'A3', name: 'Fan', qty: 1 } }])
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,2\nA2,Radio,3\nA3,Fan,1')
  await c.write([{ op: 'remove', id: 'A3' }])
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,2\nA2,Radio,3')
})

test('a checked row must contain exactly the planned cells, including on add', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n')
  for (const step of [
    { op: 'set', id: 'A1', fields: { name: 'Pencil' } },
    { op: 'add', fields: { id: 'A2', name: 'Pencil', qty: 1 } },
  ]) {
    const tamper = copy => writeFileSync(copy, text(copy).replace('Pencil', 'Crayon'))
    await refused(p, () => c.prepare([step], { tamper }), 'check-failed')
  }
})

test('correcting another field leaves a pre-existing problem on that row visible', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,broken\n')
  const before = c.check()
  assert.ok(before.some(issue => issue.field === 'qty'))
  await c.write([{ op: 'set', id: 'A1', fields: { name: 'Pencil' } }])
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pencil,broken\n')
  assert.deepEqual(c.check(), before)
})

test('an add followed by a remove in the same plan leaves the original bytes', async () => {
  const original = 'ID,Name,Qty\nA1,Pen,2\n,,,\n'
  const { p, c } = make(original)
  await c.write([{ op: 'add', fields: { id: 'A2', name: 'Pencil', qty: 1 } }, { op: 'remove', id: 'A2' }])
  assert.equal(text(p), original)
})

test('the check refuses a copy where an untouched line\'s ending changed', async () => {
  const { p, c } = make('ID,Name,Qty\r\nA1,Pen,2\r\nA2,Radio,3\nA3,Lamp,4\r\n'); c.read()
  await refused(p, () => c.write([{ op: 'set', id: 'A3', fields: { qty: 1 } }], { tamper: (tmp) => writeFileSync(tmp, readFileSync(tmp, 'latin1').replace('A1,Pen,2\r\n', 'A1,Pen,2\n'), 'latin1') }), 'check-failed')
})

test('the check refuses a copy where an untouched record is written differently but reads the same', async () => {
  // Same values, different bytes: only the byte-for-byte check of untouched records can see these.
  for (const [from, to] of [['A1,Pen,2', '"A1",Pen,2'], ['A1,Pen,2', 'A1,Pen,2.0'], ['A1,Pen,2', 'A1, Pen,2'], ['ID,Name,Qty', '"ID",Name,Qty']]) {
    const { p, c } = make('ID,Name,Qty\r\nA1,Pen,2\r\nA2,Radio,3\r\n'); c.read()
    await refused(p, () => c.write([{ op: 'set', id: 'A2', fields: { qty: 1 } }], { tamper: (tmp) => writeFileSync(tmp, readFileSync(tmp, 'latin1').replace(from, to), 'latin1') }), 'check-failed')
  }
})

test('cells past the last header are kept when their row is set; short rows read as empty', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2,call supplier,urgent\nA2,Radio\n')
  assert.deepEqual(c.read()[1].fields, { id: 'A2', name: 'Radio', qty: null })
  assert.deepEqual(c.check(), [])
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }, { op: 'set', id: 'A2', fields: { name: 'Clock' } }])
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,5,call supplier,urgent\nA2,Clock,\n')
})

test('Excel\'s "sep=;" line sets the delimiter, comes before the header, and is kept', async () => {
  const { p, c } = make('sep=;\r\nID;Name;Qty\r\nA1;Pen, blue;2\r\n')
  assert.deepEqual(c.read(), [{ id: 'A1', fields: { id: 'A1', name: 'Pen, blue', qty: 2 } }])
  await c.write([{ op: 'add', fields: { id: 'A2', name: 'Ink', qty: 3 } }])
  assert.equal(text(p), 'sep=;\r\nID;Name;Qty\r\nA1;Pen, blue;2\r\nA2;Ink;3\r\n')
  await throwsCode(() => make('sep=;\nID;Name;Qty\n', { ...small, delimiter: ',' }).c.read(), 'contract')
})


test('numbers in any valid form read correctly', async () => {
  const { c } = make('ID,Name,Qty\nA1,a,1e-7\nA2,b,1E21\nA3,c,-0\nA4,d,.5\nA5,e,+5\nA6,f,2.5E+3\nA7,g,1e999\nA8,h,0x10\n')
  const q = Object.fromEntries(c.read().map(r => [r.id, r.fields.qty]))
  assert.equal(q.A1, 1e-7); assert.equal(q.A2, 1e21); assert.ok(Object.is(q.A3, -0) || q.A3 === 0); assert.equal(q.A4, 0.5); assert.equal(q.A5, 5); assert.equal(q.A6, 2500)
  assert.deepEqual(c.check().map(x => [x.id, x.problem]), [['A7', englishT('engines:shared.notValidNumber')], ['A8', englishT('engines:shared.notValidNumber')]])
  const comma = make('ID;Name;Qty\nA1;a;1,5e3\nA2;b;,25\n', { ...small, decimal: ',' })
  assert.deepEqual(comma.c.read().map(r => r.fields.qty), [1500, 0.25])
})

test('numbers are written without exponents, unless the cell already had one', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,a,1\nA2,b,1\nA3,c,1E+5\nA4,d,1\n'); c.read()
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 1e21 } }, { op: 'set', id: 'A2', fields: { qty: 1e-7 } }, { op: 'set', id: 'A3', fields: { qty: 2e30 } }, { op: 'set', id: 'A4', fields: { qty: -1.5e-10 } }])
  assert.equal(text(p), 'ID,Name,Qty\nA1,a,1000000000000000000000\nA2,b,0.0000001\nA3,c,2E+30\nA4,d,-0.00000000015\n')
  assert.deepEqual(c.read().map(r => r.fields.qty), [1e21, 1e-7, 2e30, -1.5e-10])
  const dec = make('ID;Name;Qty\nA1;a;1\nA2;b;1\n', { ...small, decimal: ',', fields: { ...small.fields, qty: { column: 'Qty', type: 'number', decimals: 2 } } }); dec.c.read()
  await dec.c.write([{ op: 'set', id: 'A1', fields: { qty: 1e-7 } }, { op: 'set', id: 'A2', fields: { qty: 1e22 } }])
  assert.equal(text(dec.p), 'ID;Name;Qty\nA1;a;0,00\nA2;b;10000000000000000000000,00\n')
})

test('text starting with =, +, -, @, tab or CR is written with a leading \' and read back exactly', async () => {
  const values = ['=HYPERLINK("http://x.example","click")', '+1', '-x', '@SUM(A1)', '\tx', '\rx', '\'=already', '\'plain', 'a=b']
  const { p, c } = make('ID,Name,Qty\nA0,Pen,-5\n'); c.read()
  await c.write(values.map((v, i) => ({ op: 'add', fields: { id: `A${i + 1}`, name: v, qty: -i } })))
  const written = text(p).split('\n').slice(2, -1)
  assert.deepEqual(written.map(l => l.split(',')[0]), values.map((_, i) => `A${i + 1}`))
  assert.ok(written[0].startsWith('A1,"\'=HYPERLINK('), written[0])
  assert.ok(written[1].startsWith('A2,\'+1,'), written[1]); assert.ok(written[2].startsWith('A3,\'-x,-2'), 'a negative number is not text')
  assert.ok(written[6].startsWith('A7,\'\'=already'), written[6]); assert.ok(written[7].startsWith('A8,\'plain'), written[7]); assert.ok(written[8].startsWith('A9,a=b'))
  assert.deepEqual(c.read().slice(1).map(r => r.fields.name), values)
  assert.equal(c.read()[0].fields.qty, -5)
  // A cell another app escaped the same way reads without the mark.
  assert.equal(make('ID,Name,Qty\nA1,\'=1+1,2\n').c.read()[0].fields.name, '=1+1')
})

test('values a CSV file can\'t hold faithfully are refused: NaN, Infinity, a day that doesn\'t exist', async () => {
  const k = { ...small, dateFormat: 'DD.MM.YYYY', fields: { ...small.fields, due: { column: 'Due', type: 'date' } } }
  const { p, c } = make('ID,Name,Qty,Due\nA1,Pen,2,01.02.2026\n', k); c.read()
  for (const qty of [NaN, Infinity, -Infinity]) await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { qty } }]), 'invalid-value')
  await refused(p, () => c.write([{ op: 'add', fields: { id: 'A2', qty: NaN } }]), 'invalid-value')
  for (const due of ['2026-02-30', '2026-13-01', '2025-02-29']) await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { due } }]), 'invalid-value')
  await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { name: { text: 'x' } } }]), 'invalid-value')
  await c.write([{ op: 'set', id: 'A1', fields: { due: '2028-02-29' } }])
  assert.equal(text(p), 'ID,Name,Qty,Due\nA1,Pen,2,29.02.2028\n')
})


test('Windows-1252: read in its own encoding; untouched records stay byte for byte; new text in 1252', async () => {
  const { p, c } = make(Buffer.from('ID;Name;Qty\nA1;Caf\xe9 \x80;2\nA2;Tea;1\n', 'latin1'), { ...small, delimiter: ';' })
  assert.equal(c.read()[0].fields.name, 'Café €')
  await c.write([{ op: 'set', id: 'A2', fields: { name: 'Thé €' } }])
  assert.ok(readFileSync(p).equals(Buffer.from('ID;Name;Qty\nA1;Caf\xe9 \x80;2\nA2;Th\xe9 \x80;1\n', 'latin1')))
  await refused(p, () => c.write([{ op: 'set', id: 'A2', fields: { name: '日本' } }]), 'invalid-value')
})

test('UTF-8 with and without a BOM is kept as it is', async () => {
  for (const bom of ['', BOM]) {
    const { p, c } = make(`${bom}ID,Name,Qty\nA1,Café,2\n`); assert.equal(c.read()[0].fields.name, 'Café')
    await c.write([{ op: 'add', fields: { id: 'A2', name: 'Thé', qty: 1 } }])
    assert.equal(text(p), `${bom}ID,Name,Qty\nA1,Café,2\nA2,Thé,1\n`)
  }
})

test('UTF-16 LE and BE with a BOM read (no "Column missing") and write in their own encoding', async () => {
  for (const be of [false, true]) {
    const { p, c } = make(utf16('ID\tName\tQty\r\nA1\tCafé\t2\r\n', be))
    assert.deepEqual(c.read(), [{ id: 'A1', fields: { id: 'A1', name: 'Café', qty: 2 } }])
    await c.write([{ op: 'add', fields: { id: 'A2', name: 'Tee 日本', qty: 1 } }])
    assert.ok(readFileSync(p).equals(utf16('ID\tName\tQty\r\nA1\tCafé\t2\r\nA2\tTee 日本\t1\r\n', be)), be ? 'BE' : 'LE')
  }
})

test('an encoding that can\'t be told is read but not written (unknown-encoding); the contract can name it', async () => {
  // 0x81 is in no encoding this engine can tell: not UTF-8, and unused in Windows-1252.
  // Refused on purpose (REQ-016): written back in a guessed encoding, every accented letter in
  // the file could turn into other characters.
  const odd = Buffer.from('ID,Name,Qty\nA1,Caf\xe9\x81,2\n', 'latin1')
  const { p, c } = make(odd)
  assert.equal(c.read()[0].id, 'A1')
  await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { qty: 3 } }]), 'unknown-encoding')
  await assert.rejects(c.write([{ op: 'set', id: 'A1', fields: { qty: 3 } }]), (e) => e.message === `${basename(p)}'s text encoding can't be told for sure, so it isn't changed. Save it as CSV UTF-8, then try again.`)
  // UTF-16 without its BOM.
  const nobom = make(Buffer.from('ID,Name,Qty\nA1,Pen,2\n', 'utf16le'))
  assert.equal(nobom.c.read()[0].fields.name, 'Pen')
  await refused(nobom.p, () => nobom.c.write([{ op: 'set', id: 'A1', fields: { qty: 3 } }]), 'unknown-encoding')
  // Named in the contract: written in that encoding.
  const named = make(odd, { ...small, encoding: 'windows-1252' }); named.c.read()
  await named.c.write([{ op: 'set', id: 'A1', fields: { qty: 3 } }])
  assert.ok(readFileSync(named.p).equals(Buffer.from('ID,Name,Qty\nA1,Caf\xe9\x81,3\n', 'latin1')))
  // A named encoding the file isn't in is refused for writes too, and an unknown name is a contract error.
  const wrong = make(odd, { ...small, encoding: 'utf-8' }); wrong.c.read()
  await refused(wrong.p, () => wrong.c.write([{ op: 'set', id: 'A1', fields: { qty: 3 } }]), 'unknown-encoding')
  await throwsCode(() => make(odd, { ...small, encoding: 'ebcdic' }).c.read(), 'contract')
})


test('plan mistakes are invalid-plan, and nothing is written', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n'); c.read()
  const bad = [
    { op: 'add', fields: { id: 'A2', name: 'x' } },
    [{ op: 'update', id: 'A1', fields: { qty: 7 } }],
    [{ op: 'set', id: 'A1', fields: { quantity: 9 } }],
    [{ op: 'add', fields: { id: 'A2', colour: 'red' } }],
    [{ op: 'add', fields: { name: 'nameless' } }],
    [{ op: 'add', fields: { id: '  ', name: 'blank' } }],
    [{ op: 'set', fields: { qty: 1 } }],
    [{ op: 'set', id: 'A1', row: 2, fields: { qty: 1 } }],
    [{ op: 'set', id: 'A1' }],
    [{ op: 'remove', row: 'two' }],
    [null],
  ]
  for (const plan of bad) await refused(p, () => c.write(plan), 'invalid-plan')
})

test('check() gives each problem\'s row: the record\'s position in the file', async () => {
  const { c } = make('sep=,\nID,Name,Qty\nA1,Pen,x\n\n,Ink,2\nA1,"two\nlines",3\n')
  assert.deepEqual(c.check(), [
    { id: 'A1', row: 2, field: 'qty', problem: englishT('engines:shared.notValidNumber') },
    { id: 'A1', row: 2, field: 'id', problem: englishT('engines:shared.usedTwice') },
    { id: null, row: 4, field: 'id', problem: 'required' },
    { id: 'A1', row: 5, field: 'id', problem: englishT('engines:shared.usedTwice') },
  ])
})

test('a duplicated row can be removed or fixed by its row', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\nA1,Pen copy,3\nA2,Ink,1\n'); c.read()
  await refused(p, () => c.write([{ op: 'remove', id: 'A1' }]), 'invalid-plan')
  assert.deepEqual(await c.write([{ op: 'set', row: 3, fields: { id: 'A3' } }]), { changed: ['A1', 'A3'] })
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,2\nA3,Pen copy,3\nA2,Ink,1\n')
  const again = make('ID,Name,Qty\nA1,Pen,2\nA1,Pen copy,3\nA2,Ink,1\n'); again.c.read()
  assert.deepEqual(await again.c.write([{ op: 'remove', row: 2 }]), { changed: ['A1'] })
  assert.equal(text(again.p), 'ID,Name,Qty\nA1,Pen copy,3\nA2,Ink,1\n')
  assert.deepEqual(again.c.check(), [])
})

test('through CoOperate: removing either of two duplicated rows passes its checks', async () => {
  const { runAction } = await import('../../../actions/runner')
  for (const [row, left] of [[2, 'A1,Pen copy,3'], [3, 'A1,Pen,2']]) {
    const ext = { schema: { id: 't', actions: { go: { access: 'write', uses: ['s'], inputs: {} } } }, code: { go: async (i, { s }) => { await s.read(); return { plan: { s: [{ op: 'remove', row }] } } } } }
    const { p, c } = make('ID,Name,Qty\nA1,Pen,2\nA1,Pen copy,3\nA2,Ink,1\n')
    const r = await runAction(ext, 'go', {}, { s: c })
    assert.deepEqual(r.changed, ['s:A1'])
    assert.equal(text(p), `ID,Name,Qty\n${left}\nA2,Ink,1\n`)
  }
})

test('a row without an identifier can be removed or given one by its row', async () => {
  const { p, c } = make('ID,Name,Qty\n,Pen,2\n,Ink,9\nA1,Fan,1\n'); c.read()
  await c.write([{ op: 'set', row: 2, fields: { id: 'A2' } }, { op: 'remove', row: 3 }])
  assert.equal(text(p), 'ID,Name,Qty\nA2,Pen,2\nA1,Fan,1\n')
})

test('a row is only for records check() reports with a duplicate or missing identifier', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,x\nA1,Ink,2\nA2,Fan,1\n\n'); c.read()
  for (const row of [4, 1, 5, 6, 0, -1]) await refused(p, () => c.write([{ op: 'remove', row }]), 'invalid-plan')
  await refused(p, () => c.write([{ op: 'remove', row: 2 }, { op: 'set', row: 2, fields: { qty: 1 } }]), 'invalid-plan')
})

test('steps apply in order: rename a record, then add its old identifier', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n'); c.read()
  assert.deepEqual(await c.write([{ op: 'set', id: 'A1', fields: { id: 'B1' } }, { op: 'add', fields: { id: 'A1', name: 'New', qty: 1 } }]), { changed: ['A1', 'B1'] })
  assert.equal(text(p), 'ID,Name,Qty\nB1,Pen,2\nA1,New,1\n')
})

test('a row is not for an identifier that is there and unique, even when it has another problem', async () => {
  const k = { ...small, fields: { ...small.fields, id: { column: 'ID', type: 'text', required: true, format: 'email' } } }
  const { p, c } = make('ID,Name,Qty\nnot-an-email,Pen,2\n', k); c.read()
  assert.deepEqual(c.check().map(x => [x.row, x.problem]), [[2, englishT('engines:shared.notEmail')]])
  await refused(p, () => c.write([{ op: 'remove', row: 2 }]), 'invalid-plan')
})

test('a set that empties a record\'s only cell is refused: a blank line is no record', async () => {
  const one = { identifier: 'id', fields: { id: { column: 'ID', type: 'text' } } }
  const { p, c } = make('ID\nA1\nA2\n', one); c.read()
  await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { id: null } }]), 'contract')
})

test('a commit refused after prepare (the file made read-only) leaves no copy behind', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n'); c.read()
  const prepared = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 3 } }])
  chmodSync(p, 0o444)
  try { assert.throws(() => prepared.commit(), (e) => e.code === 'read-only-file') } finally { chmodSync(p, 0o644) }
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,2\n'); noCopyLeft()
})


test('a read-only file is refused with a plain message', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n'); c.read(); chmodSync(p, 0o444)
  try { await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }]), 'read-only-file') } finally { chmodSync(p, 0o644) }
})

test('a file open in another app (its lock file beside it) isn\'t written', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n'); c.read()
  const lock = join(work, `.~lock.${basename(p)}#`); writeFileSync(lock, '')
  try { await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }]), 'open-elsewhere') } finally { rmSync(lock) }
})

test('a symlink is followed: the real file is written and the link stays', async () => {
  const real = join(work, `real-${++n}.csv`); writeFileSync(real, 'ID,Name,Qty\nA1,Pen,2\n')
  const link = join(work, `link-${n}.csv`); symlinkSync(real, link)
  const c = csvConnector(link, small); c.read()
  assert.equal(c.spec().target, realpathSync(real))
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }])
  assert.ok(lstatSync(link).isSymbolicLink(), 'still a link'); assert.equal(text(real), 'ID,Name,Qty\nA1,Pen,9\n')
})

test('a save by another app during a read is never mistaken for what was read', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n')
  const original = fs.statSync(p)
  const real = fs.readFileSync
  let saved = false
  fs.readFileSync = function (f, ...args) {
    const bytes = real.call(this, f, ...args)
    const info = typeof f === 'number' ? fs.fstatSync(f) : fs.statSync(f)
    if (!saved && info.dev === original.dev && info.ino === original.ino) {
      saved = true
      writeFileSync(p + '.saving', 'ID,Name,Qty\nA1,Pen,7\n')
      fs.renameSync(p + '.saving', p)
    }
    return bytes
  }
  syncBuiltinESMExports()
  let rows
  try { rows = c.read() } finally { fs.readFileSync = real; syncBuiltinESMExports() }
  assert.ok(saved, 'the source was replaced between reading its bytes and returning the rows')
  assert.equal(rows[0].fields.qty, 2, 'read what was there when it read')
  await refused(p, () => c.write([{ op: 'set', id: 'A1', fields: { name: 'Pencil' } }]), 'changed-since')
})

test('prepare checks a copy without swapping it; commit swaps it; restore puts the old file back', async () => {
  const { p, c } = make('ID,Name,Qty\nA1,Pen,2\n'); c.read()
  let seen = null
  const prepared = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 3 } }], { verify: (after, ids) => { seen = [after, ids] } })
  assert.deepEqual(prepared.changed, ['A1'])
  assert.deepEqual(seen, [{ A1: JSON.stringify({ id: 'A1', name: 'Pen', qty: 3 }) }, ['A1']], 'verify saw the copy')
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,2\n', 'not swapped in yet')
  const done = prepared.commit()
  assert.deepEqual(done.changed, ['A1']); assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,3\n'); noCopyLeft()
  done.restore()
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,2\n')
  assert.deepEqual(await c.write([{ op: 'set', id: 'A1', fields: { qty: 4 } }]), { changed: ['A1'] }, 'a write after restore goes ahead')
  // discard leaves the file and no copy.
  const other = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 5 } }]); other.discard()
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,4\n'); noCopyLeft()
  // verify can refuse: nothing is swapped and no copy is left.
  await refused(p, () => c.prepare([{ op: 'set', id: 'A1', fields: { qty: 6 } }], { verify: () => { throw Object.assign(new Error('no'), { code: 'check-failed' }) } }), 'check-failed')
  // A file changed between prepare and commit is refused at the commit.
  const late = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 7 } }])
  writeFileSync(p, 'ID,Name,Qty\nA1,Pen,8\n')
  assert.throws(() => late.commit(), (e) => e.code === 'changed-since')
  assert.equal(text(p), 'ID,Name,Qty\nA1,Pen,8\n'); noCopyLeft()
})


test('T-U-030 a header the contract uses that appears twice is a contract error naming it; a repeated header it doesn\'t use is fine', async () => {
  const c2 = { identifier: 'id', fields: { id: { column: 'Id', type: 'text' }, phone: { column: 'Phone', type: 'text' } } }
  const { p, c } = make('Id,Phone,Name,Phone\np1,old-home,Ann,mobile-1\n', c2)
  for (const call of [() => c.read(), () => c.check(), () => c.snapshot()]) {
    assert.throws(call, (e) => { assert.equal(e.code, 'contract'); assert.equal(e.message, `More than one column is headed "Phone" (B1, D1). Rename one of them in ${basename(p)}, so it's clear which one the contract means.`); assert.deepEqual(e.details, { twice: ['"Phone" (B1, D1)'] }); return true })
  }
  await refused(p, () => c.write([{ op: 'set', id: 'p1', fields: { phone: 'NEW' } }]), 'contract')
  // Its header row counts: a second header line names row 2.
  const second = make('title\nId,Phone,Phone\np1,1,2\n', { ...c2, headerRow: 2 })
  assert.throws(() => second.c.read(), (e) => e.code === 'contract' && e.message === `More than one column is headed "Phone" (B2, C2). Rename one of them in ${basename(second.p)}, so it's clear which one the contract means.`)
  // A column the contract doesn't use may be named twice; a write leaves both alone.
  const other = make('Id,Note,Phone,Note\np1,a,1,b\n', c2)
  assert.deepEqual(other.c.read(), [{ id: 'p1', fields: { id: 'p1', phone: '1' } }])
  await other.c.write([{ op: 'set', id: 'p1', fields: { phone: '2' } }])
  assert.equal(text(other.p), 'Id,Note,Phone,Note\np1,a,2,b\n')
})

test('lines made only of delimiters (Excel\'s empty rows) aren\'t records: ignored on read and check, kept on write, adds go before the trailing ones', async () => {
  const c2 = { identifier: 'id', fields: { id: { column: 'Id', type: 'text' }, phone: { column: 'Phone', type: 'text' } } }
  const before = 'Id,Phone\r\np1,123\r\n,\r\n , \r\np3,789\r\n,\r\n,\r\n'
  const { p, c } = make(before, c2)
  assert.deepEqual(c.read().map(r => r.id), ['p1', 'p3'])
  assert.deepEqual(c.check(), [])
  assert.deepEqual(Object.keys(c.snapshot()), ['p1', 'p3'])
  await c.write([{ op: 'add', fields: { id: 'p2', phone: '456' } }])
  assert.equal(text(p), 'Id,Phone\r\np1,123\r\n,\r\n , \r\np3,789\r\np2,456\r\n,\r\n,\r\n', 'added after the last real record, delimiter-only lines kept byte for byte')
  await c.write([{ op: 'remove', id: 'p3' }, { op: 'set', id: 'p1', fields: { phone: '1' } }])
  assert.equal(text(p), 'Id,Phone\r\np1,1\r\n,\r\n , \r\np2,456\r\n,\r\n,\r\n')
  // A real record after one is numbered as Excel numbers it, counting the empty row.
  const rowed = make('Id,Phone\n,\nx1,\n,9\n', { ...c2, fields: { ...c2.fields, phone: { column: 'Phone', type: 'text', required: true } } })
  assert.deepEqual(rowed.c.check().map(x => [x.row, x.id, x.field, x.problem]), [[3, 'x1', 'phone', 'required'], [4, null, 'id', 'required']])
  // A delimiter-only line isn't a row a step can name.
  await refused(rowed.p, () => rowed.c.write([{ op: 'remove', row: 2 }]), 'invalid-plan')
  // A set that empties every cell would leave a line of delimiters, which is no record.
  const emptied = make('Id,Phone\nq1,1\n,5\n', c2); emptied.c.read()
  await refused(emptied.p, () => emptied.c.write([{ op: 'set', row: 3, fields: { phone: null } }]), 'contract')
  // Quoted empty cells are cells someone wrote: still a record (with its problems).
  const quoted = make('Id,Phone\n"",""\n', c2)
  assert.deepEqual(quoted.c.check().map(x => [x.row, x.problem]), [[2, 'required']])
  // Tab-delimited files too.
  const tabs = make('Id\tPhone\np1\t1\n\t\n', c2)
  assert.deepEqual(tabs.c.check(), [])
  await tabs.c.write([{ op: 'add', fields: { id: 'p2', phone: '2' } }])
  assert.equal(text(tabs.p), 'Id\tPhone\np1\t1\np2\t2\n\t\n')
})

test('verify gets the copy\'s rows as a read of it gives them, duplicates and rows with no id included, each with its row', async () => {
  const c2 = { identifier: 'id', fields: { id: { column: 'Id', type: 'text' }, phone: { column: 'Phone', type: 'text' } } }
  const { p, c } = make('Id,Phone\np1,111\np2,222\n,\np2,333\n,444\n,555\n', c2); c.read()
  let got = null
  const prep = await c.prepare([{ op: 'set', id: 'p1', fields: { phone: '999' } }], { verify: (snap, changed, extra) => { got = { snap, changed, extra } } })
  assert.deepEqual(got.changed, ['p1'])
  assert.deepEqual(got.extra.rows, [
    { id: 'p1', row: 2, fields: { id: 'p1', phone: '999' } },
    { id: 'p2', row: 3, fields: { id: 'p2', phone: '222' } },
    { id: 'p2', row: 5, fields: { id: 'p2', phone: '333' } },
    { id: null, row: 6, fields: { id: null, phone: '444' } },
    { id: null, row: 7, fields: { id: null, phone: '555' } },
  ])
  prep.commit()
  const fresh2 = csvConnector(p, c2)
  assert.deepEqual(got.snap, fresh2.snapshot(), 'the snapshot is still the first argument')
  assert.deepEqual(got.extra.rows.map(({ id, fields }) => ({ id, fields })), fresh2.read(), 'the rows are a read of the written copy')
  assert.deepEqual([...new Set(fresh2.check().map(x => x.row))], got.extra.rows.filter(r => r.id !== 'p1').map(r => r.row), 'each row is the row check() reports')
})

afterAll(() => rmSync(work, { recursive: true, force: true }))

test('reports how to repair invalid dialects, field definitions and a missing header', () => {
  for (const delimiter of ['', 'aa', '"', '\r', '\n', null, 42]) {
    assert.throws(() => fresh(numbered, contract({ delimiter })).c.read(), { code: 'contract', message: englishT('engines:csv.delimiterOneChar') })
  }
  for (const [settings, definitions, message] of [
    [{ decimal: '?' }, {}, englishT('engines:csv.decimalMark')],
    [{ encoding: 'UTF-32' }, {}, englishT('engines:csv.encodingNames')],
    [{ identifier: 'missing' }, {}, englishT('engines:shared.identifierNotField', { identifier: 'missing' })],
    [{}, { receipt: { column: 'Beleg', type: 'yesno', values: 'yes' } }, englishT('engines:csv.yesnoValues', { column: 'Beleg' })],
    [{}, { category: { column: 'Kategorie', type: 'choice', allowedFrom: 'Other' } }, englishT('engines:csv.choicesFromSheet', { column: 'Kategorie' })],
    [{}, { category: { column: 'Kategorie', type: 'choice' } }, englishT('engines:csv.choiceNoAllowed', { column: 'Kategorie' })],
    [{}, { nr: { column: 'Missing', type: 'text' } }, englishT('engines:csv.columnMissing', { column: 'Missing' })],
  ]) assert.throws(() => fresh(numbered, contract(settings, definitions)).c.read(), { code: 'contract', message })
  const empty = fresh('')
  assert.throws(() => empty.c.read(), { code: 'contract', message: englishT('engines:csv.noHeader', { file: basename(empty.p) }) })
})

test('the plan identifies the offending step, the offending field and the repair', async () => {
  const { p, c } = make('ID,Name,Qty\na,First,1\n')
  const file = basename(p)
  const cases = [
    [null, englishT('engines:csv.plan.notStep')], [4, englishT('engines:csv.plan.notStep')],
    [{ op: 'typo' }, englishT('engines:csv.plan.badOp', { op: 'typo' })],
    [{ op: 'set', id: 1, row: 2 }, englishT('engines:csv.plan.idOrRow')],
    [{ op: 'remove', row: 1.5 }, englishT('engines:csv.plan.notRowNumber', { row: '1.5' })],
    [{ op: 'set', id: 1, fields: 'x' }, englishT('engines:csv.plan.noFields')],
    [{ op: 'set', id: 1, fields: [] }, englishT('engines:csv.plan.noFields')],
    [{ op: 'set', id: 1, fields: {} }, englishT('engines:csv.plan.noChange')],
    [{ op: 'add', fields: { typo: 'x' } }, englishT('engines:csv.plan.notField', { field: 'typo', file })],
    [{ op: 'add', fields: { id: ' ' } }, englishT('engines:csv.plan.newNeedsId', { identifier: 'id' })],
    [{ op: 'remove', row: 1 }, englishT('engines:csv.plan.rowNotRecord', { row: 1, file })],
    [{ op: 'remove', row: 2 }, englishT('engines:csv.plan.rowHasId', { row: '2', identifier: 'id' })],
  ]
  for (const [step, message] of cases) {
    await assert.rejects(c.write([{ op: 'set', id: 'a', fields: { qty: 1 } }, step]), { code: 'invalid-plan', message: englishT('engines:csv.planStep', { step: 2, file, why: message }) })
  }
  await assert.rejects(c.write({}), { code: 'invalid-plan', message: englishT('engines:csv.planList', { file }) })
  await assert.rejects(c.write([{ op: 'remove', id: 'absent' }]), { code: 'not-found', message: englishT('engines:shared.noRowFor', { id: 'absent' }) })
  await assert.rejects(c.write([{ op: 'add', fields: { id: 'a' } }]), { code: 'duplicate', message: englishT('engines:shared.alreadyThere', { id: 'a' }) })
  for (const [value, why] of [[{}, englishT('engines:csv.value.kind')], [Infinity, englishT('engines:csv.value.notFinite', { value: 'Infinity' })]]) {
    await assert.rejects(c.write([{ op: 'set', id: 'a', fields: { qty: value } }]), { code: 'invalid-value', message: 'Qty: ' + why })
  }
  assert.equal(readFileSync(p, 'utf8'), 'ID,Name,Qty\na,First,1\n')
})

test('reports source metadata, choices, grouped snapshots and callback rows with their line numbers', async () => {
  const { p, c } = fresh()
  assert.deepEqual(c.spec(), { kind: 'spreadsheet', format: 'csv', file: basename(p), identifier: 'nr', target: realpathSync(p) })
  assert.deepEqual(c.allowed(), { category: ['Büro', 'Essen', 'Reise'] })
  assert.deepEqual(c.discover().columns, { Nr: 'number', Datum: 'date', Beschreibung: 'text', Betrag: 'number', Kategorie: 'choice', Beleg: 'yesno' })
  const duplicated = make('ID,Name,Qty\na,First,1\nA,Second,2\n,No id,3\n')
  const expected = [{ id: 'a', name: 'First', qty: 1 }, { id: 'A', name: 'Second', qty: 2 }]
  assert.deepEqual(duplicated.c.snapshot(), { a: JSON.stringify(expected), '': JSON.stringify({ id: null, name: 'No id', qty: 3 }) })
  const prepared = await duplicated.c.prepare([{ op: 'set', row: 2, fields: { id: 'b' } }], {
    verify(snap, changed, { rows }) {
      assert.deepEqual(changed, ['a', 'A', 'b'])
      assert.equal(JSON.parse(snap.b).name, 'First')
      assert.deepEqual(rows.map(({ row, id, fields }) => [row, id, fields.qty]), [[2, 'b', 1], [3, 'A', 2], [4, null, 3]])
    },
  })
  prepared.discard()
})

test('list fields preserve their separator, trim and skip empty items, and explain invalid elements', async () => {
  for (const separator of [undefined, '|']) {
    const delimiter = ';'
    const spec = { delimiter, identifier: 'id', fields: { id: small.fields.id, tags: { column: 'Tags', type: 'list', separator } } }
    const { c, p } = make("ID;Tags\na; one " + (separator ?? ',') + (separator ?? ',') + ' two \n', spec)
    assert.deepEqual(c.read()[0].fields.tags, ['one', 'two'])
    await c.write([{ op: 'set', id: 'a', fields: { tags: [1, 'second'] } }])
    assert.equal(text(p), 'ID;Tags\na;1' + (separator ?? ', ') + 'second\n')
    assert.deepEqual(c.read()[0].fields.tags, ['1', 'second'])
    for (const invalid of [[Infinity], [null], [true], [{}]]) {
      await assert.rejects(c.write([{ op: 'set', id: 'a', fields: { tags: invalid } }]), { code: 'invalid-value', message: englishT('engines:csv.cellProblem', { column: 'Tags', why: englishT('engines:csv.value.listItem') }) })
    }
  }
})

test('the check reports exact text for out-of-range amounts, choices, emails and default yes/no values', async () => {
  const fields = {
    id: small.fields.id, qty: { ...small.fields.qty, min: 1, max: 3 }, email: { column: 'Email', type: 'text', format: 'email' },
    choice: { column: 'Choice', type: 'choice', allowed: ['Green', 'Red'] }, active: { column: 'Active', type: 'yesno' },
  }
  const { c, p } = make('ID;Qty;Email;Choice;Active\na;3;a@b.c; GREEN ; YES \nb;4;a@b;Blue;maybe\nc;1;a.b@c.d;Red; No \n', { identifier: 'id', fields })
  assert.deepEqual(c.check(), [
    { id: 'b', row: 3, field: 'qty', problem: englishT('engines:shared.notValidNumber') }, { id: 'b', row: 3, field: 'email', problem: englishT('engines:shared.notEmail') },
    { id: 'b', row: 3, field: 'choice', problem: englishT('engines:shared.notOneOf', { allowed: 'Green, Red' }) }, { id: 'b', row: 3, field: 'active', problem: englishT('engines:shared.notYesNo') },
  ])
  assert.equal(c.read()[0].fields.active, true)
  assert.equal(c.read()[2].fields.active, false)
  await c.write([{ op: 'set', id: 'b', fields: { active: false, qty: 3, email: 'p@q.r', choice: 'Green' } }])
  assert.ok(text(p).includes('b;3;p@q.r;Green;no\n'))
  for (const email of ['@q.r', 'p@.r', 'p@q.', 'p@q r.r', 'p@@q.r', ' p@q.r', 'p@q.r ']) {
    await assert.rejects(c.write([{ op: 'set', id: 'b', fields: { email } }]), { code: 'contract', details: [{ id: 'b', row: 3, field: 'email', problem: englishT('engines:shared.notEmail') }] })
  }
})

test('ambiguous identifiers report both physical rows, and two position operations cannot remove the same row', async () => {
  const { c, p } = make('ID,Name,Qty\na,first,1\nA,second,2\n,missing,3\n')
  await assert.rejects(c.write([{ op: 'remove', id: 'a' }]), { code: 'invalid-plan', message: englishT('engines:csv.planStep', { step: 1, file: basename(p), why: englishT('engines:csv.plan.idTwice', { id: 'a', rows: '2, 3' }) }) })
  await assert.rejects(c.write([{ op: 'remove', id: ' ' }]), { code: 'not-found', message: englishT('engines:shared.noRowFor', { id: ' ' }) })
  await assert.rejects(c.write([{ op: 'remove', row: 2 }, { op: 'remove', row: 2 }]), { code: 'invalid-plan', message: englishT('engines:csv.planStep', { step: 2, file: basename(p), why: englishT('engines:csv.plan.rowRemoved', { row: 2 }) }) })
  assert.deepEqual(c.check().map(issue => [issue.id, issue.field, issue.problem]), [['a', 'id', englishT('engines:shared.usedTwice')], ['A', 'id', englishT('engines:shared.usedTwice')], [null, 'id', 'required']])
})

test('the independent copy check identifies the affected part or record', async () => {
  const original = 'ID,Name,Qty\na,first,1\nb,second,2\n,missing,3\n,,\n'
  for (const [input, changed, wrong] of [
    [original, BOM + original, [englishT('engines:csv.differs.encoding')]],
    [original, original.replace(/\n$/, ''), [englishT('engines:csv.differs.finalNewline'), 'row 5']],
    [original, original.replace('a,first,1\n', ''), [englishT('engines:csv.differs.recordCount')]],
    [original, original.replace('ID,Name,Qty', ' ID,Name,Qty'), [englishT('engines:csv.differs.header')]],
    [original, original.replace('a,first', 'a,unexpected'), ['a']],
    [original, original.replace('b,second', 'b,unexpected'), ['b']],
    [original, original.replace(',missing', ',unexpected'), ['row 4']],
    [original, original.replace(',,\n', ' , ,\n'), ['row 5']],
    [original, original.replace('1\n', '1\r\n'), ['a']],
    ['sep=,\n' + original, original, [englishT('engines:csv.differs.delimiter')]],
  ]) {
    const { c, p } = make(input)
    await assert.rejects(c.prepare([], { tamper: tmp => writeFileSync(tmp, changed) }), {
      code: 'check-failed', message: englishT('engines:csv.wroteUnmeant'), details: wrong,
    })
    assert.equal(text(p), input)
  }
})

test('preserves representations for non-text columns, blanks and scientific notation', async () => {
  const columns = { identifier: 'id', fields: { ...small.fields, day: { type: 'date', column: 'Day' }, flag: { type: 'yesno', column: 'Flag' } } }
  const { c, p } = make("ID;Name;Qty;Day;Flag\na;name;12e3; 2024-02-29 ;yes\nb;other;9E-3;2024-01-01;no\n", columns)
  assert.equal(c.read()[0].fields.day, '2024-02-29')
  await c.write([{ op: 'set', id: 'a', fields: { name: 42, qty: 30.1, day: null, flag: 'yes' } }, { op: 'set', id: 'b', fields: { qty: 0.01, flag: undefined } }])
  assert.equal(text(p), 'ID;Name;Qty;Day;Flag\na;42;3.01e+1;;yes\nb;other;1E-2;2024-01-01;\n')
  await c.write([{ op: 'set', id: 'a', fields: { qty: '7', flag: true, name: false } }])
  assert.equal(c.read()[0].fields.name, 'false')
  assert.ok(text(p).includes('a;false;7;;yes'))
  const invalidId = fresh(numbered.replace('101;', 'oops;'))
  assert.equal(invalidId.c.read()[0].id, null)
})

test('a declared delimiter or encoding takes precedence, including a nonstandard separator', async () => {
  const body = 'ID^Name^Qty\na^Fern^10\n'
  assert.deepEqual(make(body, { ...small, delimiter: '^' }).c.read(), [{ id: 'a', fields: { id: 'a', name: 'Fern', qty: 10 } }])
  const explicit = make('sep=^\n' + body, { ...small, delimiter: '^' })
  assert.deepEqual(explicit.c.check(), [])
  const conflict = make('sep=^\n' + body, { ...small, delimiter: ',' })
  assert.throws(() => conflict.c.read(), { code: 'contract', message: englishT('engines:csv.delimiterMismatch', { file: basename(conflict.p), found: '^', declared: ',' }) })
  for (const words of [[], ['only'], ['x', 'y', 'z'], 'xy']) {
    assert.throws(() => fresh(numbered, contract({}, { receipt: { type: 'yesno', column: 'Beleg', values: words } })).c.read(), /needs two "values"/)
  }
  for (const alias of ['utf8', 'UTF-8', 'cp1252', 'windows-1252', 'utf-16be', 'utf-16le']) {
    const utf16 = alias.startsWith('utf-16')
    const bytes = Buffer.from(body, utf16 ? 'utf16le' : 'utf8')
    if (alias === 'utf-16be') bytes.swap16()
    const { c } = make(bytes, { ...small, delimiter: '^', encoding: alias })
    await c.write([{ op: 'set', id: 'a', fields: { qty: 11 } }])
    assert.equal(c.read()[0].fields.qty, 11)
  }
})

test('rejects newly broken fields, duplicate IDs, empty records and damaged copies with exact diagnostics', async () => {
  const original = 'ID,Name,Qty\na,first,1\nb,second,2\n'
  const { p, c } = make(original)
  for (const [fields, details] of [
    [{ id: 'b' }, [{ id: 'b', field: 'id', problem: englishT('engines:shared.usedTwice') }]],
    [{ qty: 'oops' }, [{ id: 'a', row: 2, field: 'qty', problem: englishT('engines:shared.notValidNumber') }]],
    [{ id: null, qty: null, name: null }, [{ id: null, row: 2, field: 'id', problem: 'required' }]],
  ]) await assert.rejects(c.write([{ op: 'set', id: 'a', fields }]), { code: 'contract', message: englishT('engines:shared.breaksRules'), details })
  await assert.rejects(c.prepare([{ op: 'set', id: 'a', fields: { name: 'smith' } }], {
    tamper: tmp => writeFileSync(tmp, text(tmp).replace('a,smith,1\n', 'a,smith,1\r\n')),
  }), { code: 'check-failed', details: [englishT('engines:csv.differs.fromPlan', { row: '2' })] })
  assert.equal(text(p), original)
  const narrow = make('ID,Name,Qty\na,x,2\n', { ...small, encoding: 'cp1252' })
  await assert.rejects(narrow.c.write([{ op: 'set', id: 'a', fields: { name: '米' } }]), { code: 'invalid-value', message: englishT('engines:csv.cantHoldCharacters', { column: 'Name', value: '米', file: basename(narrow.p), encoding: 'Windows-1252' }) })
})

test('numeric, date and yes/no cells keep literal apostrophes when those strings are invalid data', () => {
  const fields = { id: small.fields.id, q: { column: 'Q', type: 'number' }, d: { column: 'D', type: 'date' }, b: { column: 'B', type: 'yesno' } }
  const { c } = make("ID,Q,D,B\na,'-1,'+bad,'=bad\n", { identifier: 'id', fields })
  assert.deepEqual(c.read()[0].fields, { id: 'a', q: NaN, d: "'+bad", b: "'=bad" })
})

test('detects headers in alternative dialects, delimiter ties and files without lines after the header', async () => {
  for (const d of [',', '|']) {
    const { c } = make(['ID', 'Name', 'Qty'].join(d) + '\n' + ['a', 'fern', 1].join(d))
    assert.equal(c.read()[0].fields.name, 'fern')
  }
  const { c } = make('ID,Name|Qty\na,Fern\n', { identifier: 'id', fields: { id: small.fields.id, name: { type: 'text', column: 'Name|Qty' } } })
  assert.equal(c.read()[0].fields.name, 'Fern')
  const one = make('ID', { identifier: 'id', fields: { id: small.fields.id } })
  await one.c.write([{ op: 'add', fields: { id: 'a' } }])
  assert.equal(text(one.p), 'ID\na')
  const duplicates = make('ID,ID,Name,Name,Qty\na,b,one,two,3\n')
  assert.throws(() => duplicates.c.read(), { code: 'contract', message: englishT('engines:csv.headedTwice', { columns: ['"ID" (A1, B1)', '"Name" (C1, D1)'], file: basename(duplicates.p) }) })
  const prefix = make('notes sep=;\nID,Name,Qty\na,Fern,2\n', { ...small, headerRow: 2 })
  assert.equal(prefix.c.read()[0].fields.qty, 2)
})

test('missing identifiers stay independent of records literally named null, undefined or the empty placeholder', async () => {
  const { c } = make('Name,ID,Qty\nUnknown,,1\nUnknown,\nMissing\nKnown,null,2\nOther,undefined,3\n')
  assert.deepEqual(c.check().map(p => [p.row, p.problem]), [[2, 'required'], [3, 'required'], [4, 'required']])
  assert.deepEqual(Object.keys(c.snapshot()), ['', 'null', 'undefined'])
  await c.write([{ op: 'set', row: 4, id: null, fields: { id: 'new' } }, { op: 'remove', row: null, id: 'undefined' }])
  assert.deepEqual(c.read().map(r => r.id), [null, null, 'new', 'null'])
})

test('later plan steps see only live records and header cells never count as identifiers', async () => {
  const { c, p } = make('ID,Name,Qty\na,Fern,2\n')
  await c.write([{ op: 'add', fields: { id: 'ID', name: 'heading' } }, { op: 'remove', id: 'a' }, { op: 'add', fields: { id: 'a', name: 'new' } }])
  assert.equal(text(p), 'ID,Name,Qty\nID,heading,\na,new,\n')
  await assert.rejects(c.write([{ op: 'set', id: 'ID', fields: { name: [] } }]), { code: 'invalid-value' })
  const qty = make('ID,Name,Qty\na,,\n', { ...small, fields: { ...small.fields, tags: { type: 'list', column: 'Name' } } })
  await assert.rejects(qty.c.write([{ op: 'set', id: 'a', fields: { tags: {} } }]), { code: 'invalid-value' })
})

test('stale read and check fingerprints prevent preparing a copy from a different save', async () => {
  const original = 'ID,Name,Qty\na,A,1\na,B,2\nc,C,3\n'
  const { c, p } = make(original)
  c.read()
  writeFileSync(p, original.replace(',A,', ',X,'))
  await assert.rejects(c.prepare([]), { code: 'changed-since', message: englishT('engines:shared.changedSinceRead') })
  c.check()
  writeFileSync(p, original)
  await assert.rejects(c.prepare([{ op: 'set', id: 'c', fields: { name: 'c2' } }, { op: 'remove', row: 3 }]), { code: 'changed-since', message: englishT('engines:shared.changedSinceChecked') })
  const mixed = make(Buffer.from('efbbbf49442c4e616d652c5174790a612cff2c310a', 'hex'))
  await assert.rejects(mixed.c.prepare([]), { code: 'unknown-encoding', message: englishT('engines:csv.encodingUnfaithful', { file: basename(mixed.p), encoding: 'UTF-8' }) })
})

test('one existing problem cannot hide another field or a different problem on the same field', async () => {
  const spec = { identifier: 'id', fields: { ...small.fields, name: { ...small.fields.name, required: true }, qty: { ...small.fields.qty, required: true } } }
  const { c } = make('ID,Name,Qty\na,,5\nb,B,bad\n', spec)
  for (const [id, row] of [['a', 2], ['b', 3]]) {
    await assert.rejects(c.prepare([{ op: 'set', id, fields: { qty: null } }]), { code: 'contract', details: [{ id, row, field: 'qty', problem: 'required' }] })
  }
})

test('field type guards do not coerce other types into numbers, booleans, lists or dates', async () => {
  const spec = { identifier: 'id', fields: { ...small.fields, day: { column: 'Day', type: 'date' }, flag: { column: 'Flag', type: 'yesno' }, tags: { column: 'Tags', type: 'list' } } }
  const { c, p } = make('ID,Name,Qty,Day,Flag,Tags\na,A,1,2024-01-01,no,x\n', spec)
  await c.write([{ op: 'set', id: 'a', fields: { name: 1e-10, flag: 'no', tags: 'one', day: null } }])
  assert.equal(text(p), 'ID,Name,Qty,Day,Flag,Tags\na,1e-10,1,,no,one\n')
  await c.write([{ op: 'set', id: 'a', fields: { day: undefined, name: '2024-02-30' } }])
  await assert.rejects(c.prepare([{ op: 'set', id: 'a', fields: { day: '2024-02-30' } }]), { code: 'invalid-value', message: englishT('engines:csv.value.noSuchDay', { value: 'Day: 2024-02-30' }) })
  await assert.rejects(c.prepare([{ op: 'set', id: 'a', fields: { name: NaN } }]), { code: 'invalid-value' })
})

test('the copy check keeps the codec, delimiter, record count and intended insertion point', async () => {
  const { c, p } = make('ID,Name,Qty\na,A,2\nb,B,3')
  await assert.rejects(c.prepare([{ op: 'set', id: 'b', fields: { name: 'Second' } }], { tamper: tmp => writeFileSync(tmp, 'ID,Name,Qty\na,A,2\n') }), { code: 'check-failed', details: [englishT('engines:csv.differs.finalNewline'), englishT('engines:csv.differs.recordCount'), englishT('engines:csv.differs.fromPlan', { row: '3' })] })
  await assert.rejects(c.prepare([], { tamper: tmp => writeFileSync(tmp, 'ID;Name;Qty\na;A;2\nb;B;3') }), error => error.code === 'check-failed' && error.details.includes(englishT('engines:csv.differs.delimiter')))
  await assert.rejects(c.prepare([], { tamper: tmp => writeFileSync(tmp, 'ID,Name,Qty\na,A,2\r\nb,B,3') }), { code: 'check-failed', details: ['a'] })
  await assert.rejects(c.prepare([], { tamper: tmp => writeFileSync(tmp, Buffer.from(text(tmp), 'utf16le')) }), error => error.code === 'check-failed' && error.details.includes(englishT('engines:csv.differs.encoding')))
  assert.equal(text(p), 'ID,Name,Qty\na,A,2\nb,B,3')
})

test('an inherited object property cannot be used as an encoding name', () => {
  for (const encoding of ['constructor', '__proto__']) assert.throws(() => fresh(numbered, contract({ encoding })).c.read(), { code: 'contract' })
})

test('discovery follows the declared header row and samples mapped and unmapped columns including ragged rows',()=>{
  const {c}=make('Private notes\n ID , Qty ,Extra ,None\nA1,12, Blue \nA2,7\nA3,0,Red\n',{headerRow:2,delimiter:',',identifier:'id',fields:{id:small.fields.id,qty:small.fields.qty}})
  const result=c.discover()
  assert.deepEqual(result.sheets,[])
  assert.deepEqual(result.tables,[])
  assert.deepEqual(result.columns,{ID:'text',Qty:'number'})
  assert.deepEqual({...result.types},{ID:'text',Qty:'number',Extra:'text',None:'unknown'})
  assert.deepEqual({...result.samples},{ID:['A1','A2','A3'],Qty:[12,7,0],Extra:[' Blue ','Red'],None:[]})
})

test('a list item that would come back as others, changed or not at all is refused, and says why', async () => {
  for (const [separator, fine, changed] of [
    [undefined, [[], ['a b', 'c;d'], ['one']], [['a, b'], ['a,b', 'c'], ['', 'a'], ['a', ' '], [' a'], ['a ']]],
    ['|', [['a, b', 'c'], ['a']], [['a|b'], ['', 'a'], ['a ']]],
  ]) {
    const { c, p } = make('ID;Tags\na;x\n', { delimiter: ';', identifier: 'id', fields: { id: small.fields.id, tags: { column: 'Tags', type: 'list', separator } } })
    const why = englishT('engines:csv.value.listItemChanged', { separator: separator ?? ',' })
    for (const tags of changed) await refused(p, () => c.write([{ op: 'set', id: 'a', fields: { tags } }]), 'invalid-value')
    await assert.rejects(c.write([{ op: 'set', id: 'a', fields: { tags: changed[0] } }]), { message: englishT('engines:csv.cellProblem', { column: 'Tags', why }) })
    for (const tags of fine) { await c.write([{ op: 'set', id: 'a', fields: { tags } }]); assert.deepEqual(c.read()[0].fields.tags, tags.length ? tags : null) }
  }
})

test('a zero character is written only where the file is still read in its own encoding', async () => {
  const value = 'a\u0000b'
  const { c, p } = make('ID,Name,Qty\na,A,1\n')
  await assert.rejects(c.write([{ op: 'set', id: 'a', fields: { name: value } }]), { code: 'invalid-value', message: englishT('engines:csv.cantHoldCharacters', { column: 'Name', value, file: basename(p), encoding: 'UTF-8' }) })
  assert.equal(text(p), 'ID,Name,Qty\na,A,1\n')
  const marked = make(BOM + 'ID,Name,Qty\na,A,1\n'), forced = make('ID,Name,Qty\na,A,1\n', { ...small, encoding: 'utf-8' })
  for (const it of [marked, forced]) {
    await it.c.write([{ op: 'set', id: 'a', fields: { name: value } }])
    assert.equal(it.c.read()[0].fields.name, value)
  }
})

test('a changed cell is quoted as the file quotes it without needing to, and otherwise only when it has to be', async () => {
  const { c, p } = make('ID,Name,Qty\na,55" TV,1\nf,5",2\nb,"x, y",2\nc,"plain",3\nd,"gone",4\n')
  await c.write(['a', 'f', 'b', 'c'].map(id => ({ op: 'set', id, fields: { name: 'new' } })).concat({ op: 'set', id: 'd', fields: { name: null } }))
  assert.equal(text(p), 'ID,Name,Qty\na,new,1\nf,new,2\nb,new,2\nc,"new",3\nd,,4\n')
})

test('each new record is quoted as the last one the file had, not as one added before it, and a short last record quotes nothing', async () => {
  const { c, p } = make('ID,Name,Qty\na,A,1\nb,B,2\nc,"C",3\n')
  await c.write([{ op: 'add', fields: { id: 'd', qty: 4 } }, { op: 'add', fields: { id: 'e', name: 'E', qty: 5 } }])
  assert.equal(text(p), 'ID,Name,Qty\na,A,1\nb,B,2\nc,"C",3\nd,,4\ne,"E",5\n')
  const short = make('ID,Name,Qty\na\n')
  await short.c.write([{ op: 'add', fields: { id: 'b', name: 'B', qty: 2 } }])
  assert.equal(text(short.p), 'ID,Name,Qty\na\nb,B,2\n')
})

test('the summary is what a read, a check and a snapshot give, with the key they are kept by', async () => {
  const { c } = make('ID,Name,Qty\na,A,x\n')
  const { key, value } = c.summary()
  assert.equal(key, c.parsedKey())
  assert.deepEqual(value, { rows: c.read().map((r, i) => ({ ...r, row: i + 2 })), problems: c.check(), snapshot: c.snapshot() })
})
