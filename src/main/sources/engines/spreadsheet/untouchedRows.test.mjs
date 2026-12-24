// Rows a write doesn't touch stay the file's own bytes, and rows with nothing but a look or a link
// move with the rows around them (Test Plan T-U-040, T-U-042). The sheet is read as raw XML, never
// through the engine. All data is made up.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { spreadsheetConnector } from './spreadsheetConnector'

const SHEET = 'xl/worksheets/sheet1.xml'
const contract = (extra = {}) => ({ sheet: 'List', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } }, ...extra })
let dir, file
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'untouched-rows-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const part = async path => (await JSZip.loadAsync(readFileSync(file))).file(path).async('string')
async function edit(path, change) {
  const zip = await JSZip.loadAsync(readFileSync(file)), xml = await zip.file(path).async('string'), next = change(xml)
  expect(next).not.toBe(xml)
  zip.file(path, next)
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
}
const row = (xml, r) => new RegExp(`<row r="${r}"[^>]*?(?:/>|>[\\s\\S]*?</row>)`).exec(xml)?.[0]
// A number written with more digits than a library would write back.
const LONG = '312.39999999999998'
const beside = r => `<c r="F${r}"><v>${LONG}</v></c>`

/** A list in A:B, made with ExcelJS; `rows` are ids, null a row the sheet doesn't have. */
async function plain(ids) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.getCell('A1').value = 'ID'; ws.getCell('B1').value = 'Name'
  ids.forEach((id, i) => { if (id) { ws.getCell(i + 2, 1).value = id; ws.getCell(i + 2, 2).value = 'Name ' + id } })
  await wb.xlsx.writeFile(file)
}
const below = (...rows) => edit(SHEET, xml => xml.replace('</sheetData>', rows.map(r => `<row r="${r}">${beside(r)}</row>`).join('') + '</sheetData>'))

it.each([
  ['an add', [{ op: 'add', fields: { id: 'a5', name: 'Five' } }], 6],
  ['a removal', [{ op: 'remove', id: 'a2' }], 5],
  ['a removal', [{ op: 'remove', id: 'a2' }], 6],
])('T-U-040 after %s the rows under the list, with something beside it, are the file\'s bytes (%#)', async (_, plan, r) => {
  await plain(['a2', 'a3', 'a4'])
  await below(r)
  const c = spreadsheetConnector(file, contract({ columns: 'A:B' })); await c.read()
  await c.write(plan)
  expect(row(await part(SHEET), r)).toBe(`<row r="${r}">${beside(r)}</row>`)
})

/** An Excel table with a Total Row, in A:B; empty ids are its blank rows. */
async function table(ids) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addTable({ name: 'Things', ref: 'A1', headerRow: true, totalsRow: true, columns: [{ name: 'ID', totalsRowLabel: 'Total' }, { name: 'Name' }], rows: ids.map(id => [id || null, id && 'Name']) })
  await wb.xlsx.writeFile(file)
}
it('T-U-040 a removal from a table moves its Total Row, and the row under the Total Row is the file\'s bytes', async () => {
  await table(['a2', 'a3', 'a4'])
  await below(6, 7)
  const c = spreadsheetConnector(file, contract({ table: 'Things' })); await c.read()
  await c.write([{ op: 'remove', id: 'a2' }])
  const xml = await part(SHEET)
  for (const r of [6, 7]) expect(row(xml, r)).toBe(`<row r="${r}">${beside(r)}</row>`)
})
it('T-U-040 an add to a table\'s blank row leaves the Total Row and the row under it the file\'s bytes', async () => {
  await table(['a2', 'a3', ''])
  await edit(SHEET, xml => xml.replace(/(<row r="5"[^>]*>[\s\S]*?)<\/row>/, `$1${beside(5)}</row>`))
  await below(6)
  const was = await part(SHEET)
  const c = spreadsheetConnector(file, contract({ table: 'Things' })); await c.read()
  await c.write([{ op: 'add', fields: { id: 'a4', name: 'Four' } }])
  const xml = await part(SHEET)
  for (const r of [5, 6]) expect(row(xml, r)).toBe(row(was, r))
  expect(row(xml, 4)).toContain('A4')
})
it('T-U-040 emptying a table\'s only row leaves the Total Row the file\'s bytes', async () => {
  await table(['a2'])
  await edit(SHEET, xml => xml.replace(/(<row r="3"[^>]*>[\s\S]*?)<\/row>/, `$1${beside(3)}</row>`))
  const was = await part(SHEET)
  const c = spreadsheetConnector(file, contract({ table: 'Things' })); await c.read()
  await c.write([{ op: 'remove', id: 'a2' }])
  expect(row(await part(SHEET), 3)).toBe(row(was, 3))
  expect(await c.read()).toEqual([])
})
it('T-U-042 a Total Row moves down past a row of the same height, which loses nothing', async () => {
  await table(['a2', 'a3'])
  await edit(SHEET, xml => xml.replace('<row r="4"', '<row ht="30" customHeight="1" r="4"').replace('</sheetData>', '<row ht="30" customHeight="1" r="5"><c r="F5"><v>1</v></c></row></sheetData>'))
  const c = spreadsheetConnector(file, contract({ table: 'Things' })); await c.read()
  await c.write([{ op: 'add', fields: { id: 'a4', name: 'Four' } }])
  const xml = await part(SHEET), heights = [4, 5].map(r => /\bht="30"/.test(new RegExp(`<row [^>]*\\br="${r}"[^>]*>`).exec(xml)[0]))
  expect(heights).toEqual([false, true])
})

