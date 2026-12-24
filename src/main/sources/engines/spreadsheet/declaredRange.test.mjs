// A sheet can declare a used range far past its content (A1:XFD1048576) and hold empty styled
// rows and cells down to the last row the format allows. The engine works from the cells that
// hold something: a write is as quick and as small as on the same list without that range, and
// it never adds rows of its own to the file. All fixtures are made-up data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { spreadsheetConnector } from './spreadsheetConnector'

const SHEET = 'xl/worksheets/sheet1.xml'
const contract = { sheet: 'List', identifier: 'id', fields: { id: { column: 'Code', type: 'text' }, name: { column: 'Name', type: 'text' } } }
let dir, file
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'declared-range-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A short list on a sheet that declares every cell, with a look on every column and empty
 *  styled rows at the very end, as some producers (Gnumeric, LibreOffice) write. */
async function farBook({ total = false } = {}) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.getRow(1).values = ['Code', 'Name', 'Count']
  ws.getRow(1).font = { bold: true }
  for (const [i, row] of [['k1', 'Fern', 1], ['k2', 'Moss', 2], ['k3', 'Ash', 3]].entries()) ws.getRow(2 + i).values = row
  if (total) ws.getCell('C5').value = { formula: 'SUM(C2:C4)', result: 6 }
  await wb.xlsx.writeFile(file)
  const zip = await JSZip.loadAsync(readFileSync(file))
  let xml = await zip.file(SHEET).async('string')
  const styled = /<c r="A1" s="(\d+)"/.exec(xml)[1]
  const end = [1048574, 1048575, 1048576].map(r => `<row r="${r}" spans="1:16384"><c r="A${r}" s="${styled}"/><c r="C${r}" s="${styled}"/><c r="XFD${r}" s="0"/></row>`).join('')
  xml = xml.replace(/<dimension ref="[^"]*"\/>/, '<dimension ref="A1:XFD1048576"/>')
    .replace(/<cols>[\s\S]*?<\/cols>|(?=<sheetData)/, `<cols><col min="1" max="16384" width="9" style="${styled}"/></cols>`)
    .replace('</sheetData>', end + '</sheetData>')
  zip.file(SHEET, xml)
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
}
const sheetXml = async () => (await JSZip.loadAsync(readFileSync(file))).file(SHEET).async('string')
const rowsIn = xml => [...xml.matchAll(/<row\b[^>]*\br="(\d+)"/g)].map(m => Number(m[1]))

it('T-U-042 an add, a change and a removal on a sheet declaring every cell touch only the list, and stay small and quick', async () => {
  await farBook()
  const before = await sheetXml()
  const c = spreadsheetConnector(file, contract)
  expect((await c.read()).map(r => r.id)).toEqual(['k1', 'k2', 'k3'])
  const start = performance.now()
  await c.write([{ op: 'add', fields: { id: 'k4', name: 'Elm' } }])
  let xml = await sheetXml()
  expect(rowsIn(xml)).toEqual([1, 2, 3, 4, 5, 1048574, 1048575, 1048576])
  expect(xml.length).toBeLessThan(before.length + 400)
  await c.write([{ op: 'set', id: 'k4', fields: { name: 'Oak' } }])
  await c.write([{ op: 'remove', id: 'k2' }])
  xml = await sheetXml()
  expect(rowsIn(xml)).toEqual([1, 2, 3, 4, 5, 1048574, 1048575, 1048576])
  expect(performance.now() - start).toBeLessThan(5_000)
  const rows = XLSX.utils.sheet_to_json(XLSX.read(readFileSync(file)).Sheets.List, { header: 1, blankrows: false })
  expect(rows.slice(1, 4).map(r => r.slice(0, 2))).toEqual([['k1', 'Fern'], ['k3', 'Ash'], ['k4', 'Oak']])
  expect((await c.read()).map(r => r.id)).toEqual(['k1', 'k3', 'k4'])
})

it('T-U-042 a total under the data still ends the list and refuses an add into it on a sheet declaring every cell', async () => {
  await farBook({ total: true })
  const before = readFileSync(file)
  const c = spreadsheetConnector(file, contract)
  expect((await c.read()).map(r => r.id)).toEqual(['k1', 'k2', 'k3'])
  await expect(c.write([{ op: 'add', fields: { id: 'k4', name: 'Elm' } }])).rejects.toMatchObject({ code: 'no-room' })
  expect(readFileSync(file)).toEqual(before)
})

it('T-U-042 an Excel table made over whole columns takes an add and a removal as quickly as the same short list', async () => {
  // Formatting whole columns as a table declares every row of the sheet as the table's.
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  const extra = ['North', 'South', 'East', 'West', 'Up', 'Down']
  ws.addTable({ name: 'Things', ref: 'A1', headerRow: true, columns: ['Code', 'Name', ...extra].map(name => ({ name })),
    rows: [['k1', 'Fern'], ['k2', 'Moss'], ['k3', 'Ash']].map(r => [...r, ...extra.map(() => 1)]) })
  await wb.xlsx.writeFile(file)
  const zip = await JSZip.loadAsync(readFileSync(file))
  const table = await zip.file('xl/tables/table1.xml').async('string')
  const whole = table.replace(/(<table\b[^>]*\bref=")A1:H4"/, '$1A1:H1048576"').replace(/(<autoFilter\b[^>]*\bref=")A1:H4"/, '$1A1:H1048576"')
  expect(whole).not.toBe(table)
  zip.file('xl/tables/table1.xml', whole)
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const c = spreadsheetConnector(file, contract)
  await c.read()
  const start = performance.now()
  await c.write([{ op: 'add', fields: { id: 'k4', name: 'Elm' } }])
  await c.write([{ op: 'remove', id: 'k1' }])
  expect(performance.now() - start).toBeLessThan(5_000)
  // The list's old last row stays, emptied, as after any removal; no other row is added.
  expect(rowsIn(await sheetXml())).toEqual([1, 2, 3, 4, 5])
  expect((await c.read()).map(r => r.id)).toEqual(['k2', 'k3', 'k4'])
})
