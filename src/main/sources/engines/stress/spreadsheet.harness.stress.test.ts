import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { spreadsheetConnector } from '../spreadsheet/spreadsheetConnector'
import { addedAsMeant, filledFormula, sameRanges, sheetjsCells, sheetRanges, type RowChange, type SheetRanges } from './spreadsheet.checks'
import { insertChild, totalsRows } from './spreadsheet.variants'

// The stress harness's own checks (REQ-058 criterion 8): each must fail on the faults it is there to
// catch, so a pass of the variants run means something. All data here is made up.

it('T-S-026 a variant puts a part among the sheet\'s own parts, never inside one of them', () => {
  // A colour rule can hold an extLst of its own; the sheet's extLst comes later. A dropdown list
  // goes before the sheet's next part, not inside the rule.
  const sheet = '<worksheet><sheetData/><conditionalFormatting sqref="E4"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar><extLst><ext uri="{B025F937-C7B1-47D3-B67F-A62EFF666E3E}"><x14:id>{1}</x14:id></ext></extLst></cfRule></conditionalFormatting><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}"/></extLst></worksheet>'
  const out = insertChild(sheet, 'dataValidations', '<dataValidations count="1"/>')
  expect(out).toBe(sheet.replace('<pageMargins', '<dataValidations count="1"/><pageMargins'))
  // An attribute holding ">" does not end its tag early.
  const quoted = '<worksheet><sheetData/><dataValidations count="1"><dataValidation sqref="A1" error="a > b"><formula1>1</formula1></dataValidation></dataValidations><extLst/></worksheet>'
  expect(insertChild(quoted, 'hyperlinks', '<hyperlinks/>')).toBe(quoted.replace('<extLst/>', '<hyperlinks/><extLst/>'))
})

// ---- The Total Row check of an add -------------------------------------------------------------
const tmp = () => mkdtempSync(join(tmpdir(), 'harness-checks-'))
const listContract = { sheet: 'List', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, label: { column: 'Name', type: 'text' } } }
/** A table with a Total Row and a formula column filled down every row, each with its result, as
 * Excel saves it; then a real add through the engine. */
async function addedToTotalsTable(folder: string) {
  const file = join(folder, 'list.xlsx')
  const book = new ExcelJS.Workbook(), ws = book.addWorksheet('List')
  ws.addTable({ name: 'Things', ref: 'A1', headerRow: true, totalsRow: true,
    columns: [{ name: 'ID', totalsRowLabel: 'Total' }, { name: 'Name' }, { name: 'Calc', totalsRowFunction: 'sum' }],
    rows: [['k1', 'Fern', { formula: 'ROW()*2', result: 4 }], ['k2', 'Moss', { formula: 'ROW()*2', result: 6 }]] })
  await book.xlsx.writeFile(file)
  await editSheet(file, xml => xml.replace(/(<c r="C4"[^>]*>\s*<f>[^<]*<\/f>)(?:<v>[^<]*<\/v>)?/, '$1<v>10</v>'))
  const baseline = sheetjsCells(file), totals = await totalsRows(readFileSync(file), 1)
  const source = spreadsheetConnector(file, listContract)
  await source.read()
  ;(await source.prepare([{ op: 'add', fields: { id: 'new1', label: 'Ash' } }])).commit()
  return { file, baseline, totals }
}
async function editSheet(file: string, change: (xml: string) => string) {
  const zip = await JSZip.loadAsync(readFileSync(file))
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string'), next = change(xml)
  expect(next).not.toBe(xml)
  zip.file('xl/worksheets/sheet1.xml', next)
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
}
it('T-S-027 the add check passes the engine\'s add above a Total Row, and fails on each way the result could be wrong', async () => {
  const folder = tmp()
  try {
    const { file, baseline, totals } = await addedToTotalsTable(folder)
    const actual = sheetjsCells(file)
    // As written: the new row is 4, the Total Row moved to 5 with its formula and its last result.
    expect(addedAsMeant(baseline, actual, 'List', 'new1', 'Ash', totals)).toBe(4)
    expect([actual['List!A5'], actual['List!C5']]).toEqual([JSON.stringify(['Total', null, null]), JSON.stringify([10, 'SUBTOTAL(109,Things[Calc])', null])])
    await filledFormula(file, 'List', 4, 3, 'ROW()*2')
    const deepEqual = /deep-equal/
    const tampered: Array<[string, Record<string, string | undefined>, RegExp]> = [
      ['a Total Row cell changed', { 'List!A5': JSON.stringify(['Totals', null, null]) }, deepEqual],
      ['the Total Row\'s formula changed', { 'List!C5': JSON.stringify([10, 'SUBTOTAL(101,Things[Calc])', null]) }, deepEqual],
      ['the Total Row\'s result dropped', { 'List!C5': JSON.stringify([null, 'SUBTOTAL(109,Things[Calc])', null]) }, deepEqual],
      ['the Total Row\'s sum left where it was, on the new row', { 'List!C4': baseline['List!C4'], 'List!C5': undefined }, /left the Total Row cell List!C4 where it was/],
      ['a wrong formula filled down into the new row', { 'List!C4': JSON.stringify([12, 'ROW()*3', null]) }, deepEqual],
    ]
    for (const [what, change, why] of tampered) {
      const cells: Record<string, string> = { ...actual }
      for (const [k, v] of Object.entries(change)) { if (v === undefined) delete cells[k]; else cells[k] = v }
      expect(() => addedAsMeant(baseline, cells, 'List', 'new1', 'Ash', totals), what).toThrow(why)
    }
    // ExcelJS reads the formula SheetJS cannot see without a result: a wrong one fails.
    await editSheet(file, xml => xml.replace(/(<c r="C4"[^>]*>\s*<f>)ROW\(\)\*2(<\/f>)/, '$1ROW()*3$2'))
    await expect(filledFormula(file, 'List', 4, 3, 'ROW()*2')).rejects.toThrow(/formula column/)
  } finally { rmSync(folder, { recursive: true, force: true }) }
})

