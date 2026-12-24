// The user changes the file's layout after the extension is built: a column moved, renamed,
// deleted or inserted inside the list, or a header retyped with a space. Each must either keep
// working, writing the right column, or stop with a clear contract error. Never a write to the
// wrong column. Excel and CSV alike.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import { spreadsheetConnector } from './xlsx/spreadsheet-connector.mjs'
import { csvConnector } from './csv/csv-connector.mjs'

const contract = (format) => ({ format, sheet: 'List', headerRow: 1, identifier: 'id', fields: {
  id: { column: 'ID', type: 'text', required: true }, name: { column: 'Name', type: 'text' }, qty: { column: 'Qty', type: 'number' } } })
const ROWS = [['A1', 'Pen', 1], ['A2', 'Pad', 2], ['A3', 'Ink', 3]]
let passed = 0, failed = 0
async function test(name, fn) {
  const work = mkdtempSync(join(tmpdir(), 'layout-test-'))
  try { await fn(work); passed++; console.log(`  pass  ${name}`) }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`) }
  finally { rmSync(work, { recursive: true, force: true }) }
}
const fp = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

// A workbook with these headers, and each row's values put under the matching header.
async function xlsx(dir, headers, extra = {}) {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('List')
  ws.addRow(headers)
  const at = { ID: 0, Name: 1, Qty: 2 }
  for (const r of ROWS) ws.addRow(headers.map(h => { const k = h.trim(); return k in at ? r[at[k]] : extra[k]?.(r) ?? null }))
  const p = join(dir, 'list.xlsx'); await wb.xlsx.writeFile(p); return p
}
function csv(dir, headers, extra = {}) {
  const at = { ID: 0, Name: 1, Qty: 2 }
  const lines = [headers.join(','), ...ROWS.map(r => headers.map(h => { const k = h.trim(); return k in at ? r[at[k]] : extra[k]?.(r) ?? '' }).join(','))]
  const p = join(dir, 'list.csv'); writeFileSync(p, lines.join('\n') + '\n'); return p
}
const FORMATS = [
  { name: 'Excel', make: xlsx, connect: (p) => spreadsheetConnector(p, contract('xlsx')) },
  { name: 'CSV', make: async (d, h, e) => csv(d, h, e), connect: (p) => csvConnector(p, contract('csv')) },
]

for (const F of FORMATS) {
  await test(`${F.name}: columns in another order still read and write the right column`, async (w) => {
    const c = F.connect(await F.make(w, ['Qty', 'ID', 'Name']))
    assert.deepEqual((await c.read())[1].fields, { id: 'A2', name: 'Pad', qty: 2 })
    await c.read(); await c.write([{ op: 'set', id: 'A2', fields: { qty: 20 } }])
    assert.deepEqual((await c.read()).map(r => r.fields.qty), [1, 20, 3])
    assert.deepEqual((await c.read()).map(r => r.fields.name), ['Pen', 'Pad', 'Ink'])
  })
  await test(`${F.name}: a renamed column is a contract error naming it, and nothing is written`, async (w) => {
    const p = await F.make(w, ['ID', 'Name', 'Quantity']); const c = F.connect(p); const was = fp(p)
    await assert.rejects(async () => c.read(), (e) => e.code === 'contract' && /Qty/.test(e.message))
    await assert.rejects(async () => c.write([{ op: 'set', id: 'A2', fields: { name: 'X' } }]), (e) => e.code === 'contract')
    assert.equal(fp(p), was)
  })
  await test(`${F.name}: a deleted column is a contract error`, async (w) => {
    const c = F.connect(await F.make(w, ['ID', 'Name']))
    await assert.rejects(async () => c.read(), (e) => e.code === 'contract' && /Qty/.test(e.message))
  })
  await test(`${F.name}: a header retyped with spaces around it still matches`, async (w) => {
    const c = F.connect(await F.make(w, ['ID', ' Name ', 'Qty']))
    assert.equal((await c.read())[0].fields.name, 'Pen')
  })
  await test(`${F.name}: a column inserted inside the list keeps its values with their rows`, async (w) => {
    const p = await F.make(w, ['ID', 'Colour', 'Name', 'Qty'], { Colour: (r) => `c-${r[1]}` })
    const c = F.connect(p)
    await c.read(); await c.write([{ op: 'set', id: 'A2', fields: { name: 'Pad XL' } }])
    await c.read(); await c.write([{ op: 'remove', id: 'A1' }])
    const rows = await c.read()
    assert.deepEqual(rows.map(r => r.fields.name), ['Pad XL', 'Ink'])
    // The inserted column's values stayed beside their own rows.
    if (F.name === 'Excel') {
      const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(p); const ws = wb.getWorksheet('List')
      assert.deepEqual([2, 3].map(r => [ws.getCell(`A${r}`).value, ws.getCell(`B${r}`).value]), [['A2', 'c-Pad'], ['A3', 'c-Ink']])
    } else {
      assert.deepEqual(readFileSync(p, 'utf8').trim().split('\n').slice(1), ['A2,c-Pad,Pad XL,2', 'A3,c-Ink,Ink,3'])
    }
  })
  await test(`${F.name}: a column added after the extension was built doesn't disturb it`, async (w) => {
    const p = await F.make(w, ['ID', 'Name', 'Qty', 'Notes'], { Notes: (r) => `n-${r[0]}` })
    const c = F.connect(p)
    await c.read(); await c.write([{ op: 'add', fields: { id: 'A4', name: 'Tape', qty: 4 } }])
    assert.equal((await c.read()).length, 4)
  })
}

console.log(failed ? `\n${failed} failing, ${passed} passing` : `\nall ${passed} passing`)
process.exitCode = failed ? 1 : 0