// ---- Rows that aren't there, or hold only a look or a link ---------------------------------
it('T-U-042 a removal above two rows the sheet doesn\'t have moves the row below them up', async () => {
  await plain(['a2', 'a3', null, null, 'a6'])
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a2' }])
  const xml = await part(SHEET)
  expect((await c.read()).map(r => r.id)).toEqual(['a3', 'a6'])
  expect(row(xml, 5)).toContain('A5')
  expect(row(xml, 6) ?? '').not.toContain('<v>')
})
it('T-U-042 a removal moves a link on a cell with no element, in a row the sheet doesn\'t have', async () => {
  await plain(['a2', 'a3', null, null, null, 'a7'])
  await edit(SHEET, xml => xml.replace('</sheetData>', '</sheetData><hyperlinks><hyperlink ref="B5" location="List!A1"/></hyperlinks>'))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a2' }])
  expect([...(await part(SHEET)).matchAll(/<hyperlink [^>]*\bref="([^"]*)"/g)].map(m => m[1])).toEqual(['B4'])
})
it('T-U-042 a removal from a table moves a link on its blank rows, which the sheet doesn\'t have', async () => {
  await plain(['a2', 'a3', 'a4'])
  await edit(SHEET, xml => xml.replace('</sheetData>', '</sheetData><hyperlinks><hyperlink ref="B9" location="List!A1"/></hyperlinks>').replace('</worksheet>', '<tableParts count="1"><tablePart r:id="t1"/></tableParts></worksheet>'))
  const zip = await JSZip.loadAsync(readFileSync(file)), rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="t1" Type="${rels}/table" Target="../tables/table1.xml"/></Relationships>`)
  zip.file('xl/tables/table1.xml', '<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Things" displayName="Things" ref="A1:B10"><autoFilter ref="A1:B10"/><tableColumns count="2"><tableColumn id="1" name="ID"/><tableColumn id="2" name="Name"/></tableColumns></table>')
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const c = spreadsheetConnector(file, contract({ table: 'Things' })); await c.read()
  await c.write([{ op: 'remove', id: 'a2' }])
  expect([...(await part(SHEET)).matchAll(/<hyperlink [^>]*\bref="([^"]*)"/g)].map(m => m[1])).toEqual(['B8'])
})
it('T-U-042 a link over whole columns, which names no row, doesn\'t stop a removal beside it', async () => {
  await plain(['a2', 'a3', 'a4'])
  await edit(SHEET, xml => xml.replace('</sheetData>', '</sheetData><hyperlinks><hyperlink ref="H:H" location="List!A1"/></hyperlinks>'))
  const c = spreadsheetConnector(file, contract({ columns: 'A:B' })); await c.read()
  await c.write([{ op: 'remove', id: 'a2' }])
  expect((await c.read()).map(r => r.id)).toEqual(['a3', 'a4'])
  expect(await part(SHEET)).toContain('ref="H:H"')
})
it('T-U-042 a removal moves up past rows that hold only a look of their own', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addRow(['ID', 'Name']); for (const id of ['a2', 'a3']) ws.addRow([id, 'Name'])
  ws.getCell('A9').font = { bold: true }; ws.getCell('A9').value = 'a9'; ws.getCell('B9').value = 'Nine'
  await wb.xlsx.writeFile(file)
  await edit(SHEET, xml => xml.replace('<row r="9"', `<row r="5" s="${/r="A9" s="(\d+)"/.exec(xml)[1]}" customFormat="1"/><row r="9"`))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a2' }])
  expect((await c.read()).map(r => r.id)).toEqual(['a3', 'a9'])
  // The look goes up with its row: on the cells that came up, not the ones that came after them.
  const xml = await part(SHEET), look = /s="(\d+)"/.exec(row(xml, 5))[1]
  expect([...row(xml, 4).matchAll(/<c r="[AB]4" s="(\d+)"\/>/g)].map(m => m[1])).toEqual([look, look])
  expect([...row(xml, 5).matchAll(/<c r="[AB]5" s="(\d+)"\/>/g)].map(m => m[1])).toEqual(['0', '0'])
})

// ---- When the workbook's strings can't be kept ---------------------------------------------
it('T-U-040 when the string table can\'t be added to, every row below the headers is written anew, its shared formulas kept', async () => {
  await plain(['a2', 'a3'])
  // Every text in its cell, and a string table with nothing in it and no end of its own.
  await edit(SHEET, xml => {
    const strings = ['ID', 'Name', 'a2', 'Name a2', 'a3', 'Name a3']
    return xml.replace(/<c r="([AB]\d)"([^>]*?) t="s"([^>]*)><v>(\d+)<\/v><\/c>/g, (_, ref, a, b, n) => `<c r="${ref}"${a} t="inlineStr"${b}><is><t>${strings[n]}</t></is></c>`)
      .replace(/(<row r="2"[^>]*>[\s\S]*?)<\/row>/, '$1<c r="D2"><f t="shared" ref="D2:D3" si="0">1+1</f><v>2</v></c></row>')
      .replace(/(<row r="3"[^>]*>[\s\S]*?)<\/row>/, `$1<c r="D3"><f t="shared" si="0"/><v>2</v></c>${beside(3)}</row>`)
  })
  await edit('xl/sharedStrings.xml', () => '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0" uniqueCount="0"/>')
  const c = spreadsheetConnector(file, contract({ columns: 'A:B' })); await c.read()
  await c.write([{ op: 'set', id: 'a2', fields: { name: 'New' } }])
  const xml = await part(SHEET)
  expect((await c.read()).map(r => r.fields.name)).toEqual(['New', 'Name a3'])
  expect(row(xml, 3)).toContain('<v>312.4</v>')
  expect(row(xml, 3)).not.toContain('inlineStr')
  expect(row(xml, 3)).toContain('t="shared"')
})

// ---- The contract's single values ----------------------------------------------------------
it('T-U-040 a value is found by its address, with $ or without; a fault while it is looked up is never taken for a place that isn\'t there', async () => {
  await plain(['a2'])
  expect(await spreadsheetConnector(file, contract({ values: { head: { cell: '$A$2' }, far: { cell: 'XFD1048576' } } })).values()).toEqual({ head: 'a2', far: null })
  const faulty = Object.defineProperty({}, 'cell', { get() { throw new TypeError('a fault') } })
  await expect(spreadsheetConnector(file, contract({ values: { head: faulty } })).read()).rejects.toThrow(new TypeError('a fault'))
})
it('T-U-040 a value the contract names that isn\'t there is an error of the values alone', async () => {
  await plain(['a2'])
  // The second names no place at all: a mistake in the contract, not a crash.
  for (const [place, where] of [[{ sheet: 'Nowhere', cell: 'B1' }, 'Nowhere!B1'], [{ cell: '???' }, 'List!???'], [{ cell: 'a2' }, 'List!a2'], [{ cell: 'A0' }, 'List!A0'], [{ cell: 'A2:B3' }, 'List!A2:B3'], [{ cell: 'x A2' }, 'List!x A2'], [{}, 'List!undefined']]) {
    const c = spreadsheetConnector(file, contract({ values: { income: place } }))
    expect((await c.read()).map(r => r.id)).toEqual(['a2'])
    await expect(c.values()).rejects.toMatchObject({ code: 'contract', message: englishT('officeFiles:spreadsheet.contract.valueMissing', { name: 'income', where }) })
  }
})
