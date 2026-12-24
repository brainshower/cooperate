import { it } from 'vitest'
// The spreadsheet engine on its own, on Excel-made samples (all made-up data): the behaviours
// each build depended on, checked directly rather than through an extension.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync, existsSync, chmodSync, symlinkSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import { URL, fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spreadsheetConnector } from './spreadsheetConnector'
import { inspect } from './inspect'
import { variant } from './variant.mjs'
import { englishT } from '../../../../shared/i18n'
// The engine's English, from the same resources, so a wording change needs no test edit.
const say = (key, params) => englishT('officeFiles:spreadsheet.' + key, params)
const P = Object.fromEntries(['required', 'notNumber', 'notDate', 'notEmail', 'duplicate', 'hidden'].map(key => [key, say('problems.' + key)]))
import { runAction } from '../../../actions/runner'

const ROOT = fileURLToPath(new URL('../fixtures/', import.meta.url))
const contract = (ext, name) => JSON.parse(readFileSync(join(ROOT, 'extensions', ext, 'sources', `${name}.contract.json`), 'utf8'))
const fp = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
function test(name, fn) {
  it('T-U-040 ' + name, async () => {
    const work = mkdtempSync(join(tmpdir(), 'xlsx-test-'))
    try { await fn(work) } finally { rmSync(work, { recursive: true, force: true }) }
  })
}
const copy = (work, from, to = 'f.xlsx') => { const p = join(work, to); cpSync(join(ROOT, from), p); return p }
// A cell read back with ExcelJS, a reader the engine doesn't use: its value as text, and its
// formula (a shared formula's own, worked out for the cell).
const cell = async (f, ref) => {
  const [sheet, at] = ref.split('!'); const book = new ExcelJS.Workbook(); await book.xlsx.readFile(f)
  const c = book.getWorksheet(sheet).getCell(at), v = c.value
  const shown = v && typeof v === 'object' && 'result' in v ? v.result : v && typeof v === 'object' && ('formula' in v || 'sharedFormula' in v) ? null : v
  return { value: shown === null || shown === undefined ? null : String(shown), formula: c.formula ?? null }
}

test('reads by header text below a title, and stops at a blank row before the total', async (w) => {
  const c = spreadsheetConnector(copy(w, 'samples/inventory/stock.xlsx'), contract('inventory', 'stock'))
  const rows = await c.read()
  assert.equal(rows.length, 7); assert.equal(rows[0].id, 'PAP-A4'); assert.equal(rows[0].fields.lastCounted, '2026-11-03')
})
test('an add with a total under the list is refused with no-room, and the file is untouched', async (w) => {
  // Refused on purpose (REQ-015 2.5, 2.6): the new row would have to be inserted above the total,
  // which moves everything below it and every formula that points there; the engine never inserts.
  const f = copy(w, 'samples/inventory/stock.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read(); const was = fp(f)
  await assert.rejects(c.write([{ op: 'add', fields: { sku: 'X-1', name: 'X', location: 'Shelf A', quantity: 1, reorderAt: 0 } }]), (e) => e.code === 'no-room')
  assert.equal(fp(f), was)
})
test('T-U-042 an add grows the dropdown kept on another sheet, and its colour rule', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  await c.write([{ op: 'add', fields: { sku: 'X-1', name: 'X', location: 'shelf b', quantity: 1, reorderAt: 0 } }])
  const i = await inspect(f)
  assert.equal(i.features['Stock:dataValidations'], 'C3:C10'); assert.equal(i.features['Stock:conditionalFormats'], 'D3:D10')
  assert.equal((await c.read()).at(-1).fields.location, 'Shelf B')
})
test('T-U-030 an identifier in another case is a duplicate', async (w) => {
  const c = spreadsheetConnector(copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'), contract('inventory', 'stock')); await c.read()
  await assert.rejects(c.write([{ op: 'add', fields: { sku: 'pap-a4', name: 'X', location: 'Shelf A', quantity: 1, reorderAt: 0 } }]), (e) => e.code === 'duplicate')
})
test('T-U-042 formula columns are carried down to a new row and move up on a removal', async (w) => {
  const f = copy(w, 'extensions/budget/test-files/budget-room.xlsx'); const c = spreadsheetConnector(f, contract('budget', 'budget')); await c.read()
  await c.write([{ op: 'add', fields: { category: 'Gifts', planned: 100, spent: 20 } }])
  assert.equal((await cell(f, 'Budget!D10')).formula, 'B10-C10'); assert.equal((await cell(f, 'Budget!E10')).formula, 'IF(B10=0,"",C10/B10)')
  await c.write([{ op: 'remove', id: 'Transport' }])
  assert.equal((await cell(f, 'Budget!A6')).value, 'Utilities'); assert.equal((await cell(f, 'Budget!D6')).formula, 'B6-C6')
  const gone = await cell(f, 'Budget!D10'); assert.equal(gone?.formula ?? null, null); assert.equal(gone?.value ?? null, null)
})
test('shared formulas survive a write: every cell keeps its own formula', async (w) => {
  const f = copy(w, 'extensions/budget/test-files/budget-room.xlsx'); const c = spreadsheetConnector(f, contract('budget', 'budget')); await c.read()
  await c.write([{ op: 'remove', id: 'Transport' }])
  for (let r = 4; r <= 8; r++) assert.equal((await cell(f, `Budget!D${r}`)).formula, `B${r}-C${r}`)
})
test('values outside the list are read, and money is rounded by decimals', async (w) => {
  const c = spreadsheetConnector(copy(w, 'samples/budget/budget.xlsx'), contract('budget', 'budget'))
  assert.equal((await c.values()).income, 3100)
})
test('T-U-030 a header repeated across two lists is refused, never guessed', async (w) => {
  const noTable = contract('projects', 'milestones')
  delete noTable.table
  const c = spreadsheetConnector(copy(w, 'samples/projects/projects.xlsx'), { ...noTable, headerRow: 3 })
  await assert.rejects(c.read(), (e) => e.code === 'contract' && e.message === 'More than one column is headed "Project" (B3, H3) and "Due" (E3, J3). The contract must say which list it means, with "table" or "columns".')
})
test('T-U-042 two lists on one sheet: each grows only its own table, and both can write in turn', async (w) => {
  const f = copy(w, 'samples/projects/projects.xlsx')
  const m = spreadsheetConnector(f, contract('projects', 'milestones')), p = spreadsheetConnector(f, contract('projects', 'projects'))
  await m.read(); await p.read()
  await p.write([{ op: 'add', fields: { code: 'P-105', name: 'X', owner: 'Sam', status: 'Planned', due: '2027-03-01' } }, { op: 'add', fields: { code: 'P-106', name: 'Y', owner: 'Sam', status: 'Planned', due: '2027-03-01' } }])
  await m.write([{ op: 'add', fields: { project: 'P-105', milestone: 'Kickoff', due: '2026-12-01', done: 'No' } }])
  const i = await inspect(f)
  assert.equal(i.features['table:Projects'], 'A3:E9'); assert.equal(i.features['table:Milestones'], 'H3:K10')
})
test('T-U-042 a new row copies the look of the row above; a highlighted middle row moves with its data', async (w) => {
  const f = join(w, 'h.xlsx')
  await variant(join(ROOT, 'extensions/inventory/test-files/stock-total-beside.xlsx'), f, (v) => v.highlightRow('Stock', 5))
  const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  const yellow = (await inspect(f)).cells['Stock!A5'].style
  await c.write([{ op: 'remove', id: 'PEN-BLK' }])
  assert.equal((await inspect(f)).cells['Stock!A4'].style, yellow, 'the highlighted row moved up with its data')
})
test('the check refuses a write when the file changed since it was read', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  cpSync(join(ROOT, 'samples/inventory/stock.xlsx'), f)
  await assert.rejects(c.write([{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }]), (e) => e.code === 'changed-since')
})
test('verify runs on the copy before the swap; a refusal leaves the file and no copy behind', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read(); const was = fp(f)
  let seen = null
  await assert.rejects(c.write([{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }], { verify: (after) => { seen = JSON.parse(after['PAP-A4']).quantity; throw Object.assign(new Error('no'), { code: 'check-failed' }) } }), (e) => e.code === 'check-failed')
  assert.equal(seen, 3); assert.equal(fp(f), was)
  assert.deepEqual(readdirSync(w), ['f.xlsx'], 'no copy left beside the file')
})
test('T-U-128 T-U-129 create() makes the file from the contract, frozen headers and a formatted empty row, and never replaces one', async (w) => {
  const f = join(w, 'clients.xlsx'); const c = spreadsheetConnector(f, contract('clients', 'clients'))
  await assert.rejects(c.read(), (e) => e.code === 'no-file')
  await c.create({ title: 'Clients' }); assert.ok(existsSync(f))
  assert.deepEqual(await c.read(), []); assert.equal((await inspect(f)).features['Clients:frozen'], true)
  await assert.rejects(c.create(), (e) => e.code === 'exists')
})


test('T-U-128 create follows title, header, widths, blank-row formats and freeze settings in a new workbook', async work => {
  const definition={...contract('clients','clients'),headerRow:3}
  definition.fields.amount={column:'Unusually long amount heading',type:'number',decimals:3}
  const file=join(work,'clients.xlsx'), engine=spreadsheetConnector(file,definition)
  assert.deepEqual(await engine.create({title:'New customer list'}), {created:'clients.xlsx'})
  const sheet=await sheetOf(file,'Clients')
  assert.equal(sheet.getCell('A1').value,'New customer list')
  assert.equal(sheet.getCell('A1').font.bold,true)
  assert.equal(sheet.getCell('A1').font.size,14)
  assert.deepEqual(sheet.getRow(3).values.slice(1),['Name','Company','Email','Phone','Added','Unusually long amount heading'])
  assert.deepEqual(sheet.views.map(v=>[v.state,v.ySplit]),[['frozen',3]])
  assert.equal(sheet.getColumn(1).width,24)
  assert.equal(sheet.getColumn(6).width,definition.fields.amount.column.length+4)
  assert.equal(sheet.getCell('D4').numFmt,'@')
  assert.equal(sheet.getCell('E4').numFmt,'d mmm yyyy')
  assert.equal(sheet.getCell('F4').numFmt,'0.000')
  assert.equal(sheet.getCell('A3').font.bold,true)
  assert.deepEqual(await engine.read(),[])
  const another=join(work,'unfrozen.xlsx')
  await spreadsheetConnector(another,{...definition,freezeHeader:false}).create()
  const flat=await sheetOf(another,'Clients')
  assert.equal(flat.views.some(v=>v.state==='frozen'),false)
  assert.equal(flat.getCell('A1').value,null)
})

test('T-U-129 create refuses a file written by another application while the new workbook is being built', async work => {
  const path=join(work,'clients.xlsx')
  const source=spreadsheetConnector(path,contract('clients','clients'))
  await assert.rejects(source.write([{op:'add', fields:{name:'Client'}}]),{code:'no-file'})
  const pending=source.create({title:'Clients'})
  writeFileSync(path,'User file created in the meantime',{flag:'wx'})
  await assert.rejects(pending,{code:'exists',message:say('write.exists',{file:'clients.xlsx'})})
  assert.equal(readFileSync(path,'utf8'),'User file created in the meantime')
  assert.deepEqual(readdirSync(work),['clients.xlsx'])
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
test('a read parses the bytes it fingerprinted: a save during the read is never taken for what was read', async (w) => {
  const f = await book(w, ROWS); const other = await book(w, [H, ['A1', 'Pen', 1], ['B9', 'Saved meanwhile', 9]], () => {}, 'other.xlsx')
  const c = spreadsheetConnector(f, LIST)
  const reading = c.read(); cpSync(other, f) // another app saves while the read is parsing
  assert.deepEqual((await reading).map(r => r.id), ['A1', 'A2', 'A3', 'A4'])
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'changed-since')
})
test('a read-only file is never written', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read(); chmodSync(f, 0o444)
  try { await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'read-only-file') } finally { chmodSync(f, 0o644) }
  noCopies(w)
})
test('a file open in Excel (its lock file beside it) is never written', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read(); writeFileSync(join(w, '~$f.xlsx'), 'lock')
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'open-elsewhere')
})
test('a symlink is followed: the real file is written, the link stays a link, and spec() names the real file', async (w) => {
  const real = await book(w, ROWS, () => {}, 'real.xlsx'); const link = join(w, 'link.xlsx'); symlinkSync(real, link)
  const c = spreadsheetConnector(link, LIST); await c.read()
  assert.equal(c.spec().target, realpathSync(real))
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }])
  assert.ok(lstatSync(link).isSymbolicLink()); assert.equal((await spreadsheetConnector(real, LIST).read())[0].fields.qty, 5)
})
test('prepare writes and checks a copy without swapping it; commit swaps it in; restore puts the old file back; discard leaves nothing', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read(); const was = fp(f)
  let seen = null
  const p = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 7 } }], { verify: (after, changed) => { seen = changed } })
  assert.deepEqual(seen, ['A1']); assert.deepEqual(p.changed, ['A1']); assert.equal(fp(f), was, 'not swapped yet')
  const done = p.commit(); assert.equal((await c.read())[0].fields.qty, 7)
  done.restore(); assert.equal(fp(f), was); noCopies(w)
  await c.write([{ op: 'set', id: 'A2', fields: { qty: 8 } }]) // the restore moved this connector's last read back too
  const q = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 9 } }]); const mid = fp(f); q.discard(); assert.equal(fp(f), mid); noCopies(w)
})
test('a file changed between prepare and commit is never replaced', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  const p = await c.prepare([{ op: 'set', id: 'A1', fields: { qty: 7 } }])
  const other = await book(w, [H, ['Z1', 'Theirs', 1]], () => {}, 'other.xlsx'); cpSync(other, f); const theirs = fp(f)
  assert.throws(() => p.commit(), (e) => e.code === 'changed-since'); assert.equal(fp(f), theirs); noCopies(w)
})
test('a refused write leaves only the user\'s files in the folder: a copy the check refuses, verify refusing, a commit refused because the file is open in Excel or read-only', async (w) => {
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
test('a plan mistake is refused with invalid-plan, and the file is untouched', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  for (const plan of [{ op: 'add', fields: { id: 'B1' } }, [{ op: 'update', id: 'A1', fields: { qty: 9 } }], [{ op: 'set', id: 'A1', fields: { quantity: 9 } }], [{ op: 'add', fields: { name: 'No id' } }], [{ op: 'add', fields: { id: '  ' } }],
    [{ op: 'set', fields: { qty: 1 } }], [{ op: 'set', id: 'A1', row: 2, fields: { qty: 1 } }], [{ op: 'remove', id: 'A1', fields: {} }], [null], [{ op: 'set', id: 'A1' }], [{ op: 'remove', row: 2.5 }]])
    await unchanged(c.write(plan), f, 'invalid-plan')
  noCopies(w)
})

// ---- Values a workbook can't hold are invalid-value ----
test('T-U-042 values a workbook can\'t hold are refused with invalid-value; tab, line breaks and returns are kept', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  for (const fields of [{ name: 'pasted\u000Btext' }, { name: 'bell\u0007' }, { name: 'x'.repeat(32768) }, { qty: NaN }, { qty: Infinity }, { qty: -Infinity }, { due: '2026-02-30' }, { due: '2026-13-01' }, { due: '1900-02-10' }, { due: 'tomorrow' }, { name: { text: 'x' } }])
    await unchanged(c.write([{ op: 'set', id: 'A1', fields }]), f, 'invalid-value')
  await c.write([{ op: 'set', id: 'A1', fields: { name: 'tab\there\nnext\rline', due: '1900-03-01' } }, { op: 'set', id: 'A2', fields: { name: 'x'.repeat(32767) } }])
  const back = await c.read(); assert.equal(back[0].fields.name, 'tab\there\nnext\rline'); assert.equal(back[0].fields.due, '1900-03-01'); assert.equal(back[1].fields.name.length, 32767)
})
test('T-U-042 text that looks like a formula is stored as text, never as a formula', async (w) => {
  const f = await book(w, ROWS); const c = spreadsheetConnector(f, LIST); await c.read()
  const texts = ['=SUM(A1:A9)', '+44 20 7946 0000', '-minus first', '@mention']
  await c.write(texts.map((name, i) => ({ op: 'set', id: `A${i + 1}`, fields: { name } })))
  const i = await inspect(f)
  texts.forEach((t, n) => { assert.equal(i.cells[`List!B${n + 2}`].formula, null); assert.equal(i.cells[`List!B${n + 2}`].value, t) })
  assert.deepEqual((await c.read()).map(r => r.fields.name), texts)
})