// ---- The range check -----------------------------------------------------------------------------
const none = { merges: [], validations: [], formats: [], links: [], tables: {}, filter: null, names: [] } as SheetRanges
const ranges = (r: Partial<SheetRanges>): SheetRanges => ({ ...none, ...r })
// The list is in columns A:C; row 5 goes and rows 6..10 move up.
const removal: RowChange = { kind: 'remove', r: 5, B: 10, c1: 1, c2: 3 }
it('T-S-028 the range check takes a range that moved with its cells, or kept covering a row the write left empty', () => {
  const before = ranges({ validations: ['C2:C10', 'B7', 'B20:B30'], formats: ['A2:C100', 'E1:E50'], merges: ['A12:B12', 'E6:F6'], links: ['B8'], tables: { Things: { ref: 'A1:C10', filter: 'A1:C10' } }, filter: '$A$1:$C$10', names: ['Items=List!$A$2:$C$10', 'Pick=List!$B$8', 'Elsewhere=Other!$B$8'] })
  const exact = ranges({ validations: ['C2:C9', 'B6', 'B20:B30'], formats: ['A2:C100', 'E1:E50'], merges: ['A12:B12', 'E6:F6'], links: ['B7'], tables: { Things: { ref: 'A1:C9', filter: 'A1:C9' } }, filter: '$A$1:$C$9', names: ['Items=List!$A$2:$C$10', 'Pick=List!$B$7', 'Elsewhere=Other!$B$8'] })
  expect(() => sameRanges(before, exact, 'List', removal)).not.toThrow()
  // The emptied row 10 may stay covered.
  expect(() => sameRanges(before, { ...exact, validations: ['C2:C10', 'B6', 'B20:B30'], tables: { Things: { ref: 'A1:C10', filter: 'A1:C10' } } }, 'List', removal)).not.toThrow()
  // An add on row 11 under the list: a range ending on row 10 may take the new row in, nothing moves.
  const add: RowChange = { kind: 'add', n: 11, total: false, c1: 1, c2: 3 }
  const listed = ranges({ validations: ['C2:C10', 'B20:B30'], tables: { Things: { ref: 'A1:C10', filter: 'A1:C10' } } })
  expect(() => sameRanges(listed, ranges({ validations: ['C2:C11', 'B20:B30'], tables: { Things: { ref: 'A1:C11', filter: 'A1:C11' } } }), 'List', add)).not.toThrow()
  // With a Total Row on 11, it moves to 12 and the table grows over it.
  const total: RowChange = { kind: 'add', n: 11, total: true, c1: 1, c2: 3 }
  expect(() => sameRanges(ranges({ tables: { Things: { ref: 'A1:C11', filter: 'A1:C10' } } }), ranges({ tables: { Things: { ref: 'A1:C12', filter: 'A1:C11' } } }), 'List', total)).not.toThrow()
})
it.each<[string, Partial<SheetRanges>, Partial<SheetRanges>, RowChange, RegExp]>([
  ['a dropdown left on cells that moved away', { validations: ['B7'] }, { validations: ['B7'] }, removal, /dropdown on B7 is B7, expected B6/],
  ['a dropdown moved too far', { validations: ['C2:C10'] }, { validations: ['C1:C9'] }, removal, /took in C1/],
  ['a dropdown that lost cells it still covers', { validations: ['C2:C10'] }, { validations: ['C2:C8'] }, removal, /lost C9/],
  ['a dropdown dropped', { validations: ['C2:C10', 'C20'] }, { validations: ['C20'] }, removal, /1 after the write, expected 2/],
  ['a colour rule beside the list moved with it', { formats: ['E6:E8'] }, { formats: ['E5:E7'] }, removal, /colour rule on E6:E8/],
  ['a colour rule left on the rows that moved up', { formats: ['B6:B9'] }, { formats: ['B6:B9'] }, removal, /lost B5/],
  ['a merge left on rows that moved', { merges: ['A7:B7'] }, { merges: ['A7:B7'] }, removal, /merged cells are A7:B7, expected A6:B6/],
  ['a link left on a row that moved', { links: ['B8'] }, { links: ['B8'] }, removal, /links is B8, expected B7/],
  ['a link kept on the removed row', { links: ['B5'] }, { links: ['B5'] }, removal, /took in B5/],
  ['a table that grew past the emptied row', { tables: { T: { ref: 'A1:C10', filter: null } } }, { tables: { T: { ref: 'A1:C11', filter: null } } }, removal, /took in A11:C11/],
  ['a table\'s filter not moved with its Total Row add', { tables: { T: { ref: 'A1:C11', filter: 'A1:C10' } } }, { tables: { T: { ref: 'A1:C11', filter: 'A1:C10' } } }, { kind: 'add', n: 11, total: true, c1: 1, c2: 3 }, /table T is A1:C11, expected A1:C10 A12:C12/],
  ['the sheet\'s filter not fitted', { filter: 'A1:C10' }, { filter: 'A1:C12' }, removal, /took in A11:C12/],
  ['a name left on a cell that moved', { names: ['Pick=List!$B$8'] }, { names: ['Pick=List!$B$8'] }, removal, /name Pick=List!\$B\$8 is B8, expected B7/],
  ['a name on another sheet moved', { names: ['Pick=Other!$B$8'] }, { names: ['Pick=Other!$B$7'] }, removal, /became Pick=Other!\$B\$7/],
  ['a range changed by a change that moves nothing', { validations: ['C2:C10'] }, { validations: ['C2:C11'] }, { kind: 'none', c1: 1, c2: 3 }, /took in C11/],
])('T-S-029 the range check fails on %s', (_what, before, after, change, why) => {
  expect(() => sameRanges(ranges(before), ranges(after), 'List', change)).toThrow(why)
})
it('T-S-030 the range check passes the engine\'s own removal, and fails when its result is tampered with', async () => {
  const folder = tmp()
  try {
    const file = join(folder, 'list.xlsx')
    const book = new ExcelJS.Workbook(), ws = book.addWorksheet('List')
    ws.addRow(['ID', 'Name', 'Count'])
    for (let i = 1; i <= 6; i++) ws.addRow(['k' + i, 'Name ' + i, i])
    ws.getCell('B5').dataValidation = { type: 'list', formulae: ['"A,B"'] }
    for (let r = 2; r <= 7; r++) ws.getCell('C' + r).dataValidation = { type: 'whole', operator: 'greaterThan', formulae: [0] }
    ws.addConditionalFormatting({ ref: 'A2:C7', rules: [{ type: 'expression', formulae: ['$C2>3'], priority: 1, style: { font: { bold: true } } }] })
    ws.getCell('B6').value = { text: 'Name 5', hyperlink: 'https://example.invalid/five' }
    ws.mergeCells('E9:F9')
    book.definedNames.add('List!$B$2', 'First')
    await book.xlsx.writeFile(file)
    const before = await sheetRanges(readFileSync(file), 'List')
    const source = spreadsheetConnector(file, listContract)
    await source.read()
    ;(await source.prepare([{ op: 'remove', id: 'k2' }])).commit()
    const change: RowChange = { kind: 'remove', r: 3, B: 7, c1: 1, c2: 3 }
    const after = await sheetRanges(readFileSync(file), 'List')
    expect(() => sameRanges(before, after, 'List', change)).not.toThrow()
    expect(after.validations).toContain('B4')
    expect(after.links).toEqual(['B5'])
    expect(() => sameRanges(before, { ...after, validations: after.validations.map(v => v === 'B4' ? 'B5' : v) }, 'List', change)).toThrow(/dropdown on B5 is B5, expected B4/)
    expect(() => sameRanges(before, { ...after, links: ['B6'] }, 'List', change)).toThrow(/links is B6, expected B5/)
  } finally { rmSync(folder, { recursive: true, force: true }) }
})
it('T-S-031 a merge across the list\'s edge that stays put passes; one torn apart by the move fails', () => {
  // A heading merged over A1:G1, wider than the list's A:C, is above the rows that move.
  expect(() => sameRanges(ranges({ merges: ['A1:G1'] }), ranges({ merges: ['A1:G1'] }), 'List', removal)).not.toThrow()
  // Across the list's edge on a row that moves, its part in the list would move and the rest not.
  expect(() => sameRanges(ranges({ merges: ['C7:E7'] }), ranges({ merges: ['C7:E7'] }), 'List', removal)).toThrow(/merged cells are C7:E7, expected/)
})
