// The sheets of a workbook with no contract yet (`data sheets`, REQ-007.8): the engine reads the
// workbook on a stand-in heading. A heading over formulas can't stand in for a list, so the next
// one is tried. Made-up workbooks only.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { workbookSheets } from './workbookSheets'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'workbook-sheets-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function book(sheets: Record<string, Array<Array<string | number | { formula: string; result: number }>>>) {
  const file = join(dir, 'book.xlsx'), wb = new ExcelJS.Workbook()
  for (const [name, rows] of Object.entries(sheets)) { const ws = wb.addWorksheet(name); for (const row of rows) ws.addRow(row) }
  await wb.xlsx.writeFile(file)
  return file
}

test('lists the sheets and the look-alike ones when each sheet\'s first heading is over formulas', async () => {
  const rows = [['Total', 'Name', 'Email'], [{ formula: '1+1', result: 2 }, 'Ann', 'ann@example.com'], [{ formula: '2+2', result: 4 }, 'Bo', 'bo@example.com']]
  const file = await book({ 'Contacts Jan': rows, 'Contacts Feb': rows })
  const found = await workbookSheets(file)
  expect(found.sheets).toStrictEqual(['Contacts Jan', 'Contacts Feb'])
  expect(found.lookAlike).toStrictEqual([{ sheets: ['Contacts Jan', 'Contacts Feb'], latest: null }])
})

test('lists the sheets of a workbook whose headings are all over formulas, with none look-alike', async () => {
  const file = await book({ Sums: [['Total', 'Double'], [{ formula: '1+1', result: 2 }, { formula: '2*2', result: 4 }]] })
  await expect(workbookSheets(file)).resolves.toStrictEqual({ file: 'book.xlsx', headerRow: 1, sheets: ['Sums'], tables: [], lookAlike: [] })
})