// ---- Rows with problems, fixed by position ----
const twins = [H, ['A1', 'Pen', 1], ['A1', 'Pen copy', 2], [undefined, 'No id', 3], ['A2', 'Ink', 4]]
test('check() gives each problem its row, including an identifier missing or used twice', async (w) => {
  const c = spreadsheetConnector(await book(w, twins), LIST)
  assert.deepEqual(await c.check(), [
    { id: 'A1', row: 2, field: 'id', problem: P.duplicate }, { id: 'A1', row: 3, field: 'id', problem: P.duplicate },
    { id: null, row: 4, field: 'id', problem: P.required }])
  assert.deepEqual(Object.keys(await c.snapshot()), ['A1 #1', 'A1 #2', '#1', 'A2'])
})
test('verify gets the copy\'s rows as a read of the written file gives them, with row numbers, repeated and missing identifiers included', async (w) => {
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
test('a duplicated row is removed by its row number, through CoOperate\'s own checks', async (w) => {
  const f = await book(w, twins); const c = spreadsheetConnector(f, LIST)
  const ext = { schema: { id: 't', actions: { go: { access: 'write', uses: ['s'] } } }, code: { go: async (i, { s }) => { await s.read(); return { plan: { s: [{ op: 'remove', row: 3 }, { op: 'set', row: 4, fields: { id: 'A3' } }] } } } } }
  await runAction(ext, 'go', {}, { s: c })
  assert.deepEqual(await ids(c), ['A1', 'A3', 'A2']); assert.deepEqual(await c.check(), [])
  assert.equal((await c.read())[0].fields.name, 'Pen')
})
test('a row number is only for a row with a missing or repeated identifier, and an id two rows share is never guessed', async (w) => {
  const f = await book(w, twins); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', row: 5, fields: { qty: 1 } }]), f, 'invalid-plan')
  await unchanged(c.write([{ op: 'remove', id: 'a1' }]), f, 'invalid-plan')
  await unchanged(c.write([{ op: 'remove', row: 3 }, { op: 'remove', row: 3 }]), f, 'invalid-plan')
  await unchanged(c.write([{ op: 'set', row: 4, fields: { id: 'A2' } }]), f, 'duplicate')
  await unchanged(c.write([{ op: 'set', row: 4, fields: { id: null } }]), f, 'invalid-plan')
})

// ---- 1. Removing a row moves everything that belongs to it, or refuses ----
test('T-U-042 a removal moves notes by cell, links on any of the list\'s cells, hidden rows, heights, per-cell dropdowns and colour rules', async (w) => {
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
test('a removal that deletes the sheet\'s last per-cell dropdown goes ahead, and the dropdown goes with its row', async (w) => {
  const f = await book(w, ROWS, (wb, ws) => { ws.getCell('B3').dataValidation = { type: 'list', allowBlank: true, formulae: ['"Pen,Pad,Ink"'] } })
  const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'remove', id: 'A2' }])
  assert.equal((await inspect(f)).features['List:dataValidations'], ''); assert.doesNotMatch(await zipText(f, 'xl/worksheets/sheet1.xml'), /dataValidation/)
  assert.deepEqual(await ids(c), ['A1', 'A3', 'A4'])
})
test('a dropdown with long messages, where Excel writes its cells last, is read and moved with its row, and a copy that moves it wrongly is refused', async (w) => {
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
test('T-U-042 a removal is refused, naming what can\'t move: merged cells, a formula or a name pointing into the moving rows, a value beside the list', async (w) => {
  // Refused on purpose (REQ-015 2.3): after the rows below move up, a merge would span other
  // rows, a formula or name would point at the wrong row, and a value beside the list would sit
  // beside another record. Excel updates these when it deletes a row; the engine can't.
  const moveInExcel = 'which is in a row that would move, so it would then point at the wrong row. Remove or add the row in Excel instead, which updates it, or make it cover the whole column.'
  const cases = [
    [(wb, ws) => { ws.getCell('E1').value = 'Group'; ws.mergeCells('E3:E4') }, 'merge', 'cells E3:E4 are merged across rows that would move. Unmerge them first.'],
    [(wb) => { wb.addWorksheet('Summary').getCell('A1').value = { formula: 'List!C4', result: 3 } }, 'reference', 'The formula in Summary!A1 uses List!C4, ' + moveInExcel],
    [(wb) => { wb.definedNames.add('List!$C$4', 'PadQty') }, 'reference', 'The name "PadQty" uses List!$C$4, ' + moveInExcel],
    [(wb, ws) => { ws.getCell('G4').value = 'note beside the Pad' }, 'beside', 'G4 holds "note beside the Pad" beside the list on a row that would move; it would stay put and end up beside another row. Give its column a header next to the list\'s, so it\'s part of the list, or move it away from the list\'s rows.'],
  ]
  for (const [tweak, what, why] of cases) {
    const f = await book(w, ROWS, tweak, `${what}-${Math.random()}.xlsx`); const c = spreadsheetConnector(f, LIST); await c.read()
    await unchanged(c.write([{ op: 'remove', id: 'A1' }]), f, 'cant-move')
    await assert.rejects(c.write([{ op: 'remove', id: 'A1' }]), (e) => e.details.what === what && e.message === "The row can't be removed: " + why)
  }
})
test('a removal goes ahead when what points into the list covers all of it, or the row is below what it points at', async (w) => {
  const f = await book(w, ROWS, (wb, ws) => { const s = wb.addWorksheet('Summary'); s.getCell('A1').value = { formula: 'SUM(List!C2:C9)', result: 10 }; s.getCell('A2').value = { formula: 'SUM(List!C:C)', result: 10 }; s.getCell('A3').value = { formula: 'List!C2', result: 1 }; ws.getCell('G2').value = 'beside the first row' })
  const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'remove', id: 'A3' }]); assert.deepEqual(await ids(c), ['A1', 'A2', 'A4'])
})
test('the check refuses a copy whose note, row look or link didn\'t move as the rows did', async (w) => {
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
test('T-U-042 a table\'s Total Row is never read; an add goes above it and the Total Row moves down; a removal moves it up', async (w) => {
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
test('a Total Row formula that points at cells, not columns, is refused rather than left stale', async (w) => {
  // Refused on purpose: the Total Row moves as it is, so SUM(C2:C4) would leave out the new row
  // and show a wrong total; a column reference (Table[Qty]) follows the table.
  const f = await totalsTable(w)
  await variant(f, f, (v) => v.setFormula('List', 'C5', 'SUM(C2:C4)'))
  const c = spreadsheetConnector(f, { ...LIST, table: 'Items' }); await c.read()
  await assert.rejects(c.prepare([{ op: 'add', fields: { id: 'A4', name: 'Cup', qty: 4 } }]), {code:'cant-move',details:{what:'total',ref:'C5'},message:say('moves.cantAdd',{reason:say('moves.totalFormula',{cell:'C5'})})})
})

// ---- 3. Where the list ends ----
test('T-U-042 a total right under the data ends the list: never read as a record, and an add into it is refused with no-room', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], ['A2', 'Ink', 2], [undefined, 'Total', { formula: 'SUM(C2:C3)', result: 3 }]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', 'A2']); assert.deepEqual(await c.check(), [])
  await unchanged(c.write([{ op: 'add', fields: { id: 'A3', name: 'Pad', qty: 5 } }]), f, 'no-room')
})
test('fully empty rows in the middle are never records, and move with the list', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], [], ['A3', 'Pad', 3], ['A4', 'Cup', 4]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', 'A3', 'A4']); assert.deepEqual(Object.keys(await c.snapshot()), ['A1', 'A3', 'A4'])
  await c.write([{ op: 'remove', id: 'A1' }]); assert.deepEqual(await ids(c), ['A3', 'A4']); assert.equal((await inspect(f)).cells['List!A3'].value, 'A3')
})
test('with end "blank-row", a row under the blank row is reported, and its identifier can\'t be added again', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], [], [], ['A3', 'Pad', 3], [undefined, 'Total', { formula: 'SUM(C2:C5)', result: 4 }]]); const c = spreadsheetConnector(f, { ...LIST, end: 'blank-row' })
  assert.deepEqual(await ids(c), ['A1'])
  assert.deepEqual(await c.check(), [{ id: 'A3', row: 5, problem: P.hidden }])
  await unchanged(c.write([{ op: 'add', fields: { id: 'a3', name: 'Second Pad' } }]), f, 'duplicate')
})
test('T-U-042 a row with no identifier and a formula, with data after it, is an ordinary row with a problem: the rows after it are read, changed and taken', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], [undefined, 'Pad', { formula: 'C2*2', result: 2 }], ['A3', 'Cup', 3], ['A4', 'Ink', 4]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', null, 'A3', 'A4'])
  assert.deepEqual(await c.check(), [{ id: null, row: 3, field: 'id', problem: P.required }])
  await unchanged(c.write([{ op: 'add', fields: { id: 'a4', name: 'Second Ink' } }]), f, 'duplicate')
  await c.write([{ op: 'set', id: 'A3', fields: { qty: 6 } }])
  assert.equal((await c.read())[2].fields.qty, 6)
})
test('T-U-042 a total followed only by blank rows and other summaries still ends the list', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1], ['A2', 'Ink', 2], [undefined, 'Total', { formula: 'SUM(C2:C3)', result: 3 }], [], ['Left', undefined, { formula: '10-C4', result: 7 }]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual(await ids(c), ['A1', 'A2']); assert.deepEqual(await c.check(), [])
})
test('a row holding data after the end is reported and its identifier taken, even with a formula carried down beside it', async (w) => {
  const f = await book(w, [[...H, 'Balance'], ['A1', 'Pen', 1, undefined, { formula: 'C2', result: 1 }], ['A2', 'Ink', 2, undefined, { formula: 'E2+C3', result: 3 }], [], ['A3', 'Pad', 3, undefined, { formula: 'E4+C5', result: 3 }]])
  const c = spreadsheetConnector(f, { ...LIST, end: 'blank-row' })
  assert.deepEqual(await ids(c), ['A1', 'A2'])
  assert.deepEqual(await c.check(), [{ id: 'A3', row: 5, problem: P.hidden }])
  await unchanged(c.write([{ op: 'add', fields: { id: 'a3', name: 'Second Pad' } }]), f, 'duplicate')
})

// ---- 4. The 1904 date system ----
test('T-U-042 a workbook in the 1904 date system reads and writes its dates as Excel shows them', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1, new Date('2026-03-01T00:00:00Z')]], (wb) => { wb.properties.date1904 = true })
  const c = spreadsheetConnector(f, LIST); assert.equal((await c.read())[0].fields.due, '2026-03-01')
  await c.write([{ op: 'set', id: 'A1', fields: { due: '2026-12-01' } }])
  assert.equal((await inspect(f)).cells['List!D2'].value, String(Date.UTC(2026, 11, 1) / 86400000 - Date.UTC(1904, 0, 1) / 86400000))
  assert.equal((await sheetOf(f)).getCell('D2').value.toISOString().slice(0, 10), '2026-12-01')
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { due: '1903-12-31' } }]), f, 'invalid-value')
})
test('days before 1 March 1900 read as Excel shows them, never a day off', async (w) => {
  const f = await book(w, [H, ['A1', 'Pen', 1, 42], ['A2', 'Ink', 1, 61]]); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual((await c.read()).map(r => r.fields.due), ['1900-02-11', '1900-03-01'])
})

// ---- 5. Rich text ----
const richRows = [H, ['A1', 'x', 1], ['A2', { richText: [{ text: 'Blue ', font: { bold: true } }, { text: 'pen' }] }, 2], [{ richText: [{ text: 'A', font: { italic: true } }, { text: '3' }] }, 'Pad', 3]]
test('rich text reads as its plain text, an identifier too, and keeps its formatting when its row moves or another row changes', async (w) => {
  const f = await book(w, richRows); const c = spreadsheetConnector(f, LIST)
  assert.deepEqual((await c.read()).map(r => [r.id, r.fields.name]), [['A1', 'x'], ['A2', 'Blue pen'], ['A3', 'Pad']])
  const bold = (await inspect(f)).cells['List!B3'].rich; assert.ok(bold)
  await c.write([{ op: 'set', id: 'A3', fields: { qty: 9 } }]); assert.equal((await inspect(f)).cells['List!B3'].rich, bold)
  await c.write([{ op: 'remove', id: 'A1' }]); assert.equal((await inspect(f)).cells['List!B2'].rich, bold)
  assert.equal((await c.read())[0].fields.name, 'Blue pen')
})
test('the check refuses a copy that lost a rich-text cell\'s formatting', async (w) => {
  const f = await book(w, richRows); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }], { tamper: async (tmp) => variant(tmp, tmp, async (v) => v.set('xl/sharedStrings.xml', (await v.get('xl/sharedStrings.xml')).replace(/<b\/>/g, ''))) }), f, 'check-failed')
})

// ---- 6. Headers that are numbers or dates ----
test('a header that is a number or a date matches the text Excel shows', async (w) => {
  const f = await book(w, [['ID', 2026, new Date('2026-01-01T00:00:00Z'), 1.5], ['A1', 10, 20, 30]], (wb, ws) => { ws.getCell('C1').numFmt = 'mmm-yyyy'; ws.getCell('D1').numFmt = '0.00' })
  const c = spreadsheetConnector(f, { ...LIST, fields: { id: LIST.fields.id, y: { column: '2026', type: 'number' }, m: { column: 'Jan-2026', type: 'number' }, d: { column: '1.50', type: 'number' } } })
  assert.deepEqual((await c.read())[0].fields, { id: 'A1', y: 10, m: 20, d: 30 })
})

