// Formulas on rows a write moves keep their last result, as formulas the write doesn't touch do
// (keepResults.ts): an Excel table's Total Row moved down by an add, and the rows a removal moves
// up. Readers that don't calculate, such as SheetJS, show a formula without its result as no
// value at all, so a dropped result is data lost to them. The write's own check refuses a copy
// whose moved formula lost its result or its formula. All fixtures are made-up data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { spreadsheetConnector } from './spreadsheetConnector'

const SHEET = 'xl/worksheets/sheet1.xml'
const contract = (extra = {}) => ({ sheet: 'List', headerRow: 2, identifier: 'id', fields: { id: { column: 'Code', type: 'text' }, name: { column: 'Name', type: 'text' } }, ...extra })
let dir, file
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'moved-results-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A table from B2 with a Total Row whose sum shows its last result, as Excel saves it. */
async function totalsBook() {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addTable({ name: 'Things', ref: 'B2', headerRow: true, totalsRow: true,
    columns: [{ name: 'Code', totalsRowLabel: 'Total' }, { name: 'Name' }, { name: 'Count', totalsRowFunction: 'sum' }],
    rows: [['k1', 'Fern', 1], ['k2', 'Moss', 2], ['k3', 'Ash', 3], ['k4', 'Elm', 4]] })
  await wb.xlsx.writeFile(file)
  // ExcelJS leaves the Total Row's result out; Excel writes it.
  await edit(xml => xml.replace(/(<c r="D7"[^>]*>\s*<f>[^<]*<\/f>)(?:<v>[^<]*<\/v>)?/, '$1<v>10</v>'))
}
/** A plain list whose Left column is a formula carried down every row, each with its result. */
async function carriedBook() {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.getRow(2).values = ['Code', 'Name', 'Count', 'Left']
  for (const [i, [code, name, count]] of [['k1', 'Fern', 1], ['k2', 'Moss', 2], ['k3', 'Ash', 3]].entries()) {
    const r = 3 + i
    ws.getRow(r).values = [code, name, count, { formula: `10-C${r}`, result: 10 - count }]
  }
  await wb.xlsx.writeFile(file)
}
async function edit(change) {
  const zip = await JSZip.loadAsync(readFileSync(file))
  zip.file(SHEET, change(await zip.file(SHEET).async('string')))
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
}
async function editCopy(tmp, change) {
  const zip = await JSZip.loadAsync(readFileSync(tmp))
  const xml = await zip.file(SHEET).async('string'), next = change(xml)
  expect(next).not.toBe(xml)
  zip.file(SHEET, next)
  writeFileSync(tmp, await zip.generateAsync({ type: 'nodebuffer' }))
}
/** A cell as SheetJS reads it: a reader that never calculates, independent of the engine. */
const sheetjs = (ref) => { const c = XLSX.read(readFileSync(file), { cellFormula: true }).Sheets.List[ref]; return c ? [c.v ?? null, c.f ?? null] : null }

it('T-U-042 adding a row above a Total Row moves the total down with its formula and its last result', async () => {
  await totalsBook()
  expect(sheetjs('D7')).toEqual([10, 'SUBTOTAL(109,Things[Count])'])
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'add', fields: { id: 'k5', name: 'Oak' } }])
  expect(sheetjs('B7')).toEqual(['k5', null])
  expect(sheetjs('B8')).toEqual(['Total', null])
  expect(sheetjs('D8')).toEqual([10, 'SUBTOTAL(109,Things[Count])'])
  expect(sheetjs('D7')).toBeNull()
  const zip = await JSZip.loadAsync(readFileSync(file))
  expect(await zip.file('xl/tables/table1.xml').async('string')).toMatch(/<table\b[^>]*\bref="B2:D8"/)
  // And back: removing the added row moves the total up again, result and all.
  await c.write([{ op: 'remove', id: 'k5' }])
  expect(sheetjs('D7')).toEqual([10, 'SUBTOTAL(109,Things[Count])'])
  expect(sheetjs('D8')).toBeNull()
})

it('T-U-042 a removal moves the rows below up with the results of their carried formulas', async () => {
  await carriedBook()
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'k1' }])
  expect(sheetjs('D3')).toEqual([8, '10-C3'])
  expect(sheetjs('D4')).toEqual([7, '10-C4'])
  expect(sheetjs('D5')).toBeNull()
})

it('T-U-042 a formula carried onto a new row never takes the result of the row that was there', async () => {
  // The last row is removed, then an add fills that same row again: the formula carried down to
  // it is new and has no result yet, even though its text matches the removed row's.
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.getRow(2).values = ['Code', 'Name', 'Count', 'Left']
  ws.getRow(3).values = ['k1', 'Fern', 1, { formula: '10-C3', result: 9 }]
  ws.getRow(4).values = ['k2', 'Moss', 2, { formula: '10-C4', result: 8 }]
  await wb.xlsx.writeFile(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'k2' }, { op: 'add', fields: { id: 'k3', name: 'Ash' } }])
  expect(sheetjs('A4')).toEqual(['k3', null])
  expect(sheetjs('D4')).toBeNull()
  expect(sheetjs('D3')).toEqual([9, '10-C3'])
})

it.each([
  ['its result', xml => xml.replace(/(<c r="D8"[^>]*>\s*<f>[^<]*<\/f>)<v>[^<]*<\/v>/, '$1')],
  ['its formula', xml => xml.replace(/(<c r="D8"[^>]*>)\s*<f>[^<]*<\/f>/, '$1')],
  ['a changed formula', xml => xml.replace('SUBTOTAL(109,Things[Count])', 'SUBTOTAL(101,Things[Count])')],
])('T-U-042 the check refuses a copy whose moved Total Row lost %s, and leaves the file as it was', async (_what, change) => {
  await totalsBook()
  const before = readFileSync(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await expect(c.prepare([{ op: 'add', fields: { id: 'k5', name: 'Oak' } }], { tamper: tmp => editCopy(tmp, change) }))
    .rejects.toMatchObject({ code: 'check-failed' })
  expect(readFileSync(file)).toEqual(before)
})

it('T-U-042 the check refuses a copy whose moved carried formula lost its result', async () => {
  await carriedBook()
  const c = spreadsheetConnector(file, contract()); await c.read()
  await expect(c.prepare([{ op: 'remove', id: 'k1' }], { tamper: tmp => editCopy(tmp, xml => xml.replace(/(<c r="D3"[^>]*>\s*<f>[^<]*<\/f>)<v>[^<]*<\/v>/, '$1')) }))
    .rejects.toMatchObject({ code: 'check-failed' })
})

it('T-U-042 an add onto a row whose formula was already filled down keeps that formula\'s last result, as an untouched formula does', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.getRow(2).values = ['Code', 'Name', 'Count', 'Left']
  ws.getRow(3).values = ['k1', 'Fern', 1, { formula: '10-C3', result: 9 }]
  ws.getRow(4).values = ['k2', 'Moss', 2, { formula: '10-C4', result: 8 }]
  ws.getCell('D5').value = { formula: '10-C5', result: 10 }
  await wb.xlsx.writeFile(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'add', fields: { id: 'k3', name: 'Ash' } }])
  expect(sheetjs('A5')).toEqual(['k3', null])
  expect(sheetjs('D5')).toEqual([10, '10-C5'])
})
