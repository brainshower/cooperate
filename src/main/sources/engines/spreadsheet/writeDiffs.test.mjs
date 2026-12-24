// What each spreadsheet write does to a workbook made by Excel, Numbers or LibreOffice, part by
// part (Test Plan T-U-040, T-U-042): the expected change is written out by hand, piece by piece
// of XML, and anything else the write changed fails the test. Values are read back with ExcelJS,
// a reader the engine doesn't use. All fixtures are made-up data.
//
// A write does the same few things to the workbook around the change, each on purpose:
// - the calculation chain (xl/calcChain.xml) goes, with its entries in the content types and
//   the workbook's relationships: Excel rebuilds it, and a stale one makes Excel repair the file;
// - the workbook asks Excel to recalculate on open (fullCalcOnLoad="1"): results of formulas
//   that read the list are stale until then;
// - the sheet's <dimension> goes: a stale used range hides new rows from some readers;
// - a new string goes at the end of the string table, whose optional counts are left out.
import { readFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { URL, fileURLToPath } from 'node:url'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { spreadsheetConnector } from './spreadsheetConnector'
import { partsDiff } from '../../../../test/fileDiff'

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url))
const CORPUS = fileURLToPath(new URL('../stress/corpus/spreadsheet/', import.meta.url))
const stockContract = JSON.parse(readFileSync(join(FIXTURES, 'extensions/inventory/sources/stock.contract.json'), 'utf8'))
const listContract = (headerRow) => ({ sheet: 'List', headerRow, identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, label: { column: 'Name', type: 'text' } } })

let work
beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'xlsx-write-diffs-')) })
afterEach(() => rmSync(work, { recursive: true, force: true }))
const copy = (from, name = 'book.xlsx') => { const file = join(work, name); cpSync(from, file); return file }
const original = (from) => cellsOf(copy(from, 'original.xlsx'))
/** Runs one write and gives the workbook before and after. */
async function written(from, contract, plan) {
  const file = copy(from), before = readFileSync(file)
  const engine = spreadsheetConnector(file, contract)
  await engine.read()
  await engine.write(plan)
  return { before, after: readFileSync(file), file }
}
/** Every cell's value on every sheet, as ExcelJS reads it. */
async function cellsOf(file) {
  const book = new ExcelJS.Workbook(); await book.xlsx.readFile(file)
  const cells = {}
  book.eachSheet(sheet => sheet.eachRow({ includeEmpty: false }, row => row.eachCell({ includeEmpty: false }, cell => {
    const v = cell.value
    cells[`${sheet.name}!${cell.address}`] = v && typeof v === 'object' && 'formula' in v ? `=${v.formula}` : v instanceof Date ? v.toISOString().slice(0, 10) : v
  })))
  return cells
}

// ---- Excel (Microsoft Excel for Mac): the stock list with a total beside it -----------------
const STOCK = join(FIXTURES, 'extensions/inventory/test-files/stock-total-beside.xlsx')
// The changes every write makes to this workbook around the list (see the top of the file).
const excelAround = {
  '[Content_Types].xml': [{ at: 'Override', removed: ['<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/>'], added: [] }],
  'xl/workbook.xml': [{ at: 'calcPr', removed: ['<calcPr calcId="191029"/>'], added: ['<calcPr calcId="191029" fullCalcOnLoad="1"/>'] }],
  'xl/_rels/workbook.xml.rels': [{ at: 'Relationship', removed: ['<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/>'], added: [] }],
}
const stockDimension = { at: 'dimension', removed: ['<dimension ref="A1:H9"/>'], added: [] }
const stockStrings = { at: 'sst', removed: ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="33" uniqueCount="26">'], added: ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'] }

it('T-U-040 Excel: a set of a number changes only that cell\'s value', async () => {
  const { before, after, file } = await written(STOCK, stockContract, [{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }])
  expect(await partsDiff(before, after)).toEqual({
    added: [], removed: ['xl/calcChain.xml'],
    changed: { ...excelAround, 'xl/worksheets/sheet1.xml': [stockDimension, { at: 'D3', removed: ['<v>12'], added: ['<v>3'] }] },
  })
  // A second reader agrees: D3 is 3, and every other cell of every sheet is as it was.
  const was = await original(STOCK), now = await cellsOf(file)
  expect(now['Stock!D3']).toBe(3)
  expect({ ...now, 'Stock!D3': was['Stock!D3'] }).toEqual(was)
})