// ---- 7. A contract field over a column of formulas ----
test('a contract field over a column of formulas is a contract error', async (w) => {
  const f = await book(w, [[...H, 'Total'], ['A1', 'Pen', 1, undefined, { formula: 'C2*2', result: 2 }], ['A2', 'Ink', 2, undefined, { formula: 'C3*2', result: 4 }]])
  await assert.rejects(spreadsheetConnector(f, { ...LIST, fields: { ...LIST.fields, total: { column: 'Total', type: 'number' } } }).read(), (e) => e.code === 'contract' && e.message === '"Total" is a formula column; leave it out of the contract.')
})
// A column of typed values where some cells hold a formula: the user's formula is never lost.
const MIXED = [H, ['A1', 'Pen', { formula: '1+1', result: 2 }], ['A2', 'Ink', 2], ['A3', 'Pad', { formula: 'C3*0+3', result: 3 }]]
test('T-U-037 T-U-042 a set that would replace a formula is refused with formula-cell, naming the cell, and the file is untouched', async (w) => {
  // Refused on purpose (REQ-015 2.11): writing a value over the user's formula loses the formula.
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), f, 'formula-cell')
  await assert.rejects(c.write([{ op: 'set', id: 'A1', fields: { qty: 5 } }]), (e) => e.code === 'formula-cell' && e.details?.ref === 'C2' && e.message === "C2 holds a formula, so its Qty can't be changed here; the formula would be lost. Change the cells the formula uses, or change C2 in Excel.")
})
test('T-U-037 a set that would clear a formula is refused too', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A3', fields: { qty: null } }]), f, 'formula-cell')
})
test('T-U-042 a set that names a formula cell with the value it already shows keeps the formula and changes the rest', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'set', id: 'A1', fields: { name: 'Pencil', qty: 2 } }])
  assert.equal((await cell(f, 'List!C2')).formula, '1+1'); assert.equal((await cell(f, 'List!B2')).value, 'Pencil')
})
test('plain cells in a column that also holds formulas change as usual, and a refused step stops the whole plan', async (w) => {
  const f = await book(w, MIXED); const c = spreadsheetConnector(f, LIST); await c.read()
  await c.write([{ op: 'set', id: 'A2', fields: { qty: 7 } }])
  assert.equal((await cell(f, 'List!C3')).value, '7'); assert.equal((await cell(f, 'List!C2')).formula, '1+1')
  await unchanged(c.write([{ op: 'set', id: 'A2', fields: { qty: 8 } }, { op: 'set', id: 'A3', fields: { qty: 9 } }]), f, 'formula-cell')
})
test('a row added earlier in the same plan can be set: it has no formula to lose', async (w) => {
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
test('the checker reads each style in Excel\'s style table as its own, self-closed or not', async (w) => {
  const i = await inspect(await styled(w)); const st = (ref) => JSON.parse(i.styleOf(`List!${ref}`))
  assert.match(st('B2').align, /wrapText="1"/); assert.equal(st('B2').numFmt, 'General')
  assert.equal(st('B3').align, ''); assert.notEqual(st('B3').numFmt, 'General'); assert.match(st('B3').border, /thin/)
  assert.match(st('B4').align, /horizontal="center"/); assert.match(st('B4').border, /thick/)
})
test('the check sees a cell\'s style change between styles that sit side by side in the table', async (w) => {
  const f = await styled(w); const c = spreadsheetConnector(f, LIST); await c.read()
  await unchanged(c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }], { tamper: async (tmp) => variant(tmp, tmp, async (v) => { const sh = 'xl/worksheets/sheet1.xml'; v.set(sh, (await v.get(sh)).replace(/(<c r="B3"[^>]*?) s="2"/, '$1 s="3"')) }) }), f, 'check-failed')
  await c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }])
  assert.match(JSON.parse((await inspect(f)).styleOf('List!B2')).align, /wrapText/)
})

