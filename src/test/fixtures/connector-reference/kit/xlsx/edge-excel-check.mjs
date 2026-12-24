// The Excel engine's edge cases, opened in Excel itself: the cases its own tests check through
// an XML reader, but that only Excel can say it accepts. Each workbook is drafted by ExcelJS
// (made-up data), written through the engine, then opened in Excel with its alerts off, inside
// its own folder, and a value Excel works out is read back.
import ExcelJS from 'exceljs'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spreadsheetConnector } from './spreadsheet-connector.mjs'
import { excelOpens, cleanUp } from '../../../01-spreadsheet-libraries/src/excel-opens.mjs'

const work = mkdtempSync(join(tmpdir(), 'edge-excel-'))
const contract = (extra = {}) => ({ format: 'xlsx', sheet: 'List', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text', required: true }, name: { column: 'Name', type: 'text' }, qty: { column: 'Qty', type: 'number' }, due: { column: 'Due', type: 'date' } }, ...extra })
const ROWS = [['A1', 'Pen', 1, new Date('2026-12-01T00:00:00Z')], ['A2', 'Pad', 2, new Date('2026-12-02T00:00:00Z')], ['A3', 'Ink', 3, new Date('2026-12-03T00:00:00Z')]]
async function plainList(file, tweak) {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('List')
  ws.addRow(['ID', 'Name', 'Qty', 'Due']); for (const r of ROWS) ws.addRow(r)
  for (let r = 2; r <= 4; r++) ws.getCell(`D${r}`).numFmt = 'd mmm yyyy'
  await tweak?.(wb, ws)
  const p = join(work, file); await wb.xlsx.writeFile(p); return p
}

const cases = [
  { name: 'a table with its Total Row on, after an add', read: ['List', 'C6'], expect: '10 (1+2+3+4, the totals row moved down)',
    make: async () => {
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('List')
      ws.addTable({ name: 'Items', ref: 'A1', headerRow: true, totalsRow: true, columns: [{ name: 'ID', totalsRowLabel: 'Total' }, { name: 'Name' }, { name: 'Qty', totalsRowFunction: 'sum' }, { name: 'Due' }], rows: ROWS })
      const p = join(work, 'total-row.xlsx'); await wb.xlsx.writeFile(p); return p
    },
    run: async (c) => c.write([{ op: 'add', fields: { id: 'A4', name: 'Tape', qty: 4, due: '2026-12-04' } }]) },
  { name: 'a removal that moves a note up with its row', read: ['List', 'B3'], expect: 'Ink (row 3 now)',
    make: () => plainList('notes.xlsx', (wb, ws) => { ws.getCell('B4').note = 'about the ink'; ws.getCell('B3').note = 'about the pad' }),
    run: async (c) => c.write([{ op: 'remove', id: 'A2' }]) },
  { name: 'a removal that deletes the sheet\'s last note', read: ['List', 'B2'], expect: 'Pad',
    make: () => plainList('last-note.xlsx', (wb, ws) => { ws.getCell('B2').note = 'only note' }),
    run: async (c) => c.write([{ op: 'remove', id: 'A1' }]) },
  { name: 'a date written into a 1904-system workbook', read: ['List', 'D2'], expect: 'the date as Excel shows it: 25 Dec 2026',
    make: () => plainList('d1904.xlsx', (wb) => { wb.properties.date1904 = true }),
    run: async (c) => c.write([{ op: 'set', id: 'A1', fields: { due: '2026-12-25' } }]) },
  { name: 'a removal that deletes the last per-cell dropdown', read: ['List', 'A3'], expect: 'A3',
    make: () => plainList('dropdown.xlsx', (wb, ws) => { ws.getCell('B3').dataValidation = { type: 'list', allowBlank: true, formulae: ['"Pen,Pad,Ink"'] } }),
    run: async (c) => c.write([{ op: 'remove', id: 'A2' }]) },
]

let bad = 0
for (const k of cases) {
  try {
    const p = await k.make(); const c = spreadsheetConnector(p, contract()); await c.read(); await k.run(c)
    const x = excelOpens(p, k.read)
    if (!x.opens) bad++
    console.log(`${x.opens ? 'opens ' : 'REFUSED'}  ${k.name}: ${k.read.join('!')} = ${x.value} (expected ${k.expect})`)
  } catch (e) { bad++; console.log(`ERROR   ${k.name}: ${e.code ?? ''} ${e.message}`) }
}
cleanUp(); rmSync(work, { recursive: true, force: true })
process.exitCode = bad ? 1 : 0