it('T-U-040 Excel: a set of a new text adds one string at the end of the table and points the cell at it', async () => {
  const { before, after } = await written(STOCK, stockContract, [{ op: 'set', id: 'PAP-A4', fields: { name: 'Paper, A4 white' } }])
  expect(await partsDiff(before, after)).toEqual({
    added: [], removed: ['xl/calcChain.xml'],
    changed: {
      ...excelAround,
      // String 8 is "Copy paper, A4 (box)"; the table had 26 strings, so the new one is number 26.
      'xl/worksheets/sheet1.xml': [stockDimension, { at: 'B3', removed: ['<v>8'], added: ['<v>26'] }],
      'xl/sharedStrings.xml': [stockStrings, { at: 'sst', removed: [], added: ['<si>', '<t xml:space="preserve">Paper, A4 white', '</t>', '</si>'] }],
    },
  })
})

it('T-U-042 Excel: an add writes one new row in the list\'s look and grows the list\'s rules, and nothing else', async () => {
  const { before, after, file } = await written(STOCK, stockContract, [{ op: 'add', fields: { sku: 'X-1', name: 'Tape', location: 'Shelf B', quantity: 1, reorderAt: 0 } }])
  expect(await partsDiff(before, after)).toEqual({
    added: [], removed: ['xl/calcChain.xml'],
    changed: {
      ...excelAround,
      'xl/worksheets/sheet1.xml': [
        stockDimension,
        // After row 9, the last item: "X-1" and "Tape" are new strings 26 and 27; "Shelf B" is
        // string 14 already; the date column takes the row above's look (style 2).
        { at: 'F9', removed: [], added: ['<row r="10">', '<c r="A10" t="s">', '<v>26', '</v>', '</c>', '<c r="B10" t="s">', '<v>27', '</v>', '</c>', '<c r="C10" t="s">', '<v>14', '</v>', '</c>', '<c r="D10">', '<v>1', '</v>', '</c>', '<c r="E10">', '<v>0', '</v>', '</c>', '<c r="F10" s="2"/>', '</row>'] },
        // The colour rule on the quantities and the dropdown on the locations run to the new row.
        { at: 'conditionalFormatting', removed: ['<conditionalFormatting sqref="D3:D9">'], added: ['<conditionalFormatting sqref="D3:D10">'] },
        { at: 'xm:sqref', removed: ['<xm:sqref>C3:C9'], added: ['<xm:sqref>C3:C10'] },
      ],
      'xl/sharedStrings.xml': [stockStrings, { at: 'sst', removed: [], added: ['<si>', '<t xml:space="preserve">X-1', '</t>', '</si>', '<si>', '<t xml:space="preserve">Tape', '</t>', '</si>'] }],
    },
  })
  const was = await original(STOCK), now = await cellsOf(file)
  expect(Object.fromEntries(Object.entries(now).filter(([k]) => /^Stock![A-F]10$/.test(k)))).toEqual({ 'Stock!A10': 'X-1', 'Stock!B10': 'Tape', 'Stock!C10': 'Shelf B', 'Stock!D10': 1, 'Stock!E10': 0 })
  for (const k of Object.keys(was)) expect(now[k], k).toEqual(was[k])
})