// ---- 8. The whole file ----
test('every part a write doesn\'t need to change stays byte for byte as it was', async (w) => {
  const f = await book(w, ROWS, (wb) => { wb.addWorksheet('Other').getCell('A1').value = 'keep me' })
  await variant(f, f, async (v) => { v.set('customXml/item1.xml', '<root>keep me</root>') })
  const before = await JSZip.loadAsync(readFileSync(f))
  const c = spreadsheetConnector(f, LIST); await c.read(); await c.write([{ op: 'set', id: 'A1', fields: { qty: 9 } }, { op: 'add', fields: { id: 'A5', name: 'Mug' } }])
  const after = await JSZip.loadAsync(readFileSync(f))
  for (const name of ['customXml/item1.xml', 'docProps/core.xml', 'docProps/app.xml', 'xl/theme/theme1.xml', 'xl/worksheets/sheet2.xml'])
    assert.ok((await before.file(name).async('nodebuffer')).equals(await after.file(name).async('nodebuffer')), `${name} is unchanged`)
})
test('the check refuses a copy with any other part changed: document properties, another sheet\'s protection, print settings', async (w) => {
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

test('a shared formula that runs past the list keeps every cell\'s formula when the first row is removed', async (w) => {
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
test('a formula beside an empty cell keeps its result after a write', async (w) => {
  const f = copy(w, 'extensions/inventory/test-files/stock-total-beside.xlsx'); const c = spreadsheetConnector(f, contract('inventory', 'stock')); await c.read()
  await c.write([{ op: 'set', id: 'PAP-A4', fields: { lastCounted: null } }])
  assert.equal((await cell(f, 'Stock!H3')).value, '46')
})


test('a write can repair a row with other old problems, but cannot replace a problem with a new one', async (work) => {
  const path = await book(work, [H, ['A1', 'Old', 1], ['A2', null, 'bad number'], ['A3', 'Valid', 2]])
  const contract = { ...LIST, fields: { ...LIST.fields, name: { ...LIST.fields.name, required: true } } }
  const source = spreadsheetConnector(path, contract)
  assert.deepEqual((await source.check()).map(p => [p.row, p.field]), [[3, 'name'], [3, 'qty']])
  await source.write([{ op: 'remove', id: 'A1' }, { op: 'set', id: 'A2', fields: { name: 'Repaired' } }])
  assert.deepEqual(await source.check(), [{ row: 2, id: 'A2', field: 'qty', problem: P.notNumber }])
  const fingerprint = fp(path)
  await assert.rejects(source.write([{op:'set', id:'A2', fields:{name:null, qty:3}}]), error => {
    assert.equal(error.code, 'contract')
    assert.deepEqual(error.details, [{row:2,id:'A2',field:'name',problem:P.required}])
    return true
  })
  assert.equal(fp(path),fingerprint)
})

test('malformed contracts and unsupported workbook packages name what could not be opened', async (w) => {
  const f = await book(w, ROWS)
  for (const def of [{}, {sheet:'List', identifier:'id', fields:[]}, {...LIST, identifier:1}]) {
    assert.throws(() => spreadsheetConnector(f,def), {code:'contract',message:say('contract.needsSheet')})
  }
  for(const field of [null,{},[],{column:1,type:'text'},{column:'ID',type:2}]) {
    assert.throws(() => spreadsheetConnector(f,{...LIST,fields:{id:field}}), {code:'contract',message:say('contract.fieldNeedsColumn',{name:'id'})})
  }
  for (const [definition, message] of [
    [{...LIST,sheet:'Absent'},say('contract.sheetMissing',{sheet:'Absent'})],
    [{...LIST,identifier:'missing'},say('contract.identifierNotField',{identifier:'missing'})],
    [{...LIST,table:'Outbox'},say('contract.tableMissing',{table:'Outbox',sheet:'List'})],
    [{...LIST,fields:{...LIST.fields,name:{column:'Name',type:'choice'}}},say('contract.choiceNeedsAllowed',{column:'Name'})],
    [{...LIST,fields:{...LIST.fields,name:{column:'Name',type:'choice',allowedFrom:{sheet:'Missing list',range:'A1:A3'}}}},say('contract.allowedSheetMissing',{sheet:'Missing list',column:'Name'})],
  ]) {
    await assert.rejects(spreadsheetConnector(f,definition).read(),{code:'contract',message})
  }
  const base=readFileSync(f)
  for(const [part, type, msg] of [
    ['/xl/workbook.bin','application/vnd.ms-excel.sheet.binary.macroEnabled.main','binaryWorkbook'],
    ['/xl/workbook.xml','application/vnd.ms-excel.sheet.macroEnabled.main+xml','macroWorkbook'],
    ['/xl/workbook.xml','application/unknown','notXlsx'],
  ]) {
    const zip=await JSZip.loadAsync(base)
    zip.file('[Content_Types].xml','<Types><Override PartName="'+part+'" ContentType="'+type+'"/></Types>')
    writeFileSync(f,await zip.generateAsync({type:'nodebuffer'}))
    await assert.rejects(spreadsheetConnector(f,LIST).read(),{code:'contract',message:say('contract.'+msg,{file:'f.xlsx'})})
  }
  writeFileSync(f,Buffer.from([7,2,4]))
  await assert.rejects(spreadsheetConnector(f,LIST).read(),{code:'contract',message:say('contract.unreadable',{file:'f.xlsx'})})
})
test('an empty plan verifies original bytes and rows, and both the checked copy and source remain guarded', async (w) => {
  const f=await book(w,ROWS), c=spreadsheetConnector(f,LIST), old=readFileSync(f)
  const rows=await c.read(), snapshot=await c.snapshot()
  let checks=0
  const noChange=await c.prepare([], {verify(seen,changed,detail) {
    assert.deepEqual(seen,snapshot); assert.deepEqual(changed,[])
    assert.deepEqual(detail.rows,rows.map((r,i)=>({...r,row:i+2}))); checks++
  }})
  assert.deepEqual(noChange.changed,[]); assert.deepEqual(noChange.fitted,[])
  const result=noChange.commit(); assert.deepEqual(result.changed,[]); assert.deepEqual(result.fitted,[])
  result.restore(); assert.deepEqual(readFileSync(f),old); assert.equal(checks,1); noCopies(w)
  await assert.rejects(c.prepare([], {tamper:copy=>writeFileSync(copy,'changed')}), {code:'check-failed',message:say('write.emptyPlanChanged')})
  let temp
  const changedCopy=await c.prepare([], {tamper:copy=>{temp=copy}})
  writeFileSync(temp,'changed after check')
  assert.throws(()=>changedCopy.commit(),{code:'check-failed',message:say('write.copyChanged')})
  assert.deepEqual(readFileSync(f),old); noCopies(w)
  const changedSource=await c.prepare([])
  writeFileSync(f,'other app')
  assert.throws(()=>changedSource.commit(),{code:'changed-since',message:say('write.changedSinceReadShort')})
  assert.equal(readFileSync(f,'utf8'),'other app'); noCopies(w)
})

test('reads cell and named scalar values and reports the contract entry for an absent value',async(w)=>{
  const f=await book(w,ROWS,(wb,sheet)=>{
    sheet.getCell('H1').value=61
    sheet.getCell('I1').value='Settings'
    sheet.getCell('I1').name='Setting'
  })
  const c=spreadsheetConnector(f,{...LIST,values:{
    date:{sheet:'List',cell:'H1',type:'date'},setting:{name:'Setting'},empty:{cell:'H2'},namedCell:{cell:'I1'},
  }})
  assert.deepEqual(await c.values(),{date:'1900-03-01',setting:'Settings',empty:null,namedCell:'Settings'})
  assert.deepEqual(await spreadsheetConnector(f,LIST).values(),{})
  for(const [def,label] of [[{name:'NoName'},'NoName'],[{sheet:'NoSheet',cell:'A1'},'NoSheet!A1']]) {
    await assert.rejects(spreadsheetConnector(f,{...LIST,values:{key:def}}).values(),{code:'contract',message:say('contract.valueMissing',{name:'key',where:label})})
  }
})

test('a set by position cannot turn a flagged row into a blank row and silently remove it', async work => {
  const file=await book(work,[H,['A1','First'],[undefined,'Flagged'],['A3','Last']])
  const source=spreadsheetConnector(file,LIST)
  assert.deepEqual(await source.check(),[{id:null,row:3,field:'id',problem:P.required}])
  const original=readFileSync(file)
  await assert.rejects(source.write([{op:'set',row:3,fields:{name:null}}]), {code:'contract',details:[{id:null,row:3,field:'id',problem:P.required}]})
  assert.deepEqual(readFileSync(file),original)
})

test('each sheet’s own hidden filter name follows its rows, regardless of attribute order', async work => {
  const file=await book(work,ROWS,(wb,sheet)=>{
    sheet.autoFilter='A1:D5'
    wb.addWorksheet('Other').getCell('A1').value='Other'
  })
  const zip=await JSZip.loadAsync(readFileSync(file))
  const before=await zip.file('xl/workbook.xml').async('string')
  const list='<definedName hidden="1" localSheetId="0" name="_xlnm._FilterDatabase">List!$A$1:$D$5</definedName>'
  const other='<definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">Other!$A$1:$D$9</definedName>'
  const names='<definedNames>'+other+list+'</definedNames>'
  zip.file('xl/workbook.xml',before.replace(/<definedNames>[\s\S]*?<\/definedNames>/,'').replace('</workbook>',names+'</workbook>'))
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const source=spreadsheetConnector(file,LIST)
  await source.write([{op:'remove',id:'A2'}])
  const after=await zipText(file,'xl/workbook.xml')
  assert.ok(after.includes(other)); assert.ok(after.includes(list.replace('$D$5','$D$4')))
  assert.match(await zipText(file,'xl/worksheets/sheet1.xml'),/<autoFilter ref="A1:D4"/)
})

test('a checked copy cannot change calculation mode or a defined name’s sheet scope or visibility',async work=>{
  const file=await book(work,ROWS,wb=>wb.definedNames.add('List!$B$2','OutsideName'))
  const source=spreadsheetConnector(file,LIST)
  const original=readFileSync(file)
  for(const corrupt of [
    xml=>xml.replace('<calcPr','<calcPr calcMode="manual"'),
    xml=>xml.replace('name="OutsideName"','name="OutsideName" localSheetId="0"'),
    xml=>xml.replace('name="OutsideName"','name="OutsideName" hidden="1"'),
  ]) {
    await assert.rejects(source.write([{op:'set',id:'A1',fields:{qty:6}}],{async tamper(copy){
      const zip=await JSZip.loadAsync(readFileSync(copy)), part='xl/workbook.xml'
      const xml=await zip.file(part).async('string'), changed=corrupt(xml)
      assert.notEqual(changed,xml)
      zip.file(part,changed); writeFileSync(copy,await zip.generateAsync({type:'nodebuffer'}))
    }}),error=>error.code==='check-failed' && error.details.parts.includes(say('write.partBeyondRecalculation',{part:'xl/workbook.xml'})))
    assert.deepEqual(readFileSync(file),original)
  }
})

test('inline rich text keeps quoted runs, digits and spaces, with phonetic annotations excluded',async work=>{
  const file=await book(work,ROWS),zip=await JSZip.loadAsync(readFileSync(file))
  const part='xl/worksheets/sheet1.xml', xml=await zip.file(part).async('string')
  const rich='<c r="B2" t="inlineStr"><is><r><rPr><b/></rPr><t>Part &quot;A&quot;</t></r><r><t xml:space="preserve"> </t></r><r><t>42</t></r><rPh sb="0" eb="1"><t>reading</t></rPh></is></c>'
  const changed=xml.replace(/<c r="B2"[^>]*>[\s\S]*?<\/c>/,rich)
  assert.notEqual(changed,xml);zip.file(part,changed)
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  assert.equal((await spreadsheetConnector(file,LIST).read())[0].fields.name,'Part "A" 42')
})

test('finds an unnamed table enclosing all fields, checks its header flag and leaves other tables alone', async work=>{
  const file=await book(work,[],(_wb,sheet)=>{
    sheet.addTable({name:'Left',ref:'A3',headerRow:true,columns:[{name:'Other'}],rows:[['Old']]})
    sheet.addTable({name:'ItemsTable',ref:'C3',headerRow:true,columns:[{name:'Code'},{name:'Name'},{name:'Free notes'}],rows:[['A1','One','my note'],['A2','Two',null]]})
  })
  const definition={sheet:'List',headerRow:3,identifier:'id',fields:{id:{column:'Code',type:'text'},name:{column:'Name',type:'text'}}}
  const source=spreadsheetConnector(file,definition)
  assert.deepEqual((await source.discover()).columns,{Code:'C',Name:'D'}); assert.equal((await source.discover()).list,'C:E')
  assert.deepEqual(await source.read(),[{id:'A1',fields:{id:'A1',name:'One'}},{id:'A2',fields:{id:'A2',name:'Two'}}])
  await source.write([{op:'add',fields:{id:'A3',name:'Three'}}])
  const view=await inspect(file)
  assert.equal(view.features['table:Left'],'A3:A4'); assert.equal(view.features['table:ItemsTable'],'C3:E6')
  const zip=await JSZip.loadAsync(readFileSync(file)),part='xl/tables/table2.xml'
  const xml=await zip.file(part).async('string')
  zip.file(part,xml.replace(/(<table\b[^>]*?)\sheaderRowCount="1"/,'$1 headerRowCount="0"'))
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const hidden=spreadsheetConnector(file,{...definition,table:'ItemsTable'})
  await assert.rejects(hidden.read(),{code:'contract',message:say('contract.tableNoHeader',{table:'ItemsTable'})})
})

test('resolves boolean headers as shown, extends the inferred span to the left and exposes its mapped columns',async work=>{
  const file=await book(work,[['Notes',true,false],['my note',42,'OK'],[null,19,'Done']])
  const definition={sheet:'List',identifier:'n',fields:{n:{column:'TRUE',type:'number'},done:{column:'FALSE',type:'text'}}}
  const source=spreadsheetConnector(file,definition)
  assert.deepEqual((await source.discover()).columns,{TRUE:'B',FALSE:'C'}); assert.equal((await source.discover()).list,'A:C')
  const rows=[{id:42,fields:{n:42,done:'OK'}},{id:19,fields:{n:19,done:'Done'}}]
  assert.deepEqual(await source.read(),rows)
  assert.deepEqual(await source.inspectRows(readFileSync(file)),{rows,problems:[],snapshot:{42:JSON.stringify(rows[0].fields),19:JSON.stringify(rows[1].fields)},allowed:{},columns:{TRUE:'B',FALSE:'C'}})
  assert.deepEqual(await source.allowed(),{})
  await assert.rejects(source.write([{op:'remove',id:0}]),{code:'not-found',message:'No row for 0.'})
})

test('checks choice, numeric bounds, email and missing identifiers with field and row details',async work=>{
  const file=await book(work,[['Code','Stage','Amount','Email'],[null,'Other',-1,'no-at'],['A2','ENABLED',5,'a@b.c'],['A3','closed',5.5,'x @y.zz'],['A4','closed',0,'@b.c'],['A5','closed',3.75,'a@b']])
  const definition={sheet:'List',identifier:'code',fields:{code:{column:'Code',type:'text'},stage:{column:'Stage',type:'choice',allowed:['Enabled','Closed']},amount:{column:'Amount',type:'number',min:0,max:5,whole:true},mail:{column:'Email',type:'text',format:'email'}}}
  const source=spreadsheetConnector(file,definition)
  assert.deepEqual(await source.allowed(),{stage:['Enabled','Closed']})
  assert.deepEqual(await source.check(),[
    {row:2,id:null,field:'stage',problem:say('problems.notAllowed',{allowed:'Enabled, Closed'})}, {row:2,id:null,field:'amount',problem:P.notNumber},
    {row:2,id:null,field:'mail',problem:P.notEmail}, {row:2,id:null,field:'code',problem:P.required},
    {row:4,id:'A3',field:'amount',problem:P.notNumber}, {row:4,id:'A3',field:'mail',problem:P.notEmail},
    {row:5,id:'A4',field:'mail',problem:P.notEmail},
    {row:6,id:'A5',field:'amount',problem:P.notNumber}, {row:6,id:'A5',field:'mail',problem:P.notEmail},
  ])
  assert.deepEqual((await source.read()).map(row=>row.fields.stage),['Other','Enabled','Closed','Closed','Closed'])
})

test('creates and clears a field hyperlink on a set and carries the expected link into an added record',async work=>{
  const file=await book(work,[['Code','Email'],['A1','one@example.org']])
  const definition={sheet:'List',identifier:'id',fields:{id:{column:'Code',type:'text'},email:{column:'Email',type:'text',link:'mailto'}}}
  const source=spreadsheetConnector(file,definition)
  await source.write([{op:'set',id:'A1',fields:{email:'two@example.org'}},{op:'add',fields:{id:'A2',email:'three@example.org'}}])
  const first=await inspect(file)
  assert.equal(first.cells['List!B2'].link,'mailto:two@example.org'); assert.equal(first.cells['List!B3'].link,'mailto:three@example.org')
  const getRels=()=>zipText(file,'xl/worksheets/_rels/sheet1.xml.rels')
  const before=await getRels()
  await source.write([{op:'set',id:'A1',fields:{email:'two@example.org'}}])
  assert.equal(await getRels(),before)
  await source.write([{op:'set',id:'A1',fields:{email:null}},{op:'add',fields:{id:'A3'}}])
  assert.equal((await inspect(file)).cells['List!B2']?.link??null,null)
  await source.write([{op:'remove',id:'A1'},{op:'remove',id:'A2'},{op:'remove',id:'A3'}])
  assert.deepEqual(await source.read(),[])
})

test('row moves detect chart, pivot, threaded-comment and cross-list rule dependencies',async work=>{
  const file=await book(work,ROWS),bytes=readFileSync(file)
  const sheetPart='xl/worksheets/sheet1.xml'
  const relPart='xl/worksheets/_rels/sheet1.xml.rels'
  const threadZip=zip=>{
    zip.file(relPart,'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="thread" Type="schemas/threadedComment" Target="../threadedComments/thread.xml"/></Relationships>')
    zip.file('xl/threadedComments/thread.xml','<threadedComments><threadedComment ref="C4"/></threadedComments>')
  }
  for(const [what,ref,modify] of [
    ['reference','List!$C$4',zip=>zip.file('xl/charts/chart17.xml','<c:chart><c:f>List!$C$4</c:f></c:chart>')],
    ['reference','B3:D3',zip=>zip.file('xl/pivotCache/pivotCacheDefinition12.xml','<pivotCacheDefinition><worksheetSource sheet="List" ref="B3:D3"/></pivotCacheDefinition>')],
    ['thread','C4',threadZip],
    ['rule','List!D2:E4',async zip=>zip.file(sheetPart,(await zip.file(sheetPart).async('string')).replace('</worksheet>','<conditionalFormatting sqref="D2:E4"><cfRule priority="1" type="expression"><formula>1</formula></cfRule></conditionalFormatting></worksheet>'))],
  ]) {
    const zip=await JSZip.loadAsync(bytes)
    await modify(zip)
    writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
    const source=spreadsheetConnector(file,LIST),before=readFileSync(file)
    await assert.rejects(source.write([{op:'remove',id:'A2'}]),error=>{
      assert.equal(error.code,'cant-move');assert.equal(error.details.what,what);assert.equal(error.details.ref,ref)
      const sourceLabel=say(ref==='List!$C$4'?'moves.chart':'moves.pivotTable')
      const why=what==='reference'?say('moves.reference',{what:sourceLabel,ref}):
        what==='thread'?say('moves.thread',{ref}):
        say('moves.ruleOutsideColumns',{what:say('moves.colourRule',{range:ref})})
      assert.equal(error.message,say('moves.cantRemove',{reason:why}));assert.equal(error.ref.key,'officeFiles:spreadsheet.moves.cantRemove')
      if(what==='reference') assert.equal(error.details.from,sourceLabel)
      return true
    })
    assert.deepEqual(readFileSync(file),before)
  }
})

test('a checker detects added and removed package parts and changes to non-hyperlink sheet relationships',async work=>{
  const file=await book(work,ROWS,(_wb,sheet)=>{sheet.getCell('B2').note='Important'})
  const source=spreadsheetConnector(file,LIST),original=readFileSync(file)
  const rel='xl/worksheets/_rels/sheet1.xml.rels'
  for(const [part,alter] of [
    [say('write.partAdded',{part:'custom/binary.bin'}),zip=>zip.file('custom/binary.bin',Buffer.from([0,4,8]),{createFolders:false})],
    [say('write.partRemoved',{part:'docProps/core.xml'}),zip=>zip.remove('docProps/core.xml')],
    [say('write.partBeyondLinks',{part:rel}),async zip=>zip.file(rel,(await zip.file(rel).async('string')).replace('</Relationships>','<Relationship Id="extra" Type="example/metadata" Target="/existing.xml"/></Relationships>'))],
  ]){
    await assert.rejects(source.write([{op:'set',id:'A1',fields:{qty:8}}],{async tamper(copy){
      const zip=await JSZip.loadAsync(readFileSync(copy))
      await alter(zip);writeFileSync(copy,await zip.generateAsync({type:'nodebuffer'}))
    }}),e=>e.code==='check-failed' && e.details.parts.includes(part))
    assert.deepEqual(readFileSync(file),original)
  }
})

test('a sheet with inline strings gains one non-colliding shared-string relationship and content type on write',async work=>{
  const wb=new ExcelJS.Workbook(),sheet=wb.addWorksheet('List')
  sheet.addRows(ROWS)
  const file=join(work,'inline.xlsx')
  const zip=await JSZip.loadAsync(await wb.xlsx.writeBuffer({useSharedStrings:false}))
  const rel='xl/_rels/workbook.xml.rels', types='[Content_Types].xml'
  const relationships=(await zip.file(rel).async('string')).replace(/<Relationship\b[^>]*\/sharedStrings"[^>]*\/>/g,'')
  zip.file(rel,relationships.replace('</Relationships>','<Relationship Id="rIdS1" Type="example/extra" Target="extra.xml"/></Relationships>'))
  zip.file(types,(await zip.file(types).async('string')).replace(/<Override\b[^>]*PartName="\/xl\/sharedStrings.xml"[^>]*\/>/,''))
  if(zip.file('xl/sharedStrings.xml')){
    const shared=[...(await zip.file('xl/sharedStrings.xml').async('string')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m=>m[1])
    const xml=await zip.file('xl/worksheets/sheet1.xml').async('string')
    zip.file('xl/worksheets/sheet1.xml',xml.replace(/<c ([^>]*?)t="s"([^>]*)><v>(\d+)<\/v><\/c>/g,(_m,a,b,n)=>'<c '+a+'t="inlineStr"'+b+'><is>'+shared[Number(n)]+'</is></c>'))
    zip.remove('xl/sharedStrings.xml')
  }
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const c=spreadsheetConnector(file,LIST)
  assert.deepEqual(await ids(c),['A1','A2','A3','A4'])
  await c.write([{op:'set',id:'A1',fields:{name:'Changed text'}}])
  assert.equal((await c.read())[0].fields.name,'Changed text')
  assert.match(await zipText(file,rel),/<Relationship Id="rIdS2"[^>]*\/sharedStrings" Target="sharedStrings.xml"\/>/)
  assert.match(await zipText(file,types),/PartName="\/xl\/sharedStrings.xml" ContentType="application\/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings\+xml"/)
})

test('T-U-030 preserves case-insensitive identifier identity for unicode and surrounding spaces, with stale sibling reads rejected',async work=>{
  const file=await book(work,[H,['ß','Sharp'],['SS','Double'],[' A2 ','Spaces']])
  const old=spreadsheetConnector(file,LIST), active=spreadsheetConnector(file,LIST)
  assert.deepEqual(await old.check(),[])
  await old.read()
  const newer=await book(work,[H,['ß','Sharp'],['SS','Double'],[' A2 ','Externally changed']],()=>{},'other.xlsx')
  cpSync(newer,file)
  await active.read()
  await active.write([{op:'set',id:' a2',fields:{name:'Clean'}},{op:'set',id:'ss',fields:{name:'Double S'}}])
  assert.deepEqual((await active.read()).map(r=>r.fields.name),['Sharp','Double S','Clean'])
  await assert.rejects(old.write([{op:'remove',id:'ss'}]),{code:'changed-since'})
})

test('choice values from another sheet omit blank cells, trim text and retain numerical zero',async work=>{
  const file=await book(work,[['Code','Status'],['A1','shelf']],wb=>{
    const lookup=wb.addWorksheet('Choices')
    lookup.addRows([['  Shelf  '],[],[0],['Done'],[]])
  })
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'code',fields:{code:{type:'text',column:'Code'},status:{type:'choice',column:'Status',allowedFrom:{sheet:'Choices',range:'A1:A5'}}}})
  assert.deepEqual(await c.allowed(),{status:['Shelf','0','Done']})
  assert.equal((await c.read())[0].fields.status,'Shelf')
})
test('blank-row layout warnings do not stop a valid edit to a visible row or reveal a hidden row',async work=>{
  const file=await book(work,[H,['A1','Original',1],[],['A2','Hidden',2]])
  const c=spreadsheetConnector(file,{...LIST,end:'blank-row'})
  await c.write([{op:'set',id:'a1',fields:{qty:42}}])
  assert.deepEqual((await c.read()).map(r=>[r.id,r.fields.qty]),[['A1',42]])
  assert.deepEqual(await c.check(),[{row:4,id:'A2',problem:P.hidden}])
})
test('rejects unrecognised suffix and prefix names, missing content types, and missing workbook overrides',async work=>{
  const file=await book(work,ROWS),original=readFileSync(file)
  const normal='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
  for(const xml of [null,'<Types/>','<Types><Override ContentType="'+normal+'"/></Types>',
    '<Types><Override PartName="/other/xl/workbook.xml" ContentType="'+normal+'"/></Types>',
    '<Types><Override PartName="/xl/workbook.xml.bak" ContentType="'+normal+'"/></Types>']){
    const zip=await JSZip.loadAsync(original)
    if(xml===null) zip.remove('[Content_Types].xml'); else zip.file('[Content_Types].xml',xml)
    writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
    await assert.rejects(spreadsheetConnector(file,LIST).read(),{code:'contract',message:say('contract.notXlsx',{file:'f.xlsx'})})
  }
})

test('a numbered and an identified step report their distinct snapshot keys, including whitespace duplicates and numeric ids',async work=>{
  const file=await book(work,[['Number','Title'],[7,'First'],[7,'Second'],[42,'Forty-two']])
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'num',fields:{num:{column:'Number',type:'number'},name:{column:'Title',type:'text'}}})
  assert.deepEqual(await c.check(),[{id:7,row:2,field:'num',problem:P.duplicate},{id:7,row:3,field:'num',problem:P.duplicate}])
  assert.deepEqual(Object.keys(await c.snapshot()).sort(),['42','7 #1','7 #2'])
  await assert.rejects(c.write([{op:'remove',id:7}]),{code:'invalid-plan',details:{step:0,rows:[2,3]},message:say('plan.idOnManyRows',{step:say('plan.step',{number:1}),id:'7',identifier:'num',rows:'2, 3'})})
  await assert.rejects(c.write([{op:'remove',row:2},{op:'remove',row:2}]),{code:'invalid-plan',details:{step:1},message:say('plan.rowRemoved',{step:say('plan.step',{number:2}),row:2})})
  const fixed=await c.write([{op:'set',row:2,fields:{num:8}}])
  assert.deepEqual(fixed.changed.sort(),['7','7 #1','7 #2','8'])
  const renamed=await c.write([{op:'set',row:null,id:42,fields:{num:43}}])
  assert.deepEqual(renamed.changed,['42','43'])
  const added=await c.write([{op:'add',fields:{num:44,name:'New'}}])
  assert.deepEqual(added.changed,[44])
  const text=await book(work,[H,['  A1  ','First'],['a1','Second']],()=>{},'spaces.xlsx')
  assert.deepEqual(Object.keys(await spreadsheetConnector(text,LIST).snapshot()),['A1 #1','a1 #2'])
})

test('comments at both span edges follow a removal, outside notes stay at their addresses, and all original note text survives',async work=>{
  const file=await book(work,[],(_wb,sheet)=>{
    for(const [col,value] of [['J','Code'],['K','Name'],['L','Right']]) sheet.getCell(col+'11').value=value
    for(let i=0;i<4;i++){sheet.getCell('J'+(12+i)).value='R'+i;sheet.getCell('K'+(12+i)).value='Name '+i}
    for(const ref of ['I14','J14','L14','M14','J13','L13']) sheet.getCell(ref).note='Note at '+ref
    sheet.getRow(14).height=29;sheet.getRow(15).hidden=true
  })
  const c=spreadsheetConnector(file,{sheet:'List',headerRow:11,columns:'J:L',identifier:'id',fields:{id:{column:'Code',type:'text'},name:{column:'Name',type:'text'}}})
  await c.write([{op:'remove',id:'R1'}])
  const checked=await inspect(file)
  assert.deepEqual(checked.features['List:notes'],{I14:'Note at I14',J13:'Note at J14',L13:'Note at L14',M14:'Note at M14'})
  assert.deepEqual(checked.features['List:rows'],{'13':'height 29','14':'hidden'})
  assert.equal(checked.features['List:noteShapes'].split(' ').length,4)
})

test('an inferred list refuses a note beside a removed row and its numeric position stays unchanged',async work=>{
  const file=await book(work,ROWS,(_wb,sheet)=>{sheet.getCell('F3').note='Outside list'})
  const c=spreadsheetConnector(file,LIST),original=readFileSync(file)
  await assert.rejects(c.write([{op:'remove',id:'A1'}]),error=>{
    assert.equal(error.code,'cant-move');assert.deepEqual(error.details,{what:'note',ref:'F3'})
    assert.equal(error.message,"The row can't be removed: the note on F3, beside the list on a row that would move, would end up beside another row. Move the note into the list's columns.");return true
  })
  assert.deepEqual(readFileSync(file),original)
})

test('the independent checker reports the exact cell, expected contents, actual contents and unrelated changes',async work=>{
  const file=await book(work,ROWS),c=spreadsheetConnector(file,LIST),old=readFileSync(file)
  await assert.rejects(c.prepare([{op:'set',id:'A1',fields:{qty:10}}],{async tamper(copy){
    const zip=await JSZip.loadAsync(readFileSync(copy)),part='xl/worksheets/sheet1.xml'
    const xml=await zip.file(part).async('string')
    const changed=xml.replace(/(<c r="C2"[^>]*><v>)10(<\/v>)/,(_m,a,b)=>a+'99'+b).replace(/(<row r="1"[^>]*>)/,'$1<c r="G1" t="str"><v>Unrelated</v></c>')
    assert.notEqual(changed,xml);zip.file(part,changed);writeFileSync(copy,await zip.generateAsync({type:'nodebuffer'}))
  }}),error=>{
    assert.equal(error.code,'check-failed')
    assert.equal(error.message,say('write.notExact'))
    assert.deepEqual(error.details.cells,['List!C2: expected {"value":"10","kind":"number","formula":null,"link":null,"style":"styled","rich":null,"extra":null}, got {"value":"99","kind":"number","formula":null,"link":null,"style":"styled","rich":null,"extra":null}'])
    assert.deepEqual(error.details.elsewhere,['List!G1 (value)'])
    assert.deepEqual(error.details.features,[]);assert.deepEqual(error.details.parts,[])
    return true
  })
  assert.deepEqual(readFileSync(file),old)
})

test('the package check keeps all unrelated workbook relationships, content overrides and table properties',async work=>{
  const file=await book(work,[],(_wb,sheet)=>sheet.addTable({name:'Stock',ref:'A1',headerRow:true,columns:[{name:'Code'},{name:'Name'}],rows:[['A1','One'],['A2','Two']]}))
  const definition={sheet:'List',table:'Stock',identifier:'code',fields:{code:{column:'Code',type:'text'},name:{column:'Name',type:'text'}}}
  const c=spreadsheetConnector(file,definition),original=readFileSync(file)
  for(const [part,replace,label] of [
    ['xl/_rels/workbook.xml.rels',xml=>xml.replace('</Relationships>','<Relationship Id="new" Type="urn:metadata" Target="custom.xml"/></Relationships>'),'xl/_rels/workbook.xml.rels'],
    ['[Content_Types].xml',xml=>xml.replace('</Types>','<Override PartName="/custom.bin" ContentType="example/metadata"/></Types>'),'[Content_Types].xml'],
    ['xl/tables/table1.xml',xml=>xml.replace('<tableStyleInfo ','<tableStyleInfo unfold="true" '),say('write.partBeyondRange',{part:'xl/tables/table1.xml'})],
  ]) {
    await assert.rejects(c.prepare([{op:'set',id:'A1',fields:{name:'Changed'}}],{async tamper(copy){
      const zip=await JSZip.loadAsync(readFileSync(copy)),xml=await zip.file(part).async('string'), changed=replace(xml)
      assert.notEqual(changed,xml)
      zip.file(part,changed);writeFileSync(copy,await zip.generateAsync({type:'nodebuffer'}))
    }}),e=>{
      assert.equal(e.code,'check-failed')
      assert.equal(e.message,say('write.otherParts'))
      assert.deepEqual(e.details,{parts:[label]})
      return true
    })
    assert.deepEqual(readFileSync(file),original)
  }
})

test('append refuses a merge overlapping the target row at each list edge and allows adjacent outside merges',async work=>{
  for(const [merge,allowed] of [['A4:B4',false],['D4:E4',false],['C4:C5',false],['E4:G4',true],['B5:D5',true]]){
    const file=await book(work,[['Outside','Code','Name','Notes'],[null,'A1','One'],[null,'A2','Two']],(_wb,sheet)=>sheet.mergeCells(merge),merge.replace(':','-')+'.xlsx')
    const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',columns:'B:D',fields:{id:{column:'Code',type:'text'},name:{column:'Name',type:'text'}}})
    const pending=c.prepare([{op:'add',fields:{id:'A3',name:'Three'}}])
    if(allowed) {const p=await pending;p.discard()}
    else await assert.rejects(pending,{code:'no-room',details:{row:4},message:say('room.noRoomWhy',{row:4,why:say('room.merged',{range:merge})})})
  }
})
test('an existing formula in an append slot must be exactly the one the preceding row carries down',async work=>{
  for(const [formula,allowed] of [['B4*2',true],['B4*3',false]]){
    const f=await book(work,[['Code','Qty','Total'],['A1',1,{formula:'B2*2',result:2}],['A2',2,{formula:'B3*2',result:4}],[null,null,{formula,result:0}]],()=>{},allowed?'good.xlsx':'wrong.xlsx')
    const def={sheet:'List',identifier:'id',fields:{id:{column:'Code',type:'text'},qty:{column:'Qty',type:'number'}}}
    const c=spreadsheetConnector(f,def),p=c.prepare([{op:'add',fields:{id:'A3',qty:3}}])
    if(allowed){(await p).commit();assert.equal((await inspect(f)).cells['List!C4'].formula,'B4*2')}
    else await assert.rejects(p,{code:'no-room',details:{row:4},message:say('room.noRoomWhy',{row:4,why:'C4'})})
  }
})

test('reads scalar cell types, contract rounding, empty list items and formula errors exactly as declared',async work=>{
  const path=await book(work,[['Id','Text','Rounded','Exact','Date','Entries','Flag','Error'],
    [true,41,4.5678,4.5678,60,' a ; ; b ; ',false,{error:'#N/A'}],
    [false,0,0,0,61,'',true,{error:'#DIV/0!'}]])
  const def={sheet:'List',identifier:'id',fields:{id:{column:'Id',type:'yesno'},text:{column:'Text',type:'text'},rounded:{column:'Rounded',type:'number',decimals:2},exact:{column:'Exact',type:'number'},date:{column:'Date',type:'date'},entries:{column:'Entries',type:'list',separator:';'},flag:{column:'Flag',type:'yesno'},error:{column:'Error',type:'text'}}}
  const c=spreadsheetConnector(path,def)
  assert.deepEqual(await c.read(),[
    {id:'true',fields:{id:true,text:'41',rounded:4.57,exact:4.5678,date:60,entries:['a','b'],flag:false,error:'#N/A'}},
    {id:'false',fields:{id:false,text:'0',rounded:0,exact:0,date:'1900-03-01',entries:null,flag:true,error:'#DIV/0!'}},
  ])
  assert.deepEqual(await c.check(),[{row:2,id:'true',field:'date',problem:P.notDate}])
})
test('T-U-030 rejects a contract with zero or ambiguous columns and includes the precise header addresses',async work=>{
  const empty=await book(work,[])
  await assert.rejects(spreadsheetConnector(empty,LIST).read(),{code:'contract',message:say('contract.columnsMissing',{columns:'ID, Name, Qty, Due'}),details:{missing:['ID','Name','Qty','Due']}})
  const file=await book(work,[['ID','Name','ID','Name']])
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',fields:{id:{column:'ID',type:'text'},name:{column:'Name',type:'text'}}})
  const twice=['"ID" (A1, C1)','"Name" (B1, D1)']
  await assert.rejects(c.read(),{code:'contract',details:{twice},message:say('contract.columnHeadedTwice',{columns:twice.join(' and ')})})
})

test('a formula is a summary only when it references a different row of this sheet and is not carried from a neighbour',async work=>{
  const results=[
    ['C4',false],['List!C4',false],['Other!C3',false],['Other!C3:C4',false],
    ['C3',true],['List!C3',true],['C3:C4',true],['C4:C5',true],['List!C3:C4',true],
  ]
  for(const [i,[formula,summary]] of results.entries()){
    const file=await book(work,[H,['A1','First',2],[null,'Total',{formula:'SUM(C2:C2)',result:2}],['After','Label',{formula,result:2}]],wb=>wb.addWorksheet('Other'),'summary-'+i+'.xlsx')
    const c=spreadsheetConnector(file,LIST)
    assert.deepEqual(await ids(c),summary?['A1']:['A1',null,'After'],formula)
    assert.deepEqual(await c.check(),summary?[]:[{row:3,id:null,field:'id',problem:P.required}],formula)
  }
})

test('a remote-visible region receives no copied formulas, while each boundary column moves its relative and fixed targets',async work=>{
  const file=await book(work,[],(wb,ws)=>{
    ws.addRows([['Outer','Left','Code','Name','Right'],[null,{formula:'D2',result:'One'},'A1','One',{formula:'D2',result:'One'}],[null,{formula:'D3',result:'Two'},'A2','Two',{formula:'D3',result:'Two'}]])
    const other=wb.addWorksheet('Other')
    other.getCell('B3').value={formula:'"OTHER"',result:'OTHER'}
    other.getCell('E3').value={formula:'"KEEP"',result:'KEEP'}
  })
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',columns:'B:E',fields:{id:{column:'Code',type:'text'},name:{column:'Name',type:'text'}}})
  await c.write([{op:'add',fields:{id:'A3',name:'Three'}}])
  const checked=await inspect(file)
  assert.equal(checked.cells['List!B4'].formula,'D4');assert.equal(checked.cells['List!E4'].formula,'D4')
  assert.equal(checked.cells['Other!B3'].formula,'"OTHER"');assert.equal(checked.cells['Other!E3'].formula,'"KEEP"')
})

test('by-position snapshot changes include two-digit duplicate and missing-row occurrences',async work=>{
  for(const id of ['A1',null]){
    const rows=Array.from({length:11},(_,index)=>[id,'Entry '+(index+1)])
    const file=await book(work,[H,...rows],()=>{},id?'twins.xlsx':'missing.xlsx')
    const c=spreadsheetConnector(file,LIST)
    await c.check()
    const result=await c.write([{op:'remove',row:11}])
    const prefix=id?'A1 #':'#'
    assert.deepEqual(result.changed.sort(),[prefix+'10',prefix+'11'])
    assert.equal((await c.read()).length,10)
  }
})

test('a distinct table reaching across explicit list columns prevents only moves on its own rows',async work=>{
  for(const [row,overlaps] of [[3,true],[6,false]]){
    const file=await book(work,[['Outside','Code','Name'],[null,'A1','One'],[null,'A2','Two'],[null,'A3','Three']],(_wb,sheet)=>{
      sheet.addTable({name:'Beside',ref:'C'+row,headerRow:true,columns:[{name:'Extra'},{name:'Price'}],rows:[['Paper',2]]})
    },'crossing-'+row+'.xlsx')
    const source=spreadsheetConnector(file,{sheet:'List',end:'blank-row',columns:'B:C',identifier:'id',fields:{id:{column:'Code',type:'text'},name:{column:'Name',type:'text'}}})
    const pending=source.prepare([{op:'remove',id:'A1'}])
    if(overlaps) await assert.rejects(pending,{code:'cant-move',details:{what:'table',ref:'Beside'},message:say('moves.cantRemove',{reason:say('moves.table',{table:'Beside'})})})
    else (await pending).discard()
  }
})

test('an inferred table has a definite end, and only its mapped, unique header row is eligible',async work=>{
  const file=await book(work,[],(_wb,sheet)=>{
    sheet.addTable({name:'First',ref:'A2',headerRow:true,columns:[{name:'Misc'}],rows:[['XX']]})
    sheet.addTable({name:'Inventory',ref:'D2',headerRow:true,columns:[{name:' Name '},{name:'Code'}],rows:[['One','A1'],['Two','A2']]})
    sheet.getCell('E6').value='Outside';sheet.getCell('D6').value='outside the table'
  })
  const definition={sheet:'List',headerRow:2,identifier:'id',fields:{name:{type:'text',column:'Name'},id:{type:'text',column:'Code'}}}
  const src=spreadsheetConnector(file,definition)
  assert.deepEqual(await ids(src),['A1','A2'])
  assert.deepEqual(await ids(spreadsheetConnector(file,{...definition,columns:'D:E'})),['A1','A2','Outside'])
})

test('checks each exact email and numeric boundary and reports every invalid row',async work=>{
  const mails=['many@north.example','@bad@north.example','ok@north.example@','two @north.example','x@y.z']
  const nums=[3,4,2,0,1]
  const file=await book(work,[['Code','Email','Qty'],...mails.map((mail,i)=>['P'+i,mail,nums[i]])])
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',fields:{id:{type:'text',column:'Code'},email:{type:'text',column:'Email',format:'email'},qty:{type:'number',column:'Qty',min:1,max:3,whole:true}}})
  assert.deepEqual(await c.check(),[
    {id:'P1',row:3,field:'email',problem:P.notEmail},{id:'P1',row:3,field:'qty',problem:P.notNumber},
    {id:'P2',row:4,field:'email',problem:P.notEmail},
    {id:'P3',row:5,field:'email',problem:P.notEmail},{id:'P3',row:5,field:'qty',problem:P.notNumber}
  ])
})

test('a malformed contract fails at the connector boundary before file access',async work=>{
  for(const field of [{sheet:3},{identifier:null},{fields:[]}]) {
    assert.throws(()=>spreadsheetConnector(join(work,'absent.xlsx'),{...LIST,...field}),{code:'contract',message:say('contract.needsSheet')})
  }
})
test('a table cannot expand into occupied space underneath its Total Row',async work=>{
  const file=await totalsTable(work),zip=await JSZip.loadAsync(readFileSync(file))
  const part='xl/worksheets/sheet1.xml',sheet=await zip.file(part).async('string')
  zip.file(part,sheet.replace('</sheetData>','<row r="6"><c r="B6"><v>22</v></c></row></sheetData>'))
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const c=spreadsheetConnector(file,{...LIST,table:'Items'})
  await assert.rejects(c.prepare([{op:'add',fields:{id:'A4',name:'Four',qty:4}}]),{code:'no-room',details:{row:6},message:say('room.noRoomWhy',{row:6,why:say('room.underTotalRow')})})
})

test('T-U-042 a Total Row never takes over the look of the row under it: a hidden row, or one with a height of its own, refuses the add',async work=>{
  // Excel would push that row down; the engine moves only the Total Row, so it would put its own
  // height and hidden state over the row's, a row outside the list.
  for (const look of [' hidden="1"',' ht="30" customHeight="1"']) {
    const file=await totalsTable(work),zip=await JSZip.loadAsync(readFileSync(file))
    const part='xl/worksheets/sheet1.xml',sheet=await zip.file(part).async('string')
    zip.file(part,sheet.replace('</sheetData>',`<row r="6"${look}/></sheetData>`))
    writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
    const old=readFileSync(file),c=spreadsheetConnector(file,{...LIST,table:'Items'})
    await assert.rejects(c.prepare([{op:'add',fields:{id:'A4',name:'Four',qty:4}}]),{code:'no-room',details:{row:6},message:say('room.noRoomWhy',{row:6,why:say('room.underTotalRowLook')})})
    assert.deepEqual(readFileSync(file),old)
  }
})

test('header text that is also an Object property has its ordinary spreadsheet meaning',async work=>{
  const file=await book(work,[['Code','__proto__','constructor'],['A','Blue','Crew']])
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'code',fields:{code:{type:'text',column:'Code'},colour:{type:'text',column:'__proto__'},team:{type:'text',column:'constructor'}}})
  assert.deepEqual(await c.read(),[{id:'A',fields:{code:'A',colour:'Blue',team:'Crew'}}])
})

test('moving a shared-formula group keeps every follower and a different sheet with the same name prefix',async work=>{
  const file=await book(work,[['ID','Name','Calc'],['P1','One'],['P2','Two'],['P3','Three']],(wb,sheet)=>{
    sheet.fillFormula('C2:C4','A2&"!"',['P1!','P2!','P3!'],'shared')
    wb.addWorksheet('List! archived').getCell('D3').value={formula:'22*3',result:66}
  })
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',fields:{id:{type:'text',column:'ID'},name:{type:'text',column:'Name'}}})
  await c.write([{op:'set',id:'P3',fields:{name:'Third'}},{op:'remove',id:'P1'},{op:'add',fields:{id:'P4',name:'Four'}}])
  const {cells}=await inspect(file)
  assert.deepEqual(['C2','C3','C4'].map(k=>cells['List!'+k].formula),['A2&"!"','A3&"!"','A4&"!"'])
  assert.equal(cells['List! archived!D3'].formula,'22*3')
  assert.deepEqual(await ids(c),['P2','P3','P4'])
})

test('supports an Excel table by either its internal name or its display name, and rejects one without a valid range',async work=>{
  const file=await totalsTable(work),zip=await JSZip.loadAsync(readFileSync(file)),part='xl/tables/table1.xml'
  const original=await zip.file(part).async('string')
  const named=original.replace('displayName="Items"','displayName="FriendlyInventory"')
  assert.notEqual(original,named)
  zip.file(part,named);writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  for(const table of ['Items','FriendlyInventory']) assert.deepEqual(await ids(spreadsheetConnector(file,{...LIST,table})),['A1','A2','A3'])
  assert.deepEqual((await spreadsheetConnector(file,{...LIST,table:'FriendlyInventory'}).discover()).tables,['Items'])
  zip.file(part,named.replace('name="Items"',''));writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  assert.deepEqual((await spreadsheetConnector(file,{...LIST,table:'FriendlyInventory'}).discover()).tables,['FriendlyInventory'])
  zip.file(part,named.replace('ref="A1:D5"','ref="invalid"'));writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  await assert.rejects(spreadsheetConnector(file,{...LIST,table:'FriendlyInventory'}).read(),{code:'contract',message:say('contract.tableMissing',{table:'FriendlyInventory',sheet:'List'})})
})
test('by-position eligibility excludes an unrelated required column, an invalid identifier format and rows above the list',async work=>{
  const file=await book(work,[['Code','Required'],['invalid','Present'],['good@north.example',null],[null,'Missing identifier']])
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'code',fields:{code:{column:'Code',type:'text',format:'email'},required:{column:'Required',type:'text',required:true}}})
  assert.deepEqual(await c.check(),[
    {id:'invalid',row:2,field:'code',problem:P.notEmail},
    {id:'good@north.example',row:3,field:'required',problem:P.required},
    {id:null,row:4,field:'code',problem:P.required}
  ])
  for(const row of [1,2,3]) await assert.rejects(c.prepare([{op:'remove',row}]),{code:'invalid-plan',message:say('plan.rowNotFixable',{step:say('plan.step',{number:1}),row,identifier:'code'})})
  const prep=await c.prepare([{op:'remove',row:4}]);prep.discard()
})

