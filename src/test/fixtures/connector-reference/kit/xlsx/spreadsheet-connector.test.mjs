// The spreadsheet engine on its own, on Excel-made samples (all made-up data): the behaviours
// each build depended on, checked directly rather than through an extension.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync, existsSync, chmodSync, symlinkSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spreadsheetConnector } from './spreadsheet-connector.mjs'
import { inspect } from './inspect.mjs'
import { variant } from './variant.mjs'
import { runAction } from '../actions.mjs'

const ROOT = resolve(new URL('../..', import.meta.url).pathname)
const contract = (ext, name) => JSON.parse(readFileSync(join(ROOT, 'extensions', ext, 'sources', `${name}.contract.json`), 'utf8'))
const fp = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
let passed = 0, failed = 0
async function test(name, fn) {
  const work = mkdtempSync(join(tmpdir(), 'xlsx-test-'))
  try { await fn(work); passed++; console.log(`  pass  ${name}`) }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message.split('\n').join('\n        ')}`) }
  finally { rmSync(work, { recursive: true, force: true }) }
}
const copy = (work, from, to = 'f.xlsx') => { const p = join(work, to); cpSync(join(ROOT, from), p); return p }
const cell = async (f, ref) => (await inspect(f)).cells[ref]

await test('reads by header text below a title, and stops at a blank row before the total', async (w) => {
  const c = spreadsheetConnector(copy(w, 'samples/inventory/stock.xlsx'), contract('inventory', 'stock'))
  const rows = await c.read()
  assert.equal(rows.length, 7); assert.equal(rows[0].id, 'PAP-A4'); assert.equal(rows[0].fields.lastCounted, '2026-11-03')
})
await test('an add with a total under the list is refused with no-room, and the file is untouched', async (w) => {
  const f = copy(w, 'samples/inventory/stock.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read(); const was = fp(f)
  await assert.rejects(c.write([{ op: 'add', fields: { sku: 'X-1', name: 'X', location: 'Shelf A', quantity: 1, reorderAt: 0 } }]), (e) => e.code === 'no-room')
  assert.equal(fp(f), was)
})
await test('an add grows the dropdown kept on another sheet, and its colour rule', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  await c.write([{ op: 'add', fields: { sku: 'X-1', name: 'X', location: 'shelf b', quantity: 1, reorderAt: 0 } }])
  const i = await inspect(f)
  assert.equal(i.features['Stock:dataValidations'], 'C3:C10'); assert.equal(i.features['Stock:conditionalFormats'], 'D3:D10')
  assert.equal((await c.read()).at(-1).fields.location, 'Shelf B')
})
await test('an identifier in another case is a duplicate', async (w) => {
  const c = spreadsheetConnector(copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'), contract('inventory', 'stock')); await c.read()
  await assert.rejects(c.write([{ op: 'add', fields: { sku: 'pap-a4', name: 'X', location: 'Shelf A', quantity: 1, reorderAt: 0 } }]), (e) => e.code === 'duplicate')
})
await test('formula columns are carried down to a new row and move up on a removal', async (w) => {
  const f = copy(w, 'extensions/budget/test-files/budget-room.xlsx'); const c = spreadsheetConnector(f, contract('budget', 'budget')); await c.read()
  await c.write([{ op: 'add', fields: { category: 'Gifts', planned: 100, spent: 20 } }])
  assert.equal((await cell(f, 'Budget!D10')).formula, 'B10-C10'); assert.equal((await cell(f, 'Budget!E10')).formula, 'IF(B10=0,"",C10/B10)')
  await c.write([{ op: 'remove', id: 'Transport' }])
  assert.equal((await cell(f, 'Budget!A6')).value, 'Utilities'); assert.equal((await cell(f, 'Budget!D6')).formula, 'B6-C6')
  const gone = await cell(f, 'Budget!D10'); assert.equal(gone?.formula ?? null, null); assert.equal(gone?.value ?? null, null)
})
await test('shared formulas survive a write: every cell keeps its own formula', async (w) => {
  const f = copy(w, 'extensions/budget/test-files/budget-room.xlsx'); const c = spreadsheetConnector(f, contract('budget', 'budget')); await c.read()
  await c.write([{ op: 'remove', id: 'Transport' }])
  for (let r = 4; r <= 8; r++) assert.equal((await cell(f, `Budget!D${r}`)).formula, `B${r}-C${r}`)
})
await test('values outside the list are read, and money is rounded by decimals', async (w) => {
  const c = spreadsheetConnector(copy(w, 'samples/budget/budget.xlsx'), contract('budget', 'budget'))
  assert.equal((await c.values()).income, 3100)
})
await test('a header repeated across two lists is refused, never guessed', async (w) => {
  const { table, ...noTable } = contract('projects', 'milestones')
  const c = spreadsheetConnector(copy(w, 'samples/projects/projects.xlsx'), { ...noTable, headerRow: 3 })
  await assert.rejects(c.read(), (e) => e.code === 'contract' && /B3, H3/.test(e.message))
})
await test('two lists on one sheet: each grows only its own table, and both can write in turn', async (w) => {
  const f = copy(w, 'samples/projects/projects.xlsx')
  const m = spreadsheetConnector(f, contract('projects', 'milestones')), p = spreadsheetConnector(f, contract('projects', 'projects'))
  await m.read(); await p.read()
  await p.write([{ op: 'add', fields: { code: 'P-105', name: 'X', owner: 'Sam', status: 'Planned', due: '2027-03-01' } }, { op: 'add', fields: { code: 'P-106', name: 'Y', owner: 'Sam', status: 'Planned', due: '2027-03-01' } }])
  await m.write([{ op: 'add', fields: { project: 'P-105', milestone: 'Kickoff', due: '2026-12-01', done: 'No' } }])
  const i = await inspect(f)
  assert.equal(i.features['table:Projects'], 'A3:E9'); assert.equal(i.features['table:Milestones'], 'H3:K10')
})
await test('a new row copies the look of the row above; a highlighted middle row moves with its data', async (w) => {
  const f = join(w, 'h.xlsx')
  await variant(join(ROOT, 'extensions/inventory/test-files/stock-total-beside.xlsx'), f, (v) => v.highlightRow('Stock', 5))
  const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  const yellow = (await inspect(f)).cells['Stock!A5'].style
  await c.write([{ op: 'remove', id: 'PEN-BLK' }])
  assert.equal((await inspect(f)).cells['Stock!A4'].style, yellow, 'the highlighted row moved up with its data')
})
await test('the check refuses a write when the file changed since it was read', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  cpSync(join(ROOT, 'samples/inventory/stock.xlsx'), f)
  await assert.rejects(c.write([{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }]), (e) => e.code === 'changed-since')
})
await test('verify runs on the copy before the swap; a refusal leaves the file and no copy behind', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read(); const was = fp(f)
  let seen = null
  await assert.rejects(c.write([{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }], { verify: (after) => { seen = JSON.parse(after['PAP-A4']).quantity; throw Object.assign(new Error('no'), { code: 'check-failed' }) } }), (e) => e.code === 'check-failed')
  assert.equal(seen, 3); assert.equal(fp(f), was)
  assert.deepEqual(readFileSync(f).length > 0, true)
})
await test('create() makes the file from the contract, frozen headers and a formatted empty row, and never replaces one', async (w) => {
  const f = join(w, 'clients.xlsx'); const c = spreadsheetConnector(f, contract('clients', 'clients'))
  await assert.rejects(c.read(), (e) => e.code === 'no-file')
  await c.create({ title: 'Clients' }); assert.ok(existsSync(f))
  assert.deepEqual(await c.read(), []); assert.equal((await inspect(f)).features['Clients:frozen'], true)
  await assert.rejects(c.create(), (e) => e.code === 'exists')
})


// ---- Made-up workbooks, built in each test's own folder ----
const LIST = { format: 'xlsx', sheet: 'List', identifier: 'id', fields: { id: { column: 'ID', type: 'text', required: true }, name: { column: 'Name', type: 'text' }, qty: { column: 'Qty', type: 'number' }, due: { column: 'Due', type: 'date' } } }
const H = ['ID', 'Name', 'Qty', 'Due']
const ROWS = [H, ['A1', 'Pen', 1], ['A2', 'Ink', 2], ['A3', 'Pad', 3], ['A4', 'Cup', 4]]
async function book(w, rows, tweak = () => {}, name = 'f.xlsx') {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('List')
  rows.forEach((r, i) => r.forEach((v, j) => { if (v !== undefined) ws.getCell(i + 1, j + 1).value = v }))
  await tweak(wb, ws)
  const p = join(w, name); await wb.xlsx.writeFile(p); return p
}
const sheetOf = async (f, name = 'List') => { const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(f); return wb.getWorksheet(name) }
const ids = async (c) => (await c.read()).map(r => r.id)
const zipText = async (f, part) => (await JSZip.loadAsync(readFileSync(f))).file(part).async('string')
const unchanged = async (p, f, code) => { const was = fp(f); await assert.rejects(p, (e) => { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return true }); assert.equal(fp(f), was, 'the file is untouched') }
const noCopies = (w) => assert.deepEqual(readdirSync(w).filter(n => n.startsWith('.')), [], 'no copy is left behind')

// ---- The file itself (file-safety.mjs) ----
await test('a read parses the bytes it fingerprinted: a save during the read is never taken for what was read', async (w) => {
  const f = await book(w, ROWS); const other = await book(w, [H, ['A1', 'Pen', 1], ['B9', 'Saved meanwhile', 9]], () => {}, 'other.xlsx')
  const c = spreadsheetConnector(f, LIST)
  const reading = c.read(); cpSync(other, f) // another app saves while the read is parsing
  assert.deepEqual((await reading).map(r => r.id), ['A1', 'A2', 'A3', 'A4'])
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'changed-since')
})
await test('a read-only file is never written', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read(); chmodSync(f, 0o444)
  try { await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'read-only-file') } finally { chmodSync(f, 0o644) }
  noCopies(w)
})
await test('a file open in Excel (its lock file beside it) is never written', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read(); writeFileSync(join(w, '~$f.xlsx'), 'lock')
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'open-elsewhere')
})
await test('a symlink is followed: the real file is written, the link stays a link, and spec() names the real file', async (w) => {
  const real = await book(w, ROWS, () => {}, 'real.xlsx'); const link = join(w, 'link.xlsx'); symlinkSync(real, link)
  const c = spreadsheetConnector(link, LIST); await c.read()
  assert.equal(c.spec().target, realpathSync(real))
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }])
  assert.ok(lstatSync(link).isSymbolicLink()); assert.equal((await spreadsheetConnector(real, LIST).read())[0].fields.qty, 5)
})
await test('prepare writes and checks a copy without swapping it; commit swaps it in; restore puts the old file back; discard leaves nothing', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read(); const was = fp(f)
  let seen = null
  const p = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 7 } }], { verify: (after, changed) => { seen = changed } })
  assert.deepEqual(seen, ['A1']); assert.deepEqual(p.changed, ['A1']); assert.equal(fp(f), was, 'not swapped yet')
  const done = p.commit(); assert.equal((await c.read())[0].fields.qty, 7)
  done.restore(); assert.equal(fp(f), was); noCopies(w)
  await c.write([{ op: 'set', id: 'A2', fields: { qty: 8 } }]) // the restore moved this connector's last read back too
  const q = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 9 } }]); const mid = fp(f); q.discard(); assert.equal(fp(f), mid); noCopies(w)
})
await test('a file changed between prepare and commit is never replaced', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  const p = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 7 } }])
  const other = await book(w, [H, ['Z1', 'Theirs', 1]], () => {}, 'other.xlsx'); cpSync(other, f); const theirs = fp(f)
  assert.throws(() => p.commit(), (e) => e.code === 'changed-since'); assert.equal(fp(f), theirs); noCopies(w)
})
await test('a refused write leaves only the user\'s files in the folder: a copy the check refuses, verify refusing, a commit refused because the file is open in Excel or read-only', async (w) => {
  const only = (...names) => assert.deepEqual(readdirSync(w).sort(), names.sort(), 'only the user\'s files are left')
  const set = [{ op: 'set', id: 'A1', fields: { qty: 7 } }]
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  // The copy written, then refused: by the check, by the sheet's rules, by verify.
  await unchanged(c.prepare(set, { tamper: async (tmp) => variant(tmp, tmp, async (v) => v.set('xl/worksheets/sheet1.xml', (await v.get('xl/worksheets/sheet1.xml')).replace('<v>2</v>', '<v>9</v>'))) }), f, 'check-failed'); only('f.xlsx')
  await unchanged(spreadsheetConnector(f, { ...LIST, fields: { ...LIST.fields, qty: { ...LIST.fields.qty, min: 0 } } }).write([{ op: 'set', id: 'A1', fields: { qty: -1 } }]), f, 'contract'); only('f.xlsx')
  await unchanged(c.write(set, { verify: () => { throw Object.assign(new Error('no'), { code: 'check-failed' }) } }), f, 'check-failed'); only('f.xlsx')
  // The commit refused: Excel opened the file, or it was made read-only, after the copy was made.
  const lock = join(w, '~$f.xlsx')
  let p = await c.prepare(set); writeFileSync(lock, 'lock')
  assert.throws(() => p.commit(), (e) => e.code === 'open-elsewhere'); only('f.xlsx', '~$f.xlsx'); rmSync(lock)
  await unchanged(c.write(set, { verify: () => writeFileSync(lock, 'lock') }), f, 'open-elsewhere'); only('f.xlsx', '~$f.xlsx'); rmSync(lock)
  p = await c.prepare(set); chmodSync(f, 0o444)
  try { assert.throws(() => p.commit(), (e) => e.code === 'read-only-file'); only('f.xlsx') } finally { chmodSync(f, 0o644) }
  await c.write(set); assert.equal((await c.read())[0].fields.qty, 7); only('f.xlsx')
})

// ---- Plan mistakes are invalid-plan, never a crash or a silent no-op ----
await test('a plan mistake is refused with invalid-plan, and the file is untouched', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  for (const plan of [{ op: 'add', fields: { id: 'B1' } }, [{ op: 'update', id: 'A1', fields: { qty: 9 } }], [{ op: 'set', id: 'A1', fields: { quantity: 9 } }], [{ op: 'add', fields: { name: 'No id' } }], [{ op: 'add', fields: { id: '  ' } }],
    [{ op: 'set', fields: { qty: 1 } }], [{ op: 'set', id: 'A1', row: 2, fields: { qty: 1 } }], [{ op: 'remove', id: 'A1', fields: {} }], [null], [{ op: 'set', id: 'A1' }], [{ op: 'remove', row: 2.5 }]])
    await unchanged(c.write(plan), f, 'invalid-plan')
  noCopies(w)
})

// ---- Values a workbook can't hold are invalid-value ----
await test('values a workbook can\'t hold are refused with invalid-value; tab, line breaks and returns are kept', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  for (const fields of [{ name: 'pasted\u000Btext' }, { name: 'bell\u0007' }, { name: 'x'.repeat(32768) }, { qty: NaN }, { qty: Infinity }, { qty: -Infinity }, { due: '2026-02-30' }, { due: '2026-13-01' }, { due: '1900-02-10' }, { due: 'tomorrow' }, { name: { text: 'x' } }])
    await unchanged(c.write([{ op: 'set', id: 'A1', fields }]), f, 'invalid-value')
  await c.write([{ op: 'set', id: 'A1', fields: { name: 'tab\there\nnext\rline', due: '1900-03-01' } }, { op: 'set', id: 'A2', fields: { name: 'x'.repeat(32767) } }])
  const back = await c.read(); assert.equal(back[0].fields.name, 'tab\there\nnext\rline'); assert.equal(back[0].fields.due, '1900-03-01'); assert.equal(back[1].fields.name.length, 32767)
})
await test('text that looks like a formula is stored as text, never as a formula', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  const texts = ['=SUM(A1:A9)', '+44 20 7946 0000', '-minus first', '@mention']
  await c.write(texts.map((name, i) => ({ op: 'set', id: `A${i + 1}`, fields: { name } })))
  const i = await inspect(f)
  texts.forEach((t, n) => { assert.equal(i.cells[`List!B${n + 2}`].formula, null); assert.equal(i.cells[`List!B${n + 2}`].value, t) })
  assert.deepEqual((await c.read()).map(r => r.fields.name), texts)
})

// ---- Rows with problems, fixed by position ----
const twins = [H, ['A1', 'Pen', 1], ['A1', 'Pen copy', 2], [undefined, 'No id', 3], ['A2', 'Ink', 4]]
await test('check() gives each problem its row, including an identifier missing or used twice', async (w) => {
  const c = spreadsheetConnector(await book(w, twins), LIST)
  assert.deepEqual(await c.check(), [
    { id: 'A1', row: 2, field: 'id', problem: 'used by more than one row' }, { id: 'A1', row: 3, field: 'id', problem: 'used by more than one row' },
    { id: null, row: 4, field: 'id', problem: 'required' }])
  assert.deepEqual(Object.keys(await c.snapshot()), ['A1 #1', 'A1 #2', '#1', 'A2'])
})
await test('verify gets the copy\'s rows as a read of the written file gives them, with row numbers, repeated and missing identifiers included', async (w) => {
  const f = await book(w, twins); const c = spreadsheetConnector(f, LIST); await c.read()
  let got = null
  const p = await c.prepare([{ op: 'remove', row: 4 }, { op: 'set', id: 'A2', fields: { name: 'Blue ink' } }], { verify: (snapshot, changed, { rows }) => { got = rows } })
  p.commit()
  assert.deepEqual(got.map(({ id, fields }) => ({ id, fields })), await c.read())
  assert.deepEqual(got.map(r => [r.id, r.row, r.fields.name]), [['A1', 2, 'Pen'], ['A1', 3, 'Pen copy'], ['A2', 4, 'Blue ink']])
  const g = await book(w, twins, () => {}, 'g.xlsx'); const d = spreadsheetConnector(g, LIST); await d.read()
  await assert.rejects(d.write([{ op: 'set', id: 'A2', fields: { qty: 5 } }], { verify: (s, ch, { rows }) => { got = rows; throw Object.assign(new Error('no'), { code: 'check-failed' }) } }), (e) => e.code === 'check-failed')
  assert.deepEqual(got.map(r => [r.id, r.row, r.fields.qty]), [['A1', 2, 1], ['A1', 3, 2], [null, 4, 3], ['A2', 5, 5]])
})
await test('a duplicated row is removed by its row number, through CoOperate\'s own checks', async (w) => {
  const f = await book(w, twins); const c = spreadsheetConnector(f, LIST)
  const ext = { schema: { id: 't', actions: { go: { access: 'write', uses: ['s'] } } }, code: { go: async (i, { s }) => { await s.read(); return { plan: { s: [{ op: 'remove', row: 3 }, { op: 'set', row: 4, fields: { id: 'A3' } }] } } } } }
  await runAction(ext, 'go', {}, { s: c })
  assert.deepEqual(await ids(c), ['A1', 'A3', 'A2']); assert.deepEqual(await c.check(), [])
  assert.equal((await c.read())[0].fields.name, 'Pen')
})
await test('a row number is only for a row with a missing or repeated identifier, and an id two rows share is never guessed', async (w) => {
  const f = await book(w, twins); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', row: 5, fields: { qty: 1 } }]), f, 'invalid-plan')
  await unchanged(c.write([{ op: 'remove', id: 'a1' }]), f, 'invalid-plan')
  await unchanged(c.write([{ op: 'remove', row: 3 }, { op: 'remove', row: 3 }]), f, 'invalid-plan')
  await unchanged(c.write([{ op: 'set', row: 4, fields: { id: 'A2' } }]), f, 'duplicate')
  await unchanged(c.write([{ op: 'set', row: 4, fields: { id: null } }]), f, 'invalid-plan')
})

// ---- 1. Removing a row moves everything that belongs to it, or refuses ----
await test('a removal moves notes by cell, links on any of the list\'s cells, hidden rows, heights, per-cell dropdowns and colour rules', async (w) => {
  const f = await book(w, [[...H, 'Web'], ...ROWS.slice(1).map((r, i) => [...r, undefined, `site ${i}`])], (wb, ws) => {
    ws.getCell('B4').note = 'about the Pad'; ws.getCell('B2').note = 'about the Pen'
    ws.getCell('E4').value = { text: 'pad site', hyperlink: 'https://pad.example' }
    ws.getRow(4).hidden = true; ws.getRow(5).height = 40
    ws.getCell('C4').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 10] }
    ws.addConditionalFormatting({ ref: 'C5', rules: [{ type: 'expression', formulae: ['C5>3'], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFF0000' } } } }] })
  })
  const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'remove', id: 'A1' }])
  const i = await inspect(f)
  assert.deepEqual(i.features['List:notes'], { B3: 'about the Pad' })
  assert.equal(i.cells['List!E3'].link, 'https://pad.example'); assert.equal(i.cells['List!E3'].value, 'pad site')
  assert.deepEqual(i.features['List:rows'], { 3: 'hidden', 4: 'height 40' })
  assert.equal(i.features['List:dataValidations'], 'C3'); assert.equal(i.features['List:conditionalFormats'], 'C4')
  assert.match(await zipText(f, 'xl/worksheets/sheet1.xml'), /<formula>C4&gt;3<\/formula>/)
  const ws = await sheetOf(f); assert.equal(ws.getCell('B3').note.texts?.map(t => t.text).join('') ?? ws.getCell('B3').note, 'about the Pad')
})
await test('a removal that deletes the sheet\'s last per-cell dropdown goes ahead, and the dropdown goes with its row', async (w) => {
  const f = await book(w, ROWS, (wb, ws) => { ws.getCell('B3').dataValidation = { type: 'list', allowBlank: true, formulae: ['"Pen,Pad,Ink"'] } })
  const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'remove', id: 'A2' }])
  assert.equal((await inspect(f)).features['List:dataValidations'], ''); assert.doesNotMatch(await zipText(f, 'xl/worksheets/sheet1.xml'), /dataValidation/)
  assert.deepEqual(await ids(c), ['A1', 'A3', 'A4'])
})
await test('a dropdown with long messages, where Excel writes its cells last, is read and moved with its row, and a copy that moves it wrongly is refused', async (w) => {
  const msg = 'Pick how many of this item are on the shelf; count the boxes at the back too. '.repeat(3)
  const dv = `<dataValidations count="1"><dataValidation type="whole" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorTitle="Not a count" error="${msg}" promptTitle="Count" prompt="${msg}" sqref="C4"><formula1>0</formula1><formula2>10</formula2></dataValidation></dataValidations>`
  const mk = async () => { const f = await book(w, ROWS, () => {}, `d${Math.random()}.xlsx`); await variant(f, f, async (v) => v.set('xl/worksheets/sheet1.xml', (await v.get('xl/worksheets/sheet1.xml')).replace('</sheetData>', '</sheetData>' + dv))); return f }
  let f = await mk()
  assert.equal((await inspect(f)).features['List:dataValidations'], 'C4')
  let c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'remove', id: 'A1' }])
  assert.equal((await inspect(f)).features['List:dataValidations'], 'C3'); assert.deepEqual(await ids(c), ['A2', 'A3', 'A4'])
  f = await mk(); c = spreadsheetConnector(f, LIST); await c.read()
  const tamper = async (tmp) => variant(tmp, tmp, async (v) => v.set('xl/worksheets/sheet1.xml', (await v.get('xl/worksheets/sheet1.xml')).replace('sqref="C3"', 'sqref="C4"')))
  await unchanged(c.write([{ op: 'remove', id: 'A1' }], { tamper }), f, 'check-failed')
})
await test('a removal is refused, naming what can\'t move: merged cells, a formula or a name pointing into the moving rows, a value beside the list', async (w) => {
  const cases = [
    [(wb, ws) => { ws.getCell('E1').value = 'Group'; ws.mergeCells('E3:E4') }, 'merge'],
    [(wb) => { wb.addWorksheet('Summary').getCell('A1').value = { formula: 'List!C4', result: 3 } }, 'reference'],
    [(wb) => { wb.definedNames.add('List!$C$4', 'PadQty') }, 'reference'],
    [(wb, ws) => { ws.getCell('G4').value = 'note beside the Pad' }, 'beside'],
  ]
  for (const [tweak, what] of cases) {
    const f = await book(w, ROWS, tweak, `${what}-${Math.random()}.xlsx`); const c = spreadsheetConnector(f, LIST); await c.read()
    await unchanged(c.write([{ op: 'remove', id: 'A1' }]), f, 'cant-move')
    await assert.rejects(c.write([{ op: 'remove', id: 'A1' }]), (e) => e.details.what === what && /can't be removed/.test(e.message))
  }
})
await test('a removal goes ahead when what points into the list covers all of it, or the row is below what it points at', async (w) => {
  const f = await book(w, ROWS, (wb, ws) => { const s = wb.addWorksheet('Summary'); s.getCell('A1').value = { formula: 'SUM(List!C2:C9)', result: 10 }; s.getCell('A2').value = { formula: 'SUM(List!C:C)', result: 10 }; s.getCell('A3').value = { formula: 'List!C2', result: 1 }; ws.getCell('G2').value = 'beside the first row' })
  const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'remove', id: 'A3' }]); assert.deepEqual(await ids(c), ['A1', 'A2', 'A4'])
})
await test('the check refuses a copy whose note, row look or link didn\'t move as the rows did', async (w) => {
  const mk = () => book(w, [[...H, 'Web'], ...ROWS.slice(1)], (wb, ws) => { ws.getCell('B4').note = 'about the Pad'; ws.getRow(4).hidden = true; ws.getCell('E4').value = { text: 'pad', hyperlink: 'https://pad.example' } }, `t${Math.random()}.xlsx`)
  const tampers = [
    async (tmp) => variant(tmp, tmp, async (v) => v.set('xl/comments1.xml', (await v.get('xl/comments1.xml')).replace('ref="B3"', 'ref="B4"'))),
    async (tmp) => variant(tmp, tmp, async (v) => v.set('xl/worksheets/sheet1.xml', (await v.get('xl/worksheets/sheet1.xml')).replace(/<row r="3"([^>]*?) hidden="1"/, '<row r="3"$1'))),
    async (tmp) => variant(tmp, tmp, async (v) => v.set('xl/worksheets/sheet1.xml', (await v.get('xl/worksheets/sheet1.xml')).replace('<hyperlink ref="E3"', '<hyperlink ref="E4"'))),
  ]
  for (const tamper of tampers) { const f = await mk(); const c = spreadsheetConnector(f, LIST); await c.read(); await unchanged(c.write([{ op: 'remove', id: 'A1' }], { tamper }), f, 'check-failed') }
})

// ---- 2. An Excel table with its Total Row ----
const totalsTable = (w, name = 't.xlsx') => book(w, [], (wb, ws) => ws.addTable({ name: 'Items', ref: 'A1', headerRow: true, totalsRow: true,
  columns: [{ name: 'ID', totalsRowLabel: 'Total' }, { name: 'Name' }, { name: 'Qty', totalsRowFunction: 'sum' }, { name: 'Due' }], rows: [['A1', 'Pen', 1, null], ['A2', 'Ink', 2, null], ['A3', 'Pad', 3, null]] }), name)
await test('a table\'s Total Row is never read; an add goes above it and the Total Row moves down; a removal moves it up', async (w) => {
  const f = await totalsTable(w); const c = spreadsheetConnector(f, { ...LIST, table: 'Items' })
  assert.deepEqual(await ids(c), ['A1', 'A2', 'A3'])
  await c.write([{ op: 'add', fields: { id: 'A4', name: 'Cup', qty: 4 } }])
  let i = await inspect(f)
  assert.equal(i.features['table:Items'], 'A1:D6'); assert.match(await zipText(f, 'xl/tables/table1.xml'), /<autoFilter ref="A1:D5"/)
  assert.equal(i.cells['List!A5'].value, 'A4'); assert.equal(i.cells['List!A6'].value, 'Total'); assert.equal(i.cells['List!C6'].formula, 'SUBTOTAL(109,Items[Qty])')
  assert.deepEqual(await ids(c), ['A1', 'A2', 'A3', 'A4'])
  await c.write([{ op: 'remove', id: 'A1' }])
  i = await inspect(f)
  assert.equal(i.features['table:Items'], 'A1:D5'); assert.match(await zipText(f, 'xl/tables/table1.xml'), /<autoFilter ref="A1:D4"/)
  assert.equal(i.cells['List!A5'].value, 'Total'); assert.equal(i.cells['List!C5'].formula, 'SUBTOTAL(109,Items[Qty])'); assert.equal(i.cells['List!A6'] ?? null, null)
})
await test('a Total Row formula that points at cells, not columns, is refused rather than left stale', async (w) => {
  const f = await totalsTable(w)
  await variant(f, f, (v) => v.setFormula('List', 'C5', 'SUM(C2:C4)'))
  const c = spreadsheetConnector(f, { ...LIST, table: 'Items' }); await c.read()
  await unchanged(c.write([{ op: 'add', fields: { id: 'A4', name: 'Cup', qty: 4 } }]), f, 'cant-move')
})

// ---- 3. Where the list ends ----
await test('a total right under the data ends the list: never read as a record, and an add into it is refused with no-room', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], ['A2', 'Ink', 2], [undefined, 'Total', { formula: 'SUM(C2:C3)', result: 3 }]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', 'A2']); assert.deepEqual(await c.check(), [])
  await unchanged(c.write([{ op: 'add', fields: { id: 'A3', name: 'Pad', qty: 5 } }]), f, 'no-room')
})
await test('fully empty rows in the middle are never records, and move with the list', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], [], ['A3', 'Pad', 3], ['A4', 'Cup', 4]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', 'A3', 'A4']); assert.deepEqual(Object.keys(await c.snapshot()), ['A1', 'A3', 'A4'])
  await c.write([{ op: 'remove', id: 'A1' }]); assert.deepEqual(await ids(c), ['A3', 'A4']); assert.equal((await inspect(f)).cells['List!A3'].value, 'A3')
})
await test('with end "blank-row", a row under the blank row is reported, and its identifier can\'t be added again', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], [], [], ['A3', 'Pad', 3], [undefined, 'Total', { formula: 'SUM(C2:C5)', result: 4 }]]); const c = spreadsheetConnector(f, { ...LIST, end: 'blank-row' })
  assert.deepEqual(await ids(c), ['A1'])
  assert.deepEqual(await c.check(), [{ id: 'A3', row: 5, problem: 'rows below a blank row aren\'t read' }])
  await unchanged(c.write([{ op: 'add', fields: { id: 'a3', name: 'Second Pad' } }]), f, 'duplicate')
})
await test('a row with no identifier and a formula, with data after it, is an ordinary row with a problem: the rows after it are read, changed and taken', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], [undefined, 'Pad', { formula: 'C2*2', result: 2 }], ['A3', 'Cup', 3], ['A4', 'Ink', 4]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', null, 'A3', 'A4'])
  assert.deepEqual(await c.check(), [{ id: null, row: 3, field: 'id', problem: 'required' }])
  await unchanged(c.write([{ op: 'add', fields: { id: 'a4', name: 'Second Ink' } }]), f, 'duplicate')
  await c.write([{ op: 'set', id: 'A3', fields: { qty: 6 } }])
  assert.equal((await c.read())[2].fields.qty, 6)
})
await test('a total followed only by blank rows and other summaries still ends the list', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], ['A2', 'Ink', 2], [undefined, 'Total', { formula: 'SUM(C2:C3)', result: 3 }], [], ['Left', undefined, { formula: '10-C4', result: 7 }]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', 'A2']); assert.deepEqual(await c.check(), [])
})
await test('a row holding data after the end is reported and its identifier taken, even with a formula carried down beside it', async (w) => {
  const f = await book(w, [[...H, 'Balance'], ['A1', 'Pen', 1, undefined, { formula: 'C2', result: 1 }], ['A2', 'Ink', 2, undefined, { formula: 'E2+C3', result: 3 }], [], ['A3', 'Pad', 3, undefined, { formula: 'E4+C5', result: 3 }]])
  const c = spreadsheetConnector(f, { ...LIST, end: 'blank-row' })
  assert.deepEqual(await ids(c), ['A1', 'A2'])
  assert.deepEqual(await c.check(), [{ id: 'A3', row: 5, problem: 'rows below a blank row aren\'t read' }])
  await unchanged(c.write([{ op: 'add', fields: { id: 'a3', name: 'Second Pad' } }]), f, 'duplicate')
})

// ---- 4. The 1904 date system ----
await test('a workbook in the 1904 date system reads and writes its dates as Excel shows them', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1, new Date('2026-03-01T00:00:00Z')]], (wb) => { wb.properties.date1904 = true })
  const c = spreadsheetConnector(f, LIST); assert.equal((await c.read())[0].fields.due, '2026-03-01')
  await c.write([{ op: 'set', id: 'A1', fields: { due: '2026-12-01' } }])
  assert.equal((await inspect(f)).cells['List!D2'].value, String(Date.UTC(2026, 11, 1) / 86400000 - Date.UTC(1904, 0, 1) / 86400000))
  assert.equal((await sheetOf(f)).getCell('D2').value.toISOString().slice(0, 10), '2026-12-01')
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { due: '1903-12-31' } }]), f, 'invalid-value')
})
await test('days before 1 March 1900 read as Excel shows them, never a day off', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1, 42], ['A2', 'Ink', 1, 61]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual((await c.read()).map(r => r.fields.due), ['1900-02-11', '1900-03-01'])
})

// ---- 5. Rich text ----
const richRows = [H, ['A1', 'x', 1], ['A2', { richText: [{ text: 'Blue ', font: { bold: true } }, { text: 'pen' }] }, 2], [{ richText: [{ text: 'A', font: { italic: true } }, { text: '3' }] }, 'Pad', 3]]
await test('rich text reads as its plain text, an identifier too, and keeps its formatting when its row moves or another row changes', async (w) => {
  const f = await book(w, richRows); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual((await c.read()).map(r => [r.id, r.fields.name]), [['A1', 'x'], ['A2', 'Blue pen'], ['A3', 'Pad']])
  const bold = (await inspect(f)).cells['List!B3'].rich; assert.ok(bold)
  await c.write([{ op: 'set', id: 'A3', fields: { qty: 9 } }]); assert.equal((await inspect(f)).cells['List!B3'].rich, bold)
  await c.write([{ op: 'remove', id: 'A1' }]); assert.equal((await inspect(f)).cells['List!B2'].rich, bold)
  assert.equal((await c.read())[0].fields.name, 'Blue pen')
})
await test('the check refuses a copy that lost a rich-text cell\'s formatting', async (w) => {
  const f = await book(w, richRows); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }], { tamper: async (tmp) => variant(tmp, tmp, async (v) => v.set('xl/sharedStrings.xml', (await v.get('xl/sharedStrings.xml')).replace(/<b\/>/g, ''))) }), f, 'check-failed')
})

// ---- 6. Headers that are numbers or dates ----
await test('a header that is a number or a date matches the text Excel shows', async (w) => {
  const f = await book(w, [['ID', 2026, new Date('2026-01-01T00:00:00Z'), 1.5], ['A1', 10, 20, 30]], (wb, ws) => { ws.getCell('C1').numFmt = 'mmm-yyyy'; ws.getCell('D1').numFmt = '0.00' })
  const c = spreadsheetConnector(f, { ...LIST, fields: { id: LIST.fields.id, y: { column: '2026', type: 'number' }, m: { column: 'Jan-2026', type: 'number' }, d: { column: '1.50', type: 'number' } } })
  assert.deepEqual((await c.read())[0].fields, { id: 'A1', y: 10, m: 20, d: 30 })
})

// ---- 7. A contract field over a column of formulas ----
await test('a contract field over a column of formulas is a contract error', async (w) => {
  const f = await book(w, [[...H, 'Total'], ['A1', 'Pen', 1, , { formula: 'C2*2', result: 2 }], ['A2', 'Ink', 2, , { formula: 'C3*2', result: 4 }]])
  await assert.rejects(spreadsheetConnector(f, { ...LIST, fields: { ...LIST.fields, total: { column: 'Total', type: 'number' } } }).read(), (e) => e.code === 'contract' && /"Total" is a formula column/.test(e.message))
})
// A column of typed values where some cells hold a formula: the user's formula is never lost.
const MIXED = [H, ['A1', 'Pen', { formula: '1+1', result: 2 }], ['A2', 'Ink', 2], ['A3', 'Pad', { formula: 'C3*0+3', result: 3 }]]
await test('a set that would replace a formula is refused with formula-cell, naming the cell, and the file is untouched', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'formula-cell')
  await assert.rejects(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), (e) => e.code === 'formula-cell' && /C2/.test(e.message) && e.details?.ref === 'C2' && /Qty/.test(e.message))
})
await test('a set that would clear a formula is refused too', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A3', fields: { qty: null } }]), f, 'formula-cell')
})
await test('a set that names a formula cell with the value it already shows keeps the formula and changes the rest', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'set', id: 'A1', fields: { name: 'Pencil', qty: 2 } }])
  assert.equal((await cell(f, 'List!C2')).formula, '1+1'); assert.equal((await cell(f, 'List!B2')).value, 'Pencil')
})
await test('plain cells in a column that also holds formulas change as usual, and a refused step stops the whole plan', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'set', id: 'A2', fields: { qty: 7 } }])
  assert.equal((await cell(f, 'List!C3')).value, '7'); assert.equal((await cell(f, 'List!C2')).formula, '1+1')
  await unchanged(c.write([{ op: 'set', id: 'A2', fields: { qty: 8 } }, { op: 'set', id: 'A3', fields: { qty: 9 } }]), f, 'formula-cell')
})
await test('a row added earlier in the same plan can be set: it has no formula to lose', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'add', fields: { id: 'A4', name: 'Cup' } }, { op: 'set', id: 'A4', fields: { qty: 4 } }])
  assert.equal((await c.read()).at(-1).fields.qty, 4)
})

// ---- 7b. The checker reads Excel's style table as Excel writes it ----
// Excel writes a self-closed <xf .../> right before an <xf ...><alignment .../></xf>, and the same
// for borders. Each must be its own style, or every later style is off by one and the check
// can't see a style change.
const XFS = '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1"/></xf><xf numFmtId="14" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="2" xfId="0" applyAlignment="1"><alignment horizontal="center"></alignment></xf></cellXfs>'
const BORDERS = '<borders count="3"><border/><border><left style="thin"><color auto="1"/></left><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thick"/><diagonal/></border></borders>'
async function styled(w) {
  const f = await book(w, [H, ['A1', 'Pen', 1], ['A2', 'Ink', 2], ['A3', 'Pad', 3]])
  await variant(f, f, async (v) => {
    v.set('xl/styles.xml', (await v.get('xl/styles.xml')).replace(/<cellXfs[\s\S]*?<\/cellXfs>/, XFS).replace(/<borders[\s\S]*?<\/borders>/, BORDERS))
    const sheet = 'xl/worksheets/sheet1.xml'
    v.set(sheet, (await v.get(sheet)).replace(/<c r="B2"([^>]*?) s="\d+"/, '<c r="B2"$1').replace(/<c r="B2"/, '<c r="B2" s="1"').replace(/<c r="B3"([^>]*?) s="\d+"/, '<c r="B3"$1').replace(/<c r="B3"/, '<c r="B3" s="2"').replace(/<c r="B4"([^>]*?) s="\d+"/, '<c r="B4"$1').replace(/<c r="B4"/, '<c r="B4" s="3"'))
  })
  return f
}
await test('the checker reads each style in Excel\'s style table as its own, self-closed or not', async (w) => {
  const i = await inspect(await styled(w)); const st = (ref) => JSON.parse(i.styleOf(`List!${ref}`))
  assert.match(st('B2').align, /wrapText="1"/); assert.equal(st('B2').numFmt, 'General')
  assert.equal(st('B3').align, ''); assert.notEqual(st('B3').numFmt, 'General'); assert.match(st('B3').border, /thin/)
  assert.match(st('B4').align, /horizontal="center"/); assert.match(st('B4').border, /thick/)
})
await test('the check sees a cell\'s style change between styles that sit side by side in the table', async (w) => {
  const f = await styled(w); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }], { tamper: async (tmp) => variant(tmp, tmp, async (v) => { const sh = 'xl/worksheets/sheet1.xml'; v.set(sh, (await v.get(sh)).replace(/(<c r="B3"[^>]*?) s="2"/, '$1 s="3"')) }) }), f, 'check-failed')
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }])
  assert.match(JSON.parse((await inspect(f)).styleOf('List!B2')).align, /wrapText/)
})

// ---- 8. The whole file ----
await test('every part a write doesn\'t need to change stays byte for byte as it was', async (w) => {
  const f = await book(w, ROWS, (wb) => { wb.addWorksheet('Other').getCell('A1').value = 'keep me' })
  await variant(f, f, async (v) => { v.set('customXml/item1.xml', '<root>keep me</root>') })
  const before = await JSZip.loadAsync(readFileSync(f))
  const c = spreadsheetConnector(f, LIST); await c.read(); await c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }, { op: 'add', fields: { id: 'A5', name: 'Mug' } }])
  const after = await JSZip.loadAsync(readFileSync(f))
  for (const name of ['customXml/item1.xml', 'docProps/core.xml', 'docProps/app.xml', 'xl/theme/theme1.xml', 'xl/worksheets/sheet2.xml'])
    assert.ok((await before.file(name).async('nodebuffer')).equals(await after.file(name).async('nodebuffer')), `${name} is unchanged`)
})
await test('the check refuses a copy with any other part changed: document properties, another sheet\'s protection, print settings', async (w) => {
  const tampers = [
    (v) => v.set('docProps/core.xml', '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>'),
    async (v) => v.set('xl/worksheets/sheet2.xml', (await v.get('xl/worksheets/sheet2.xml')).replace('</sheetData>', '</sheetData><sheetProtection sheet="1"/>')),
    async (v) => v.set('xl/worksheets/sheet1.xml', (await v.get('xl/worksheets/sheet1.xml')).replace(/<pageMargins[^>]*\/>/, '<pageMargins left="3" right="3" top="3" bottom="3" header="0.3" footer="0.3"/>')),
  ]
  for (const t of tampers) {
    const f = await book(w, ROWS, (wb) => { wb.addWorksheet('Other').getCell('A1').value = 'x' }, `p${Math.random()}.xlsx`)
    const c = spreadsheetConnector(f, LIST); await c.read()
    await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }], { tamper: (tmp) => variant(tmp, tmp, t) }), f, 'check-failed')
  }
})

await test('a shared formula that runs past the list keeps every cell\'s formula when the first row is removed', async (w) => {
  const f = await book(w, [[...H, 'Left'], ['A1', 'Pen', 5], ['A2', 'Ink', 6], ['A3', 'Pad', 7]], (wb, ws) => {
    ws.getCell('E2').value = { formula: 'C2*2', shareType: 'shared', ref: 'E2:E8', result: 10 }
    for (let r = 3; r <= 8; r++) ws.getCell(`E${r}`).value = { sharedFormula: 'E2', result: 0 }
  })
  const c = spreadsheetConnector(f, { ...LIST, columns: 'A:E' }); await c.read()
  await c.write([{ op: 'remove', id: 'A1' }])
  const i = await inspect(f)
  // The list's old last row is emptied; the rows below the list keep their formulas and results.
  for (const r of [2, 3, 5, 6, 7, 8]) assert.equal(i.cells[`List!E${r}`]?.formula, `C${r}*2`, `E${r} keeps its formula`)
  assert.equal(i.cells['List!E4']?.formula ?? null, null)
  assert.equal(i.cells['List!E5'].value, '0', 'E5 keeps its saved result')
  assert.deepEqual(await ids(c), ['A2', 'A3'])
})

// ---- Formula results put back (keep-results.mjs) ----
await test('a formula beside an empty cell keeps its result after a write', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  await c.write([{ op: 'set', id: 'PAP-A4', fields: { lastCounted: null } }])
  assert.equal((await cell(f, 'Stock!H3')).value, '46')
})

console.log(failed ? `\n${failed} failing, ${passed} passing` : `\nall ${passed} passing`)
process.exitCode = failed ? 1 : 0