it('T-U-042 Excel: a remove moves the rows below up in the list\'s columns only, and the rows above stay as Excel wrote them', async () => {
  const { before, after, file } = await written(STOCK, stockContract, [{ op: 'remove', id: 'PEN-BLK' }])
  const diff = await partsDiff(before, after, { rows: true })
  const { 'xl/worksheets/sheet1.xml': sheet, ...around } = diff.changed
  expect({ ...diff, changed: around }).toEqual({ added: [], removed: ['xl/calcChain.xml'], changed: excelAround })
  // PEN-BLK is row 4: row 3, the headers and everything after row 9 are untouched.
  expect(sheet.map(h => h.at)).toEqual(['dimension', 'row 4', 'conditionalFormatting', 'xm:sqref'])
  expect(sheet[1].removed.map(row => /^<row r="(\d+)"/.exec(row)[1])).toEqual(['4', '5', '6', '7', '8', '9'])
  // Rows 5 to 9 written one row up, cell for cell; row 9 keeps only its date column's look.
  expect(sheet[1].added).toEqual([
    '<row r="4" spans="1:6" x14ac:dyDescent="0.2"><c r="A4" t="s"><v>12</v></c><c r="B4" t="s"><v>13</v></c><c r="C4" t="s"><v>14</v></c><c r="D4"><v>18</v></c><c r="E4"><v>6</v></c><c r="F4" s="2"><v>46323</v></c></row>',
    '<row r="5" spans="1:6" x14ac:dyDescent="0.2"><c r="A5" t="s"><v>15</v></c><c r="B5" t="s"><v>16</v></c><c r="C5" t="s"><v>14</v></c><c r="D5"><v>7</v></c><c r="E5"><v>3</v></c><c r="F5" s="2"><v>46323</v></c></row>',
    '<row r="6" spans="1:6" x14ac:dyDescent="0.2"><c r="A6" t="s"><v>17</v></c><c r="B6" t="s"><v>18</v></c><c r="C6" t="s"><v>19</v></c><c r="D6"><v>2</v></c><c r="E6"><v>6</v></c><c r="F6" s="2"><v>46346</v></c></row>',
    '<row r="7" spans="1:6" x14ac:dyDescent="0.2"><c r="A7" t="s"><v>20</v></c><c r="B7" t="s"><v>21</v></c><c r="C7" t="s"><v>22</v></c><c r="D7"><v>4</v></c><c r="E7"><v>2</v></c><c r="F7" s="2"><v>46344</v></c></row>',
    '<row r="8" spans="1:6" x14ac:dyDescent="0.2"><c r="A8" t="s"><v>23</v></c><c r="B8" t="s"><v>24</v></c><c r="C8" t="s"><v>22</v></c><c r="D8"><v>0</v></c><c r="E8"><v>2</v></c><c r="F8" s="2"><v>46344</v></c></row>',
    '<row r="9" spans="1:6" x14ac:dyDescent="0.2"><c r="F9" s="2"/></row>',
  ])
  expect(sheet[2]).toEqual({ at: 'conditionalFormatting', removed: ['<conditionalFormatting sqref="D3:D9">'], added: ['<conditionalFormatting sqref="D3:D8">'] })
  expect(sheet[3]).toEqual({ at: 'xm:sqref', removed: ['<xm:sqref>C3:C9'], added: ['<xm:sqref>C3:C8'] })
  // A second reader: rows 5 to 9 of the list's columns A to F are now rows 4 to 8, row 9 is
  // empty there, and the total beside the list (column H) hasn't moved.
  const was = await original(STOCK), now = await cellsOf(file)
  const want = { ...was }
  for (const c of 'ABCDEF') {
    for (let r = 4; r < 9; r++) { if (was[`Stock!${c}${r + 1}`] === undefined) delete want[`Stock!${c}${r}`]; else want[`Stock!${c}${r}`] = was[`Stock!${c}${r + 1}`] }
    delete want[`Stock!${c}9`]
  }
  expect(now).toEqual(want)
  expect([now['Stock!A4'], now['Stock!H3']]).toEqual(['TAPE-MSK', was['Stock!H3']])
})

it('T-U-040 Excel: a write with nothing to change, and an undo, leave the workbook byte for byte', async () => {
  const file = copy(STOCK), original = readFileSync(file)
  const engine = spreadsheetConnector(file, stockContract); await engine.read()
  await engine.write([])
  expect(readFileSync(file).equals(original)).toBe(true)
  const prepared = await engine.prepare([{ op: 'set', id: 'PAP-A4', fields: { quantity: 3 } }, { op: 'remove', id: 'PEN-BLK' }])
  const done = prepared.commit()
  expect(readFileSync(file).equals(original)).toBe(false)
  done.restore()
  expect(readFileSync(file).equals(original)).toBe(true)
})