test('discarding an empty checked plan removes its private sibling copy and preserves the original',async work=>{
  const file=await book(work,ROWS),c=spreadsheetConnector(file,LIST)
  const before=readFileSync(file)
  let checkedCopy
  const p=await c.prepare([],{tamper(copy){checkedCopy=copy}})
  assert.match(checkedCopy,/\.tmp\.xlsx$/)
  assert.equal(lstatSync(checkedCopy).mode & 0o777,0o600)
  assert.deepEqual(readFileSync(checkedCopy),before)
  p.discard()
  assert.equal(existsSync(checkedCopy),false)
  assert.deepEqual(readFileSync(file),before)
})
test('a standalone internal link and visible text beside a moved row produce the exact recovery message',async work=>{
  for(const text of [null,'A'.repeat(47)]){
    const file=await book(work,ROWS,(_wb,sheet)=>{if(text) sheet.getCell('G3').value=text},text?'text.xlsx':'link.xlsx')
    if(!text){
      const zip=await JSZip.loadAsync(readFileSync(file)),part='xl/worksheets/sheet1.xml',xml=await zip.file(part).async('string')
      zip.file(part,xml.replace('</worksheet>','<hyperlinks><hyperlink ref="G3" location="List!B2"/></hyperlinks></worksheet>'))
      writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
    }
    const content=text?say('moves.besideValue',{value:text.slice(0,40)}):say('moves.besideLink')
    await assert.rejects(spreadsheetConnector(file,LIST).prepare([{op:'remove',id:'A1'}]),{code:'cant-move',details:{what:'beside',ref:'List!G3'},message:say('moves.cantRemove',{reason:say('moves.beside',{cell:'G3',what:content})})})
  }
})
test('stale by-position checks reject mixed plans before preparing a copy and distinguish an ordinary outdated read',async work=>{
  const file=await book(work,[H,['A','One'],['A','Two'],['B','Three']])
  const c=spreadsheetConnector(file,LIST)
  assert.equal((await c.check()).length,2)
  const source=spreadsheetConnector(file,LIST)
  const old=await source.read()
  assert.equal(old[1].id,'A')
  await variant(file,file,async v=>v.set('xl/sharedStrings.xml',(await v.get('xl/sharedStrings.xml')).replace('Three','Changed from Excel')))
  await assert.rejects(c.prepare([{op:'set',id:'B',fields:{name:'New'}},{op:'remove',row:2}]),{code:'changed-since',message:say('write.changedSinceCheck')})
  await assert.rejects(source.prepare([{op:'set',id:'B',fields:{name:'New'}}]),{code:'changed-since',message:say('write.changedSinceRead')})
  assert.equal(readdirSync(work).length,1)
})

test('setting an identifier to its own spelling is allowed and a collision reports the conflicting identifier exactly',async work=>{
  const file=await book(work,ROWS),c=spreadsheetConnector(file,LIST)
  const op=await c.prepare([{op:'set',id:'A1',fields:{id:'A1'}}])
  op.discard()
  for(const step of [{op:'set',id:'A1',fields:{id:'a2'}},{op:'add',fields:{id:'a2',name:'Duplicate'}}])
    await assert.rejects(c.prepare([step]),{code:'duplicate',message:say('plan.alreadyThere',{id:'a2'})})
})

test('a blank identifier next to a carried formula is data, and a solitary total formula ends the list',async work=>{
  const def={sheet:'List',identifier:'id',fields:{id:{column:'Code',type:'text'},name:{column:'Name',type:'text'}}}
  const formula=ref=>({formula:ref+'&"!"',result:'word!'})
  for(const [name,rows,idsExpected] of [
    ['isolated',[['P1','First'],[null,'Summary',formula('B3')]],['P1']],
    ['formula-above',[['P1','First',formula('B2')],[null,'Needs code',formula('B3')]],['P1',null]],
    ['formula-below',[[null,'Needs code',formula('B2')],[null,null,formula('B3')]], [null]],
    ['formula-both',[['P1','First',formula('B2')],[null,'Needs code',formula('B3')],[null,null,formula('B4')]],['P1',null]],
  ]){
    const file=await book(work,[['Code','Name','Calc'],...rows],()=>{},name+'.xlsx')
    const c=spreadsheetConnector(file,def)
    assert.deepEqual(await ids(c),idsExpected,name)
    const missing=idsExpected.indexOf(null)
    assert.deepEqual(await c.check(),missing===-1?[]:[{row:missing+2,id:null,field:'id',problem:P.required}],name)
  }
})

test('a column containing formulas and empty cells is still a formula column, and blank entries in allowed ranges stay out of choices',async work=>{
  const file=await book(work,[['Code','Cost','Status'],['A1',{formula:'3+1',result:4},' one '],['A2',null,'Other']],wb=>{
    const sheet=wb.addWorksheet('Allowed')
    sheet.getCell('A1').value='One';sheet.getCell('A2').value='';sheet.getCell('A4').value='Two'
  })
  const fields={id:{type:'text',column:'Code'},state:{type:'choice',column:'Status',allowedFrom:{sheet:'Allowed',range:'A1:A4'}}}
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',fields})
  assert.deepEqual(await c.allowed(),{state:['One','Two']})
  assert.equal((await c.read())[0].fields.state,'One')
  const withFormula=spreadsheetConnector(file,{sheet:'List',identifier:'id',fields:{...fields,cost:{type:'number',column:'Cost'}}})
  await assert.rejects(withFormula.read(),{code:'contract',details:{column:'Cost'},message:say('contract.formulaColumn',{column:'Cost'})})
})

test('a structural move refuses a malformed defined name or worksheet rule with a missing range',async work=>{
  const file=await book(work,ROWS),original=readFileSync(file)
  for(const [part,tag,before,message] of [
    ['xl/workbook.xml','<definedNames><definedName>List!$C$3</definedName></definedNames>','</workbook>',say('contract.definedNameUnnamed')],
    ['xl/worksheets/sheet1.xml','<extLst><ext><x14:dataValidations><x14:dataValidation type="list"><xm:f>C3</xm:f></x14:dataValidation></x14:dataValidations></ext></extLst>','</worksheet>',say('contract.ruleMissingRange',{sheet:'List'})],
  ]){
    const zip=await JSZip.loadAsync(original),xml=await zip.file(part).async('string')
    zip.file(part,xml.replace(before,tag+before))
    const injected=await zip.generateAsync({type:'nodebuffer'});writeFileSync(file,injected)
    await assert.rejects(spreadsheetConnector(file,LIST).prepare([{op:'remove',id:'A1'}]),{code:'contract',message})
    assert.deepEqual(readFileSync(file),injected)
  }
})

test('adjacent unowned tables outside either mapped column never set the list bounds',async work=>{
  const source={sheet:'List',headerRow:2,identifier:'id',fields:{id:{column:'ID',type:'text'},name:{column:'Name',type:'text'}}}
  for(const [addr,labels] of [['B2',['ID']],['D2',['Name']],['B5',['Unrelated','Price','Other']]]){
    const file=await book(work,[],(_wb,sheet)=>{
      sheet.getCell('B2').value='ID';sheet.getCell('D2').value='Name'
      sheet.addTable({name:'SideList',ref:addr,headerRow:true,columns:labels.map(name=>({name})),rows:[labels.map(()=>1)]})
      for(const [row,id,name] of [[3,'A','First'],[4,'B','Second'],[7,'C','Third']]){
        sheet.getCell('B'+row).value=id;sheet.getCell('D'+row).value=name
      }
    },addr+'.xlsx')
    const c=spreadsheetConnector(file,source),result=await c.read()
    assert.ok(result.some(r=>r.id==='C'),addr)
    assert.deepEqual((await c.discover()).columns,{ID:'B',Name:'D'})
    assert.equal((await c.discover()).list,'B:D')
  }
})

test('the declared chart and pivot parts protect their referenced rows even with producer-specific names and prefixes',async work=>{
  const file=await book(work,ROWS),original=readFileSync(file)
  for(const [name,type,xml,label,ref] of [
    ['xl/charts/Unprefixed.xml','drawingml.chart','<chart><f>List!$C$3</f></chart>','A chart','List!$C$3'],
    ['xl/drawings/Revenue.xml','drawingml.chart','<chart:chart><chart:f>List!$C$3</chart:f></chart:chart>','A chart','List!$C$3'],
    ['xl/pivotCache/Supplier.xml','spreadsheetml.pivotCacheDefinition','<pivot:pivotCacheDefinition><pivot:worksheetSource ref="B3:C3" sheet="List"></pivot:worksheetSource></pivot:pivotCacheDefinition>','A pivot table','B3:C3'],
  ]){
    const zip=await JSZip.loadAsync(original),part='[Content_Types].xml',manifest=await zip.file(part).async('string')
    zip.file(name,xml)
    zip.file(part,manifest.replace('</Types>','<Override PartName="/'+name+'" ContentType="application/vnd.openxmlformats-officedocument.'+type+'+xml"/></Types>'))
    writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
    await assert.rejects(spreadsheetConnector(file,LIST).prepare([{op:'remove',id:'A1'}]),{code:'cant-move',details:{what:'reference',from:label,ref}})
  }
})

test('invalid numeric input survives a read for repair and rounding applies only to its numeric field',async work=>{
  const file=await book(work,[['Code','Qty','Note'],['A1','three',12.345],['A2',1.237,'text']])
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',fields:{id:{type:'text',column:'Code'},qty:{type:'number',column:'Qty',decimals:2},note:{type:'text',column:'Note',decimals:1}}})
  assert.deepEqual(await c.read(),[{id:'A1',fields:{id:'A1',qty:'three',note:'12.345'}},{id:'A2',fields:{id:'A2',qty:1.24,note:'text'}}])
  assert.deepEqual(await c.check(),[{row:2,id:'A1',field:'qty',problem:P.notNumber}])
})