// ---- Apple Numbers: an Excel export with a title row above the list ------------------------
const NUMBERS = join(CORPUS, 'numbers.xlsx')
const numbersAround = { 'xl/workbook.xml': [{ at: 'sheet', removed: [], added: ['<calcPr fullCalcOnLoad="1"/>'] }] }
const numbersDimension = { at: 'dimension', removed: ['<dimension ref="A2:B4"/>'], added: [] }
const numbersStrings = { at: 'sst', removed: ['<sst uniqueCount="7" xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'], added: ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'] }

it('T-U-040 Numbers: a set, an add and a remove each change only what they mean to', async () => {
  // Numbers keeps no calculation chain and no recalculation setting: the write adds the setting.
  const set = await written(NUMBERS, listContract(2), [{ op: 'set', id: 'r2', fields: { label: 'Fern, tall' } }])
  expect(await partsDiff(set.before, set.after)).toEqual({ added: [], removed: [], changed: {
    ...numbersAround,
    'xl/worksheets/sheet1.xml': [numbersDimension, { at: 'B4', removed: ['<v>6'], added: ['<v>7'] }],
    'xl/sharedStrings.xml': [numbersStrings, { at: 'sst', removed: [], added: ['<si>', '<t xml:space="preserve">Fern, tall', '</t>', '</si>'] }],
  } })

  const add = await written(NUMBERS, listContract(2), [{ op: 'add', fields: { id: 'r3', label: 'Moss' } }])
  expect(await partsDiff(add.before, add.after, { rows: true })).toEqual({ added: [], removed: [], changed: {
    ...numbersAround,
    // The new row takes the last row's cell looks (6 and 7), not its custom height.
    'xl/worksheets/sheet1.xml': [numbersDimension, { at: 'row 4', removed: [], added: ['<row r="5"><c r="A5" t="s" s="6"><v>7</v></c><c r="B5" t="s" s="7"><v>8</v></c></row>'] }],
    'xl/sharedStrings.xml': [numbersStrings, { at: 'sst', removed: [], added: ['<si>', '<t xml:space="preserve">r3', '</t>', '</si>', '<si>', '<t xml:space="preserve">Moss', '</t>', '</si>'] }],
  } })

  const remove = await written(NUMBERS, listContract(2), [{ op: 'remove', id: 'r1' }])
  expect(await partsDiff(remove.before, remove.after, { rows: true })).toEqual({ added: [], removed: [], changed: {
    ...numbersAround,
    'xl/worksheets/sheet1.xml': [numbersDimension, {
      at: 'row 3',
      removed: [
        '<row r="3" ht="20.25" customHeight="1"><c r="A3" t="s" s="4"><v>3</v></c><c r="B3" t="s" s="5"><v>4</v></c></row>',
        '<row r="4" ht="20.05" customHeight="1"><c r="A4" t="s" s="6"><v>5</v></c><c r="B4" t="s" s="7"><v>6</v></c></row>',
      ],
      // r2 moves up with its height and looks; the emptied last row keeps its cells' looks.
      added: [
        '<row r="3" ht="20.05" customHeight="1"><c r="A3" t="s" s="6"><v>5</v></c><c r="B3" t="s" s="7"><v>6</v></c></row>',
        '<row r="4"><c r="A4" s="6"/><c r="B4" s="7"/></row>',
      ],
    }],
  } })
})

// ---- LibreOffice Calc: an Excel export, which writes every row's height and flags ------------
const CALC = join(CORPUS, 'libreoffice.xlsx')
const calcAround = { 'xl/workbook.xml': [{ at: 'calcPr', removed: ['<calcPr iterateCount="100" refMode="A1" iterate="false" iterateDelta="0.0001"/>'], added: ['<calcPr iterateCount="100" refMode="A1" iterate="false" iterateDelta="0.0001" fullCalcOnLoad="1"/>'] }] }
const calcDimension = { at: 'dimension', removed: ['<dimension ref="A1:B3"/>'], added: [] }
const calcStrings = { at: 'sst', removed: ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">'], added: ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'] }
const calcRow = (r) => `<row r="${r}" customFormat="false" ht="13.8" hidden="false" customHeight="false" outlineLevel="0" collapsed="false">`

it('T-U-040 LibreOffice: a set and an add each change only what they mean to', async () => {
  const set = await written(CALC, listContract(1), [{ op: 'set', id: 'r2', fields: { label: 'Fern, tall' } }])
  expect(await partsDiff(set.before, set.after)).toEqual({ added: [], removed: [], changed: {
    ...calcAround,
    'xl/sharedStrings.xml': [calcStrings, { at: 'sst', removed: [], added: ['<si>', '<t xml:space="preserve">Fern, tall', '</t>', '</si>'] }],
    // The changed cell is written anew, so its attributes come in the library's order.
    'xl/worksheets/sheet1.xml': [calcDimension, { at: 'B3', removed: ['<c r="B3" s="0" t="s">', '<v>5'], added: ['<c r="B3" t="s" s="0">', '<v>6'] }],
  } })

  const add = await written(CALC, listContract(1), [{ op: 'add', fields: { id: 'r3', label: 'Moss' } }])
  expect(await partsDiff(add.before, add.after, { rows: true })).toEqual({ added: [], removed: [], changed: {
    ...calcAround,
    'xl/sharedStrings.xml': [calcStrings, { at: 'sst', removed: [], added: ['<si>', '<t xml:space="preserve">r3', '</t>', '</si>', '<si>', '<t xml:space="preserve">Moss', '</t>', '</si>'] }],
    'xl/worksheets/sheet1.xml': [calcDimension, { at: 'row 3', removed: [], added: ['<row r="4"><c r="A4" t="s" s="0"><v>6</v></c><c r="B4" t="s" s="0"><v>7</v></c></row>'] }],
  } })
})

it('T-U-042 LibreOffice: a remove moves the row up as LibreOffice wrote it, without making its height a custom one', async () => {
  // LibreOffice writes customHeight="false" and hidden="false" on every row. Moving a row once
  // gave it customHeight="1", a look it never had, and the check refused every such removal.
  const { before, after, file } = await written(CALC, listContract(1), [{ op: 'remove', id: 'r1' }])
  expect(await partsDiff(before, after, { rows: true })).toEqual({ added: [], removed: [], changed: {
    ...calcAround,
    'xl/worksheets/sheet1.xml': [calcDimension, {
      at: 'row 2',
      removed: [
        `${calcRow(2)}<c r="A2" s="0" t="s"><v>2</v></c><c r="B2" s="0" t="s"><v>3</v></c></row>`,
        `${calcRow(3)}<c r="A3" s="0" t="s"><v>4</v></c><c r="B3" s="0" t="s"><v>5</v></c></row>`,
      ],
      // r2 is row 2 now, with row 3's height and flags; the emptied row keeps its cells' look.
      added: [
        `${calcRow(2)}<c r="A2" t="s" s="0"><v>4</v></c><c r="B2" t="s" s="0"><v>5</v></c></row>`,
        '<row r="3" customFormat="false" outlineLevel="0" collapsed="false"><c r="A3" s="0"/><c r="B3" s="0"/></row>',
      ],
    }],
  } })
  expect(await cellsOf(file)).toEqual({ 'List!A1': 'ID', 'List!B1': 'Name', 'List!A2': 'r2', 'List!B2': 'Fern' })
})

it('T-U-040 Numbers and LibreOffice: an undo leaves the workbook byte for byte', async () => {
  for (const [from, contract] of [[NUMBERS, listContract(2)], [CALC, listContract(1)]]) {
    const file = copy(from), original = readFileSync(file)
    const engine = spreadsheetConnector(file, contract); await engine.read()
    const done = (await engine.prepare([{ op: 'set', id: 'r1', fields: { label: 'Aster, blue' } }, { op: 'add', fields: { id: 'r3', label: 'Moss' } }])).commit()
    expect(readFileSync(file).equals(original)).toBe(false)
    done.restore()
    expect(readFileSync(file).equals(original), from).toBe(true)
  }
})

// ---- Excel: a budget whose Left and % columns are shared formulas -------------------------------
const BUDGET = join(FIXTURES, 'extensions/budget/test-files/budget-room.xlsx')
const budgetContract = JSON.parse(readFileSync(join(FIXTURES, 'extensions/budget/sources/budget.contract.json'), 'utf8'))
// This workbook already asks Excel to recalculate on open, so the workbook part stays as it is.
const budgetAround = {
  '[Content_Types].xml': excelAround['[Content_Types].xml'],
  'xl/_rels/workbook.xml.rels': excelAround['xl/_rels/workbook.xml.rels'],
}
const budgetDimension = { at: 'dimension', removed: ['<dimension ref="A1:F12"/>'], added: [] }
// Rows 4 to 9 as Excel wrote them: D and E are shared formulas, written once in row 4.
const budgetRows = [
  '<row r="4" x14ac:dyDescent="0.2"><c r="A4" t="s"><v>7</v></c><c r="B4" s="3"><v>1200</v></c><c r="C4" s="3"><v>1200</v></c><c r="D4" s="3"><f t="shared" ref="D4:D9" si="0">B4-C4</f><v>0</v></c><c r="E4" s="4"><f t="shared" ref="E4:E9" si="1">IF(B4=0,"",C4/B4)</f><v>1</v></c><c r="F4" t="s"><v>8</v></c><c r="H4" s="2" t="s"><v>17</v></c><c r="I4" s="5"><f>SUM(B:B)</f></c><c r="J4" s="5"><f>SUM(C:C)</f></c><c r="K4" s="5"><f>SUM(D:D)</f></c></row>',
  '<row r="5" x14ac:dyDescent="0.2"><c r="A5" t="s"><v>9</v></c><c r="B5" s="3"><v>450</v></c><c r="C5" s="3"><v>312.39999999999998</v></c><c r="D5" s="3"><f t="shared" si="0"/><v>137.60000000000002</v></c><c r="E5" s="4"><f t="shared" si="1"/><v>0.69422222222222219</v></c><c r="F5" t="s"><v>8</v></c><c r="H5" t="s"><v>18</v></c><c r="K5" s="3"><f>Income-J4</f><v>1019.8999999999996</v></c></row>',
  '<row r="6" spans="1:6" x14ac:dyDescent="0.2"><c r="A6" t="s"><v>10</v></c><c r="B6" s="3"><v>120</v></c><c r="C6" s="3"><v>96.5</v></c><c r="D6" s="3"><f t="shared" si="0"/><v>23.5</v></c><c r="E6" s="4"><f t="shared" si="1"/><v>0.8041666666666667</v></c><c r="F6" t="s"><v>11</v></c></row>',
  '<row r="7" spans="1:6" x14ac:dyDescent="0.2"><c r="A7" t="s"><v>12</v></c><c r="B7" s="3"><v>180</v></c><c r="C7" s="3"><v>0</v></c><c r="D7" s="3"><f t="shared" si="0"/><v>180</v></c><c r="E7" s="4"><f t="shared" si="1"/><v>0</v></c><c r="F7" t="s"><v>13</v></c></row>',
  '<row r="8" spans="1:6" x14ac:dyDescent="0.2"><c r="A8" t="s"><v>14</v></c><c r="B8" s="3"><v>150</v></c><c r="C8" s="3"><v>171.2</v></c><c r="D8" s="3"><f t="shared" si="0"/><v>-21.199999999999989</v></c><c r="E8" s="4"><f t="shared" si="1"/><v>1.1413333333333333</v></c><c r="F8" t="s"><v>15</v></c></row>',
  '<row r="9" spans="1:6" x14ac:dyDescent="0.2"><c r="A9" t="s"><v>16</v></c><c r="B9" s="3"><v>300</v></c><c r="C9" s="3"><v>300</v></c><c r="D9" s="3"><f t="shared" si="0"/><v>0</v></c><c r="E9" s="4"><f t="shared" si="1"/><v>1</v></c><c r="F9" t="s"><v>8</v></c></row>',
]

it('T-U-042 Excel budget: an add carries the formulas down to the new row; the shared formulas become one per cell, and nothing else in their rows changes', async () => {
  // Before an add or a remove the engine gives each cell of a shared formula its own copy of it
  // (the library loses a shared formula's other cells when its first cell moves). The rows'
  // other cells, "" notes and 312.39999999999998 included, stay as Excel wrote them.
  const { before, after } = await written(BUDGET, budgetContract, [{ op: 'add', fields: { category: 'Gifts', planned: 100, spent: 20 } }])
  expect(await partsDiff(before, after, { rows: true })).toEqual({ added: [], removed: ['xl/calcChain.xml'], changed: {
    ...budgetAround,
    'xl/worksheets/sheet1.xml': [budgetDimension, { at: 'row 4', removed: budgetRows, added: [
      '<row r="4" x14ac:dyDescent="0.2"><c r="A4" t="s"><v>7</v></c><c r="B4" s="3"><v>1200</v></c><c r="C4" s="3"><v>1200</v></c><c r="D4" s="3"><f>B4-C4</f><v>0</v></c><c r="E4" s="4"><f>IF(B4=0,"",C4/B4)</f><v>1</v></c><c r="F4" t="s"><v>8</v></c><c r="H4" s="2" t="s"><v>17</v></c><c r="I4" s="5"><f>SUM(B:B)</f></c><c r="J4" s="5"><f>SUM(C:C)</f></c><c r="K4" s="5"><f>SUM(D:D)</f></c></row>',
      '<row r="5" x14ac:dyDescent="0.2"><c r="A5" t="s"><v>9</v></c><c r="B5" s="3"><v>450</v></c><c r="C5" s="3"><v>312.39999999999998</v></c><c r="D5" s="3"><f>B5-C5</f><v>137.60000000000002</v></c><c r="E5" s="4"><f>IF(B5=0,"",C5/B5)</f><v>0.69422222222222219</v></c><c r="F5" t="s"><v>8</v></c><c r="H5" t="s"><v>18</v></c><c r="K5" s="3"><f>Income-J4</f><v>1019.8999999999996</v></c></row>',
      '<row r="6" spans="1:6" x14ac:dyDescent="0.2"><c r="A6" t="s"><v>10</v></c><c r="B6" s="3"><v>120</v></c><c r="C6" s="3"><v>96.5</v></c><c r="D6" s="3"><f>B6-C6</f><v>23.5</v></c><c r="E6" s="4"><f>IF(B6=0,"",C6/B6)</f><v>0.8041666666666667</v></c><c r="F6" t="s"><v>11</v></c></row>',
      '<row r="7" spans="1:6" x14ac:dyDescent="0.2"><c r="A7" t="s"><v>12</v></c><c r="B7" s="3"><v>180</v></c><c r="C7" s="3"><v>0</v></c><c r="D7" s="3"><f>B7-C7</f><v>180</v></c><c r="E7" s="4"><f>IF(B7=0,"",C7/B7)</f><v>0</v></c><c r="F7" t="s"><v>13</v></c></row>',
      '<row r="8" spans="1:6" x14ac:dyDescent="0.2"><c r="A8" t="s"><v>14</v></c><c r="B8" s="3"><v>150</v></c><c r="C8" s="3"><v>171.2</v></c><c r="D8" s="3"><f>B8-C8</f><v>-21.199999999999989</v></c><c r="E8" s="4"><f>IF(B8=0,"",C8/B8)</f><v>1.1413333333333333</v></c><c r="F8" t="s"><v>15</v></c></row>',
      '<row r="9" spans="1:6" x14ac:dyDescent="0.2"><c r="A9" t="s"><v>16</v></c><c r="B9" s="3"><v>300</v></c><c r="C9" s="3"><v>300</v></c><c r="D9" s="3"><f>B9-C9</f><v>0</v></c><c r="E9" s="4"><f>IF(B9=0,"",C9/B9)</f><v>1</v></c><c r="F9" t="s"><v>8</v></c></row>',
      '<row r="10"><c r="A10" t="s"><v>20</v></c><c r="B10" s="3"><v>100</v></c><c r="C10" s="3"><v>20</v></c><c r="D10" s="3"><f>B10-C10</f></c><c r="E10" s="4"><f>IF(B10=0,"",C10/B10)</f></c></row>',
    ] },
      { at: 'conditionalFormatting', removed: ['<conditionalFormatting sqref="E4:E9">'], added: ['<conditionalFormatting sqref="E4:E10">'] }],
    'xl/sharedStrings.xml': [
      { at: 'sst', removed: ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="22" uniqueCount="20">'], added: ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'] },
      { at: 'sst', removed: [], added: ['<si>', '<t xml:space="preserve">Gifts', '</t>', '</si>'] },
    ],
  } })
})

it('T-U-042 Excel budget: a remove moves the rows below up with their formulas moved, and leaves the emptied row its looks', async () => {
  // Each moved row's formulas keep the results saved with that row, not the ones of the row that
  // was there before; the workbook asks Excel to recalculate on open (keepResults.ts).
  const { before, after, file } = await written(BUDGET, budgetContract, [{ op: 'remove', id: 'Transport' }])
  expect(await partsDiff(before, after, { rows: true })).toEqual({ added: [], removed: ['xl/calcChain.xml'], changed: {
    ...budgetAround,
    'xl/worksheets/sheet1.xml': [budgetDimension, { at: 'row 4', removed: budgetRows, added: [
      '<row r="4" x14ac:dyDescent="0.2"><c r="A4" t="s"><v>7</v></c><c r="B4" s="3"><v>1200</v></c><c r="C4" s="3"><v>1200</v></c><c r="D4" s="3"><f>B4-C4</f><v>0</v></c><c r="E4" s="4"><f>IF(B4=0,"",C4/B4)</f><v>1</v></c><c r="F4" t="s"><v>8</v></c><c r="H4" s="2" t="s"><v>17</v></c><c r="I4" s="5"><f>SUM(B:B)</f></c><c r="J4" s="5"><f>SUM(C:C)</f></c><c r="K4" s="5"><f>SUM(D:D)</f></c></row>',
      '<row r="5" x14ac:dyDescent="0.2"><c r="A5" t="s"><v>9</v></c><c r="B5" s="3"><v>450</v></c><c r="C5" s="3"><v>312.39999999999998</v></c><c r="D5" s="3"><f>B5-C5</f><v>137.60000000000002</v></c><c r="E5" s="4"><f>IF(B5=0,"",C5/B5)</f><v>0.69422222222222219</v></c><c r="F5" t="s"><v>8</v></c><c r="H5" t="s"><v>18</v></c><c r="K5" s="3"><f>Income-J4</f><v>1019.8999999999996</v></c></row>',
      '<row r="6" spans="1:6" x14ac:dyDescent="0.2"><c r="A6" t="s"><v>12</v></c><c r="B6" s="3"><v>180</v></c><c r="C6" s="3"><v>0</v></c><c r="D6" s="3"><f>B6-C6</f><v>180</v></c><c r="E6" s="4"><f>IF(B6=0,"",C6/B6)</f><v>0</v></c><c r="F6" t="s"><v>13</v></c></row>',
      '<row r="7" spans="1:6" x14ac:dyDescent="0.2"><c r="A7" t="s"><v>14</v></c><c r="B7" s="3"><v>150</v></c><c r="C7" s="3"><v>171.2</v></c><c r="D7" s="3"><f>B7-C7</f><v>-21.199999999999989</v></c><c r="E7" s="4"><f>IF(B7=0,"",C7/B7)</f><v>1.1413333333333333</v></c><c r="F7" t="s"><v>15</v></c></row>',
      '<row r="8" spans="1:6" x14ac:dyDescent="0.2"><c r="A8" t="s"><v>16</v></c><c r="B8" s="3"><v>300</v></c><c r="C8" s="3"><v>300</v></c><c r="D8" s="3"><f>B8-C8</f><v>0</v></c><c r="E8" s="4"><f>IF(B8=0,"",C8/B8)</f><v>1</v></c><c r="F8" t="s"><v>8</v></c></row>',
      '<row r="9" spans="1:6" x14ac:dyDescent="0.2"><c r="B9" s="3"/><c r="C9" s="3"/><c r="D9" s="3"/><c r="E9" s="4"/></row>',
    ] },
      { at: 'conditionalFormatting', removed: ['<conditionalFormatting sqref="E4:E9">'], added: ['<conditionalFormatting sqref="E4:E8">'] }],
  } })
  const now = await cellsOf(file)
  expect([now['Budget!A6'], now['Budget!D6'], now['Budget!E8'], now['Budget!A9']]).toEqual(['Utilities', '=B6-C6', '=IF(B8=0,"",C8/B8)', undefined])
})