test('adds, removes and adds again across the single remaining template row in one plan',async work=>{
  const file=await book(work,[],(_wb,sheet)=>{
    sheet.addTable({name:'Inventory',ref:'A1',headerRow:true,totalsRow:true,columns:[{name:'ID',totalsRowLabel:'Total'},{name:'Name'},{name:'Qty',totalsRowFunction:'sum'},{name:'Due'}],rows:[['A1','Pen',2,null],['A2','Paper',3,null]]})
  })
  const c=spreadsheetConnector(file,{...LIST,table:'Inventory'})
  const changed=await c.write([{op:'remove',id:'A1'},{op:'remove',id:'A2'},{op:'add',fields:{id:'A3',name:'New',qty:5}},{op:'add',fields:{id:'A4',name:'Last',qty:7}}])
  assert.deepEqual(changed.changed,['A1','A2','A3','A4'])
  assert.deepEqual(await ids(c),['A3','A4'])
  const {cells,features}=await inspect(file)
  assert.equal(features['table:Inventory'],'A1:D4')
  assert.equal(cells['List!A4'].value,'Total')
  assert.equal(cells['List!C4'].formula,'SUBTOTAL(109,Inventory[Qty])')
})

test('clearing text in a field with a user-authored hyperlink retains its original link',async work=>{
  const file=await book(work,ROWS,(_wb,sheet)=>{sheet.getCell('B2').value={text:'One',hyperlink:'https://example.com/kept'}})
  const c=spreadsheetConnector(file,LIST)
  await c.write([{op:'set',id:'A1',fields:{name:null}}])
  const cell=(await inspect(file)).cells['List!B2']
  assert.equal(cell.value,null)
  assert.equal(cell.link,'https://example.com/kept')
})

test('scalar values read the first cell of a named range and reject names that denote expressions',async work=>{
  const file=await book(work,ROWS),zip=await JSZip.loadAsync(readFileSync(file)),part='xl/workbook.xml'
  const xml=await zip.file(part).async('string')
  zip.file(part,xml.replace('</workbook>','<definedNames><definedName name="Band">List!$B$2:$B$4</definedName><definedName name="Computed">1+2</definedName></definedNames></workbook>'))
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  assert.deepEqual(await spreadsheetConnector(file,{...LIST,values:{head:{name:'Band'}}}).values(),{head:'Pen'})
  await assert.rejects(spreadsheetConnector(file,{...LIST,values:{head:{name:'Computed'}}}).values(),{code:'contract',message:say('contract.valueMissing',{name:'head',where:'Computed'})})
})

test('the workbook spec describes its actual engine, identity and path',async work=>{
  const file=await book(work,ROWS)
  assert.deepEqual(spreadsheetConnector(file,LIST).spec(),{kind:'spreadsheet',file:'f.xlsx',sheet:'List',identifier:'id',target:realpathSync(file)})
})
test('unnamed header slots cannot satisfy a contracted column, and trailing empty rows preserve hidden record IDs after trimming',async work=>{
  const file=await book(work,[['Code',null,'Value'],['A',null,'First'],[],['  Hidden  ',null,'After break']])
  const source={sheet:'List',end:'blank-row',identifier:'code',fields:{code:{column:'Code',type:'text'},val:{column:'Value',type:'text'}}}
  assert.deepEqual(await spreadsheetConnector(file,source).check(),[{id:'Hidden',row:4,problem:P.hidden}])
  await assert.rejects(spreadsheetConnector(file,{...source,fields:{...source.fields,val:{column:'',type:'text'}}}).read(),{code:'contract',details:{missing:['']}})
})

test('structural checks distinguish visible side text from a styled blank, an empty string, and an unrelated computed value',async work=>{
  const file=await book(work,ROWS,(wb,sheet)=>{
    sheet.getCell('G3').numFmt='0.00'
    sheet.getCell('H3').value={formula:'2+3',result:5}
    sheet.getCell('I3').value='';sheet.getCell('I3').numFmt='@'
    const other=wb.addWorksheet('Note')
    other.getCell('G3').value='belongs on another sheet'
    sheet.getCell('J2').note='On earlier row'
  })
  const c=spreadsheetConnector(file,LIST)
  const next=await c.prepare([{op:'remove',id:'A2'}]);next.discard()
  const f=await book(work,ROWS,(_wb,sheet)=>{sheet.getCell('G3').value={text:'My link',hyperlink:'https://example.com/url'}},'visible-link.xlsx')
  await assert.rejects(spreadsheetConnector(f,LIST).prepare([{op:'remove',id:'A1'}]),error=>{
    assert.equal(error.code,'cant-move')
    assert.ok(error.message.includes('G3 holds "My link" beside the list'))
    return true
  })
})

test('a bad row keeps independent existing issues and cannot exchange them for a new field or a new kind of issue',async work=>{
  const f=await book(work,[['ID','One','Two','Three','Amount','Note'],['A','bad','wrong','ok@north.example','good@north.example','Before']])
  const email=column=>({type:'text',column,format:'email'})
  const c=spreadsheetConnector(f,{sheet:'List',identifier:'id',fields:{id:{column:'ID',type:'text'},one:email('One'),two:email('Two'),three:email('Three'),amount:{column:'Amount',type:'number',format:'email'},note:{column:'Note',type:'text'}}})
  await c.write([{op:'set',id:'A',fields:{note:'After'}}])
  assert.equal((await c.check()).length,3)
  for(const [fields,field] of [[{three:'broken'},'three'],[{amount:42},'amount']]){
    await assert.rejects(c.prepare([{op:'set',id:'A',fields}]),{code:'contract',message:say('write.breaksRules'),details:[{id:'A',row:2,field,problem:P.notEmail}]})
  }
})

test('duplicate and missing rows keep distinct snapshot entries beside literal numeric-suffix identifiers',async work=>{
  const f=await book(work,[H,['A','First'],['a','Second'],['A #1','Literal'],[null,'Needs id'],['#1','Literal missing label']])
  const c=spreadsheetConnector(f,LIST),snapshot=await c.snapshot()
  assert.deepEqual(Object.keys(snapshot),['A #2','a #3','A #1','#2','#1'])
  assert.deepEqual(Object.values(snapshot).map(x=>JSON.parse(x).name),['First','Second','Literal','Needs id','Literal missing label'])
  await c.check()
  const repaired=await c.write([{op:'set',row:3,fields:{id:'New'}}])
  assert.deepEqual(new Set(repaired.changed),new Set(['A #2','a #3','A','New']))
  const after=await c.snapshot()
  assert.equal(JSON.parse(after['A #1']).name,'Literal')
  assert.equal(JSON.parse(after['#1']).name,'Literal missing label')
  const taken=await book(work,[H,['A','First'],['A','Second']],()=>{},'future-collision.xlsx')
  const alternate=spreadsheetConnector(taken,LIST)
  const addition=await alternate.write([{op:'add',fields:{id:'A #1',name:'Real identifier'}}])
  assert.deepEqual(new Set(addition.changed),new Set(['A #1','A #2','A #3']))
  const removal=await alternate.write([{op:'remove',id:'A #1'}])
  assert.deepEqual(new Set(removal.changed),new Set(['A #1','A #2','A #3']))
})

test('named workbook dependencies identify the actual name even when it follows metadata, and ancillary XML with similar filenames stays opaque',async work=>{
  const file=await book(work,ROWS),base=readFileSync(file)
  const zip=await JSZip.loadAsync(base),part='xl/workbook.xml',xml=await zip.file(part).async('string')
  const names='<definedNames><definedName hidden="1" name="WithinList">List!$C$3</definedName></definedNames>'
  zip.file(part,xml.replace('</workbook>',names+'</workbook>'))
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  await assert.rejects(spreadsheetConnector(file,LIST).prepare([{op:'remove',id:'A1'}]),{code:'cant-move',details:{what:'reference',ref:'List!$C$3',from:'The name "WithinList"'}})
  const clean=await JSZip.loadAsync(base)
  for(const key of ['archive/xl/charts/chart2.xml','xl/charts/chart2.xml.backup','archive/xl/pivotCache/pivotCacheDefinition2.xml','xl/pivotCache/pivotCacheDefinition2.xml.notes']){
    clean.file(key,'<metadata><c:f>List!$C$3</c:f><worksheetSource sheet="List" ref="C3"/></metadata>')
  }
  writeFileSync(file,await clean.generateAsync({type:'nodebuffer'}))
  const checked=await spreadsheetConnector(file,LIST).prepare([{op:'remove',id:'A1'}])
  checked.discard()
})

test('a new file on header row one has a normal header size, and only declared format-bearing template cells get formats',async work=>{
  const definition={sheet:'List',headerRow:1,identifier:'id',fields:{
    id:{type:'text',column:'Code'},name:{type:'text',column:'Name',decimals:2},count:{type:'number',column:'Count',decimals:0},unit:{type:'number',column:'Unit'},amount:{type:'number',column:'Amount',decimals:2}
  }}
  const file=join(work,'first.xlsx'),c=spreadsheetConnector(file,definition)
  await c.create({title:'No separate title row'})
  const sheet=await sheetOf(file,'List')
  assert.equal(sheet.getCell('A1').value,'Code');assert.notEqual(sheet.getCell('A1').font.size,14)
  assert.deepEqual(['A2','B2','C2','D2','E2'].map(ref=>sheet.getCell(ref).numFmt??'General'),['General','General','0','General','0.00'])
  const next=join(work,'second.xlsx')
  await spreadsheetConnector(next,{...definition,headerRow:3}).create()
  const blank=await sheetOf(next,'List')
  assert.equal(blank.getCell('A1').value,null);assert.notEqual(blank.getCell('A1').font?.size,14)
})

test('rule move guards handle the left edge, foreign sheets, multi-line formulas and empty space between same-list ranges',async work=>{
  const file=await book(work,[['Outside','Code','Name'],[null,'P1','One'],[null,'P2','Two'],[null,'P3','Three']],wb=>wb.addWorksheet('Other'))
  const definition={sheet:'List',columns:'B:C',identifier:'id',fields:{id:{type:'text',column:'Code'},name:{type:'text',column:'Name'}}}
  const bytes=readFileSync(file)
  for(const [sheet,ref,expression,what] of [
    [1,'A2:B3','C3','rule'],
    [2,'A2:B3','C3',null],
    [2,'A2:B3','SUM(\nList!C3\n)','reference'],
    [1,'C2  C3','C3',null]
  ]){
    const zip=await JSZip.loadAsync(bytes),part='xl/worksheets/sheet'+sheet+'.xml',xml=await zip.file(part).async('string')
    zip.file(part,xml.replace('</worksheet>','<conditionalFormatting sqref="'+ref+'"><cfRule priority="1" type="expression"><formula>'+expression+'</formula></cfRule></conditionalFormatting></worksheet>'))
    writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
    const p=spreadsheetConnector(file,definition).prepare([{op:'remove',id:'P1'}])
    if(what) await assert.rejects(p,e=>e.code==='cant-move' && e.details.what===what)
    else (await p).discard()
  }
})
test('only actual pivot and chart references on the moving sheet participate in a row guard',async work=>{
  const file=await book(work,ROWS),zip=await JSZip.loadAsync(readFileSync(file))
  zip.file('xl/charts/chart1.xml','<chart><f>UnqualifiedName</f><f>Other!$C$3</f><f>C3</f></chart>')
  zip.file('xl/pivotCache/pivotCacheDefinition1.xml','<pivotCacheDefinition><worksheetSource name="ExternalName"/><worksheetSource ref="C3"/><worksheetSource sheet="Other" ref="C3"/></pivotCacheDefinition>')
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const prepared=await spreadsheetConnector(file,LIST).prepare([{op:'remove',id:'A1'}])
  prepared.discard()
})

test('independent verification identifies an unintended workbook feature and its observed value',async work=>{
  const file=await book(work,ROWS,wb=>wb.addWorksheet('Other')),c=spreadsheetConnector(file,LIST)
  await assert.rejects(c.prepare([{op:'set',id:'A1',fields:{name:'Updated'}}],{tamper:async copy=>{
    const zip=await JSZip.loadAsync(readFileSync(copy)),part='xl/workbook.xml',xml=await zip.file(part).async('string')
    const altered=xml.replace(/<sheet\b[^>]*\bname="Other"[^>]*\/>/,tag=>tag.replace(/ state="[^"]*"/,'').replace('/>',' state="hidden"/>'))
    assert.notEqual(altered,xml)
    zip.file(part,altered)
    writeFileSync(copy,await zip.generateAsync({type:'nodebuffer'}))
  }}),e=>{
    assert.equal(e.code,'check-failed')
    assert.ok(e.details.features.includes('hiddenSheets: ["Other"]'),e.details.features.join('\n'))
    return true
  })
})

test('a shared formula follower between the hidden record and its matching master cannot mask a record below the blank line',async work=>{
  const file=await book(work,[['Code','Item','Calc'],['P1','First'],[],['  PX  ','Outside']],(_wb,ws)=>{
    ws.fillFormula('C2:C3','B1&"!"',['Item!','First!'])
    ws.getCell('C4').value={formula:'B3&"!"',result:'!'}
  })
  const c=spreadsheetConnector(file,{sheet:'List',end:'blank-row',identifier:'id',fields:{id:{column:'Code',type:'text'},item:{column:'Item',type:'text'}}})
  assert.deepEqual(await ids(c),['P1'])
  assert.deepEqual(await c.check(),[{row:4,id:'PX',problem:P.hidden}])
})

test('the first and last data rows bound the search for carried formulas when identifying summaries below a blank line',async work=>{
  const definition={sheet:'List',headerRow:3,end:'blank-row',identifier:'id',fields:{id:{column:'Code',type:'text'},item:{column:'Item',type:'text'}}}
  for(const [name,headerOnly] of [['only-heading',true],['last-data-row',false]]){
    const file=await book(work,[],(_wb,ws)=>{
      ws.getCell('A3').value='Code';ws.getCell('B3').value='Item'
      ws.getCell('C3').value=headerOnly?{formula:'B2&"!"',result:'Calc'}:'Calc'
      ws.getCell('A5').value='PX';ws.getCell('B5').value='Possible total';ws.getCell('C5').value={formula:'B4&"!"',result:'!'}
      if(!headerOnly) ws.getCell('C6').value={formula:'B5&"!"',result:'Possible total!'}
    },name+'.xlsx')
    const c=spreadsheetConnector(file,definition)
    assert.deepEqual(await c.check(),headerOnly?[]:[{row:5,id:'PX',problem:P.hidden}],name)
  }
})

test('detects the workbook type when ContentType precedes PartName, and discovers the trimmed column labels',async work=>{
  const path=await book(work,[[' Code ',' Cost '],['A1',3],['A2',4.75]])
  const zip=await JSZip.loadAsync(readFileSync(path)),part='[Content_Types].xml',xml=await zip.file(part).async('string')
  const reordered=xml.replace(/<Override PartName="\/xl\/workbook\.xml" ContentType="([^"]+)"\/>/,'<Override ContentType="$1" PartName="/xl/workbook.xml"/>')
  assert.notEqual(reordered,xml)
  zip.file(part,reordered);writeFileSync(path,await zip.generateAsync({type:'nodebuffer'}))
  const source=spreadsheetConnector(path,{sheet:'List',identifier:'id',fields:{id:{type:'text',column:'Code'},cost:{type:'number',column:'Cost'}}})
  const info=await source.discover()
  assert.deepEqual({...info.types},{Code:'text',Cost:'number'})
  assert.deepEqual({...info.samples},{Code:['A1','A2'],Cost:[3,4.75]})
})

test('a headerless table over perfectly aligned headers does not silently truncate an inferred list',async work=>{
  const file=await book(work,[],(_wb,sheet)=>{
    sheet.addTable({name:'RawArea',ref:'C2',columns:[{name:'Code'},{name:'Name'}],rows:[['A1','First'],['A2','Second']]})
    sheet.getCell('C5').value='A3';sheet.getCell('D5').value='Below the table'
  })
  const zip=await JSZip.loadAsync(readFileSync(file)),part='xl/tables/table1.xml',old=await zip.file(part).async('string')
  const changed=old.replace('headerRowCount="1"','headerRowCount="0"')
  assert.notEqual(changed,old);zip.file(part,changed);writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const c=spreadsheetConnector(file,{sheet:'List',headerRow:2,identifier:'id',fields:{id:{column:'Code',type:'text'},value:{column:'Name',type:'text'}}})
  assert.deepEqual(await ids(c),['A1','A2','A3'])
})

test('inferred bounds include adjacent populated columns and stop at the first real gap on either side',async work=>{
  const file=await book(work,[['External',null,'Left','Id',null,'Item','Right',null,'Other'],['Off',null,'Attached','A1',null,'First','Also attached',null,'Separate']])
  const c=spreadsheetConnector(file,{sheet:'List',identifier:'id',fields:{id:{column:'Id',type:'text'},name:{column:'Item',type:'text'}}})
  const d=await c.discover()
  assert.equal(d.list,'C:G')
  assert.deepEqual(Object.keys(d.samples),['Left','Id','Item','Right'])
})

test('empty inline rich text is read as a blank field without swallowing actual text in another record',async work=>{
  const file=await book(work,ROWS),zip=await JSZip.loadAsync(readFileSync(file)),part='xl/worksheets/sheet1.xml',sheet=await zip.file(part).async('string')
  const replacement=sheet.replace(/<c r="B2"[^>]*>[\s\S]*?<\/c>/,'<c r="B2" t="inlineStr"><is><r><t></t></r></is></c>')
  assert.notEqual(replacement,sheet)
  zip.file(part,replacement)
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const c=spreadsheetConnector(file,LIST),rows=await c.read()
  assert.equal(rows[0].fields.name,null)
  assert.equal(rows[1].fields.name,'Ink')
})

test('a multiline Excel extension validation with no local A1 range still protects a qualified formula pointing into the list',async work=>{
  const file=await book(work,ROWS,wb=>wb.addWorksheet('Other')),zip=await JSZip.loadAsync(readFileSync(file))
  const part='xl/worksheets/sheet2.xml',xml=await zip.file(part).async('string')
  zip.file(part,xml.replace('</worksheet>','<extLst><ext><x14:dataValidation>\n<xm:f>List!C3</xm:f>\n<xm:sqref>Z22</xm:sqref>\n</x14:dataValidation></ext></extLst></worksheet>'))
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  await assert.rejects(spreadsheetConnector(file,LIST).prepare([{op:'remove',id:'A1'}]),{code:'cant-move',details:{what:'reference',ref:'List!C3',from:say('moves.dropdown',{range:'Other!Z22'})}})
})

test('removal only refuses a merge or thread whose cell both overlaps the columns and is on a moving row',async work=>{
  const file=await book(work,[['Side','Code','Name'],[null,'P1','One'],[null,'P2','Two'],[null,'P3','Three']]),bytes=readFileSync(file)
  const definition={sheet:'List',columns:'B:C',identifier:'id',fields:{id:{type:'text',column:'Code'},name:{type:'text',column:'Name'}}}
  for(const kind of ['merge','thread']) for(const [ref,blocked] of [['A3',false],['D3',false],['B7',false],['B3',true]]){
    const zip=await JSZip.loadAsync(bytes),part='xl/worksheets/sheet1.xml'
    if(kind==='merge'){
      const xml=await zip.file(part).async('string')
      zip.file(part,xml.replace('</worksheet>','<mergeCells count="1"><mergeCell ref="'+ref+':'+ref+'"/></mergeCells></worksheet>'))
    }else{
      zip.file('xl/worksheets/_rels/sheet1.xml.rels','<Relationships><Relationship Type="test/threadedComment" Target="../threads.xml" Id="thread"/></Relationships>')
      zip.file('xl/threads.xml','<threadedComments><threadedComment ref="'+ref+'"/></threadedComments>')
    }
    writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
    const prepare=spreadsheetConnector(file,definition).prepare([{op:'remove',id:'P1'}])
    if(!blocked){(await prepare).discard();continue}
    const address=kind==='merge'?ref+':'+ref:ref
    const why=kind==='merge'?say('moves.merged',{ref:address}):say('moves.thread',{ref:address})
    await assert.rejects(prepare,{code:'cant-move',details:{what:kind,ref:address},message:say('moves.cantRemove',{reason:why})})
  }
})

test('two missing identifiers are reported separately without treating either as a duplicate', async work => {
  const file = await book(work, [H, [null, 'First'], [null, 'Second']])
  assert.deepEqual(await spreadsheetConnector(file, LIST).check(), [2, 3].map(row => ({
    row, id: null, field: 'id', problem: P.required,
  })))
})

test('a list at the Excel text limit counts its default separator before making a copy', async work => {
  const file = await book(work, ROWS)
  const fields = { ...LIST.fields, name: { column: 'Name', type: 'list' } }
  const connector = spreadsheetConnector(file, { ...LIST, fields })
  await connector.read()
  await assert.rejects(connector.prepare([{ op: 'set', id: 'A1', fields: { name: ['x'.repeat(32766), 'y'] } }]), {
    code: 'invalid-value', message: say('values.tooLong', { column: 'Name', length: 32769, max: 32767 }),
  })
  noCopies(work)
})

test('an empty list retains the first data row when an unrelated range beside it is occupied', async work => {
  const file = await book(work, [H, [null, null, null, null, null, 'Independent note']])
  const connector = spreadsheetConnector(file, LIST)
  await connector.read()
  await connector.write([{ op: 'add', fields: { id: 'First', name: 'First record' } }])
  assert.deepEqual(await ids(connector), ['First'])
  assert.equal((await sheetOf(file)).getCell('F2').value, 'Independent note')
})

test('an implicitly selected table ends before another headed column', async work => {
  const file = await book(work, [], (_wb, ws) => {
    ws.addTable({ name: 'Stock', ref: 'A1', headerRow: true, columns: [{ name: 'Code' }, { name: 'Label' }], rows: [['A', 'First']] })
    ws.getCell('C1').value = 'Outside'
  })
  const connector = spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields: { id: { type: 'text', column: 'Code' } } })
  assert.equal((await connector.discover()).list, 'A:B')
})

test('a computed auxiliary header does not make a total in the first data row a carried formula', async work => {
  const file = await book(work, [['Code', 'Name', { formula: '"Computed"', result: 'Computed' }], [null, 'Total', { formula: '3+1', result: 4 }]])
  const connector = spreadsheetConnector(file, { sheet: 'List', columns: 'A:C', identifier: 'id', fields: { id: { type: 'text', column: 'Code' }, name: { type: 'text', column: 'Name' } } })
  assert.deepEqual(await connector.read(), [])
})

test('decimals on another field do not round a numeric choice', async work => {
  const file = await book(work, [H, ['X', 'First', 1.45]])
  const fields = { ...LIST.fields, qty: { column: 'Qty', type: 'choice', allowed: ['1.45'], decimals: 0 } }
  assert.equal((await spreadsheetConnector(file, { ...LIST, fields }).read())[0].fields.qty, '1.45')
})

test('a dynamic choice list ignores an explicitly empty inline string', async work => {
  const file = await book(work, [H, ['A', 'One']], wb => {
    const s = wb.addWorksheet('Choices')
    s.getCell('A1').value = 'One'
    s.getCell('A2').value = 'Temporary'
  })
  const zip = await JSZip.loadAsync(readFileSync(file)), part = 'xl/worksheets/sheet2.xml'
  const original = await zip.file(part).async('string')
  const changed = original.replace(/<c r="A2"[^>]*>[\s\S]*?<\/c>/, '<c r="A2" t="inlineStr"><is><r><t></t></r></is></c>')
  assert.notEqual(changed, original)
  zip.file(part, changed)
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const fields = { ...LIST.fields, name: { column: 'Name', type: 'choice', allowedFrom: { sheet: 'Choices', range: 'A1:A2' } } }
  assert.deepEqual(await spreadsheetConnector(file, { ...LIST, fields }).allowed(), { name: ['One'] })
})

test('an unreadable range on a neighbouring table refuses a move without changing the source', async work => {
  const file = await book(work, ROWS, (_wb, sheet) => {
    sheet.addTable({ name: 'Neighbour', ref: 'H1', columns: [{ name: 'Side' }], rows: [['Note']] })
  })
  const zip = await JSZip.loadAsync(readFileSync(file)), part = 'xl/tables/table1.xml'
  const original = await zip.file(part).async('string')
  const changed = original.replace('ref="H1:H2"', 'ref="unreadable"')
  assert.notEqual(changed, original)
  zip.file(part, changed)
  const bytes = await zip.generateAsync({ type: 'nodebuffer' })
  writeFileSync(file, bytes)
  await assert.rejects(spreadsheetConnector(file, LIST).prepare([{ op: 'remove', id: 'A1' }]), {
    code: 'contract', message: say('contract.tableMissingRange', { path: 'xl/tables/table1.xml' }),
  })
  assert.deepEqual(readFileSync(file), bytes)
})

test('clearing the only row clears its note and refilling it keeps the existing dropdown range', async work => {
  const file = await book(work, [H, ['A', 'Only']], (_wb, ws) => {
    ws.getCell('B2').note = 'Belongs to A'
    ws.getCell('B2').dataValidation = { type: 'list', formulae: ['"Only,Other"'] }
  })
  const c = spreadsheetConnector(file, LIST)
  await c.read()
  await c.write([{ op: 'remove', id: 'A' }, { op: 'add', fields: { id: 'B', name: 'Other' } }])
  const result = await sheetOf(file)
  assert.equal(result.getCell('A2').value, 'B')
  assert.equal(result.getCell('B2').note, undefined)
  assert.equal(result.getCell('B2').dataValidation.type, 'list')
  assert.equal(result.getCell('B3').dataValidation, undefined)
})

test('refilling the existing empty table row leaves its referenced Total Row in place', async work => {
  const file = await book(work, [], (wb, ws) => {
    ws.addTable({ name: 'Summary', ref: 'A1', totalsRow: true, columns: [{ name: 'ID', totalsRowLabel: 'Total' }, { name: 'Qty', totalsRowFunction: 'sum' }], rows: [['A', 4]] })
    const other = wb.addWorksheet('Other')
    other.getCell('A1').value = { formula: 'List!B3', result: 4 }
  })
  const c = spreadsheetConnector(file, { ...LIST, table: 'Summary', fields: { id: LIST.fields.id, qty: LIST.fields.qty } })
  await c.read()
  await c.write([{ op: 'remove', id: 'A' }, { op: 'add', fields: { id: 'B', qty: 7 } }])
  assert.deepEqual(await ids(c), ['B'])
  assert.equal((await inspect(file)).features['table:Summary'], 'A1:B3')
})

test('a summary below the data stop may refer to its own row as well as the rows it totals', async work => {
  const file = await book(work, [H, ['A', 'First', 2], [], ['Summary', 'Sum', { formula: 'C2+LEN(B4)', result: 5 }]])
  const c = spreadsheetConnector(file, { ...LIST, end: 'blank-row' })
  assert.deepEqual(await ids(c), ['A'])
  assert.deepEqual(await c.check(), [])
})

test('a built-in filter database range over only moving rows is fitted during removal', async work => {
  const file = await book(work, ROWS, (_wb, ws) => { ws.autoFilter = 'A1:C3' })
  const zip = await JSZip.loadAsync(readFileSync(file)), part = 'xl/workbook.xml'
  const xml = await zip.file(part).async('string')
  const existing = /<definedNames>[\s\S]*?<\/definedNames>/.test(xml)
  const name = '<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">List!$A$1:$C$3</definedName>'
  const changed = existing ? xml.replace(/<definedNames>[\s\S]*?<\/definedNames>/, '<definedNames>'+name+'</definedNames>') : xml.replace('</workbook>', '<definedNames>'+name+'</definedNames></workbook>')
  zip.file(part, changed)
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const c = spreadsheetConnector(file, LIST)
  await c.read()
  await c.write([{ op: 'remove', id: 'A2' }])
  assert.deepEqual(await ids(c), ['A1', 'A3', 'A4'])
})

test('ordinary ID writes return the original row identifiers when the request uses different case', async work => {
  const file = await book(work, [H, ['Alpha', 'One'], ['Beta', 'Two']])
  const connector = spreadsheetConnector(file, LIST)
  await connector.read()
  const result = await connector.write([{ op: 'set', id: 'ALPHA', fields: { name: 'Updated' } }, { op: 'remove', id: 'BETA' }])
  assert.deepEqual(result.changed, ['Alpha', 'Beta'])
})

test('two literal identifiers can claim all previously generated keys of a duplicate group at once', async work => {
  const file = await book(work, [H, ['A', 'First'], ['A', 'Second']])
  const connector = spreadsheetConnector(file, LIST)
  await connector.read()
  const result = await connector.write([{ op: 'add', fields: { id: 'A #1' } }, { op: 'add', fields: { id: 'A #2' } }])
  assert.deepEqual(new Set(result.changed), new Set(['A #1', 'A #2', 'A #3', 'A #4']))
})


test('unrelated declared XML parts may contain chart-like text without imposing workbook row restrictions', async work => {
  const file = await book(work, ROWS), zip = await JSZip.loadAsync(readFileSync(file))
  const part = '[Content_Types].xml', manifest = await zip.file(part).async('string')
  zip.file('customXml/item1.xml', '<metadata><f>List!C3</f><worksheetSource sheet="List" ref="C3"/></metadata>')
  zip.file(part, manifest.replace('</Types>', '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/></Types>'))
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const result = await spreadsheetConnector(file, LIST).prepare([{ op: 'remove', id: 'A1' }])
  result.discard()
})

test('a broken content type override without a part name refuses a row move', async work => {
  const file = await book(work, ROWS), zip = await JSZip.loadAsync(readFileSync(file))
  const part = '[Content_Types].xml', manifest = await zip.file(part).async('string')
  zip.file(part, manifest.replace('</Types>', '<Override ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>'))
  const bytes = await zip.generateAsync({ type: 'nodebuffer' })
  writeFileSync(file, bytes)
  await assert.rejects(spreadsheetConnector(file, LIST).prepare([{ op: 'remove', id: 'A1' }]), {
    code: 'contract', message: say('contract.overrideMissingPart'),
  })
  assert.deepEqual(readFileSync(file), bytes)
})

test('adding a numeric identifier reports its value only once, even though snapshot keys are strings', async work => {
  const file = await book(work, [H, [17, 'First']])
  const numeric = { ...LIST, fields: { ...LIST.fields, id: { ...LIST.fields.id, type: 'number' } } }
  const c = spreadsheetConnector(file, numeric)
  await c.read()
  const write = await c.write([{ op: 'add', fields: { id: 18, name: 'Next' } }])
  assert.deepEqual(write.changed, [18])
  assert.equal(JSON.parse((await c.snapshot())['18']).id, 18)
})

test('the first addition to a header-only list does not extend a validation attached to the header itself', async work => {
  const file = await book(work, [H], (_wb, ws) => {
    ws.getCell('A1').dataValidation = { type: 'list', formulae: ['"ID"'] }
  })
  const source = spreadsheetConnector(file, LIST)
  await source.read()
  await source.write([{ op: 'add', fields: { id: 'First' } }])
  const sheet = await sheetOf(file)
  assert.equal(sheet.getCell('A2').value, 'First')
  assert.equal(sheet.getCell('A1').dataValidation.type, 'list')
  assert.equal(sheet.getCell('A2').dataValidation, undefined)
})
