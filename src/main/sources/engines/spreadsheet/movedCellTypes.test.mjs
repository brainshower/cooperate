// A cell a write moves (the rows a removal moves up, a Total Row an add moves down) keeps exactly
// what it was: its kind of value (text that holds only digits stays text, a true stays a true, an
// error stays that error), its value, its look and every other setting the file gives it, such as
// an array formula's range or "show phonetic". The write's own check refuses a copy in which a
// moved cell changed any of these. All fixtures are made-up data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { spreadsheetConnector } from './spreadsheetConnector'

const SHEET = 'xl/worksheets/sheet1.xml'
const contract = (extra = {}) => ({ sheet: 'List', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } }, ...extra })
let dir, file
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'moved-types-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function edit(path, change) {
  const zip = await JSZip.loadAsync(readFileSync(path))
  const xml = await zip.file(SHEET).async('string'), next = change(xml)
  expect(next).not.toBe(xml)
  zip.file(SHEET, next)
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }))
}
const sheetXml = async () => (await JSZip.loadAsync(readFileSync(file))).file(SHEET).async('string')
// A cell's element, its attributes in any order.
const cellXml = (xml, ref) => new RegExp(`<c\\b[^>]*?\\br="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`).exec(xml)?.[0] ?? null
/** A cell as SheetJS reads it, independent of the engine: its kind of value and the value. */
const sheetjs = (ref) => { const c = XLSX.read(readFileSync(file)).Sheets.List[ref]; return c ? [c.t, c.v] : null }

/** Barcodes kept as text, one starting with 0; a number, a true and an error value beside them;
 *  text written in the cell itself; a cell marked to show phonetic text; an array formula. */
async function codesBook() {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addRow(['ID', 'Name', 'Code', 'Extra'])
  ws.addRow(['a1', 'One', '0630996510285', 5])
  ws.addRow(['a2', 'Two', '9001890119712', true])
  ws.addRow(['a3', 'Three', 'x', 'y'])
  ws.addRow(['a4', 'Four', '9001890119999', 'z'])
  await wb.xlsx.writeFile(file)
  await edit(file, xml => xml
    .replace(/<c r="C4"[^>]*>[\s\S]*?<\/c>/, '<c r="C4" t="inlineStr"><is><t>42</t></is></c>')
    .replace(/<c r="D4"[^>]*>[\s\S]*?<\/c>/, '<c r="D4" t="e"><v>#N/A</v></c>')
    .replace(/<c r="C5"([^>]*)>/, '<c r="C5"$1 ph="1">')
    .replace(/<c r="D5"[^>]*>[\s\S]*?<\/c>/, '<c r="D5"><f t="array" ref="D5">ROW()</f><v>5</v></c>'))
}

it('T-U-042 a removal moves the rows below up with each cell\'s own kind of value: digit text stays text', async () => {
  await codesBook()
  expect(sheetjs('C3')).toEqual(['s', '9001890119712'])
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }])
  expect(sheetjs('A2')).toEqual(['s', 'a2'])
  expect(sheetjs('C2')).toEqual(['s', '9001890119712'])
  expect(sheetjs('D2')).toEqual(['b', true])
  expect(sheetjs('C3')).toEqual(['s', '42'])
  expect(sheetjs('D3')).toEqual(['e', 0x2A])
  expect(sheetjs('C4')).toEqual(['s', '9001890119999'])
  expect(sheetjs('C5')).toBeNull()
})

it('T-U-042 a moved cell keeps its other settings: show phonetic, and an array formula with its range moved', async () => {
  await codesBook()
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }])
  const xml = await sheetXml()
  expect(cellXml(xml, 'C4')).toMatch(/\bph="1"/)
  expect(cellXml(xml, 'D4')).toMatch(/<f t="array" ref="D4">ROW\(\)<\/f><v>5<\/v>/)
  expect(cellXml(xml, 'C5')).toBeNull()
})

it('T-U-042 an add moves a Total Row down with its label as text, even a label of digits', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addTable({ name: 'Things', ref: 'A1', headerRow: true, totalsRow: true,
    columns: [{ name: 'ID', totalsRowLabel: '2026' }, { name: 'Name' }, { name: 'Count', totalsRowFunction: 'sum' }],
    rows: [['k1', 'Fern', 1], ['k2', 'Moss', 2]] })
  await wb.xlsx.writeFile(file)
  expect(sheetjs('A4')).toEqual(['s', '2026'])
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'add', fields: { id: 'k3', name: 'Ash' } }])
  expect(sheetjs('A4')).toEqual(['s', 'k3'])
  expect(sheetjs('A5')).toEqual(['s', '2026'])
})

it('T-U-042 a change on a row leaves its digit text as text', async () => {
  await codesBook()
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'set', id: 'a2', fields: { name: 'Second' } }])
  expect(sheetjs('B3')).toEqual(['s', 'Second'])
  expect(sheetjs('C3')).toEqual(['s', '9001890119712'])
})

it.each([
  ['digit text that became a number', xml => xml.replace(/<c r="C2"([^>]*?) t="s"([^>]*)><v>\d+<\/v><\/c>/, '<c r="C2"$1$2><v>9001890119712</v></c>')],
  ['a true that became the number 1', xml => xml.replace(/<c r="D2"([^>]*?) t="b"([^>]*)>/, '<c r="D2"$1$2>')],
  ['a lost show-phonetic setting', xml => xml.replace(cellXml(xml, 'C4'), cell => cell.replace(/ ?\bph="1"/, ''))],
  ['an array formula made ordinary', xml => xml.replace(/<f t="array" ref="D4">/, '<f>')],
])('T-U-042 the check refuses a copy with %s on a moved cell, and leaves the file as it was', async (_what, change) => {
  await codesBook()
  const before = readFileSync(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await expect(c.prepare([{ op: 'remove', id: 'a1' }], { tamper: tmp => edit(tmp, change) }))
    .rejects.toMatchObject({ code: 'check-failed' })
  expect(readFileSync(file)).toEqual(before)
})

it('T-U-042 a date value written as a date moves as that date', async () => {
  await codesBook()
  await edit(file, xml => xml.replace(/<c r="D3"[^>]*>[\s\S]*?<\/c>/, '<c r="D3" t="d"><v>2026-02-27T00:00:00Z</v></c>'))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }])
  expect(cellXml(await sheetXml(), 'D2')).toMatch(/\bt="d"[^>]*><v>2026-02-27T00:00:00Z<\/v>/)
})

it('T-U-042 a removal refuses to move part of a formula that fills several cells, and leaves the file as it was', async () => {
  await codesBook()
  await edit(file, xml => xml.replace('<f t="array" ref="D5">ROW()</f>', '<f t="array" ref="D5:D6">ROW()</f>'))
  const before = readFileSync(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await expect(c.write([{ op: 'remove', id: 'a1' }])).rejects.toMatchObject({ code: 'cant-move', details: { what: 'formula', ref: 'List!D5' } })
  expect(readFileSync(file)).toEqual(before)
})

it('T-U-042 a formula that fills several cells refuses a removal whose moving rows reach any of its range, from wherever it starts', async () => {
  await codesBook()
  // Written in D2, filling D2:D5: the rows a removal of a3 moves (row 5 up to 4) are in its range.
  await edit(file, xml => xml.replace(/<c r="D2"[^>]*>[\s\S]*?<\/c>/, '<c r="D2"><f t="array" ref="D2:D5">ROW()</f><v>2</v></c>')
    .replace(/<c r="D5"[^>]*>[\s\S]*?<\/c>/, '<c r="D5"><v>5</v></c>'))
  const before = readFileSync(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await expect(c.write([{ op: 'remove', id: 'a3' }])).rejects.toMatchObject({ code: 'cant-move', details: { what: 'formula', ref: 'List!D2' } })
  expect(readFileSync(file)).toEqual(before)
})

it('T-U-042 a formula that fills cells above the rows a removal moves stays where it is, and the removal goes ahead', async () => {
  await codesBook()
  await edit(file, xml => xml.replace(/<c r="D2"[^>]*>[\s\S]*?<\/c>/, '<c r="D2"><f t="array" ref="D2:D3">ROW()</f><v>2</v></c>')
    .replace(/<c r="D3"[^>]*>[\s\S]*?<\/c>/, '<c r="D3"><v>3</v></c>'))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a3' }])
  expect(cellXml(await sheetXml(), 'D2')).toMatch(/<f t="array" ref="D2:D3">ROW\(\)<\/f>/)
  expect(sheetjs('A4')).toEqual(['s', 'a4'])
})

it('T-U-042 a what-if data table is one formula over its cells: a removal that would move it is refused', async () => {
  await codesBook()
  await edit(file, xml => xml.replace(/<c r="D5"[^>]*>[\s\S]*?<\/c>/, '<c r="D5"><f t="dataTable" ref="D5" dt2D="0" dtr="0" r1="C5"/><v>5</v></c>'))
  const before = readFileSync(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await expect(c.write([{ op: 'remove', id: 'a1' }])).rejects.toMatchObject({ code: 'cant-move', details: { what: 'formula', ref: 'List!D5' } })
  expect(readFileSync(file)).toEqual(before)
})

it.each([
  ['an error value', '<c r="B3" t="e"><v>#N/A</v></c>'],
  ['a date value', '<c r="B3" t="d"><v>2026-02-27T00:00:00Z</v></c>'],
])('T-U-042 a set gives a field cell holding %s the new text, and none of the old value is left', async (_, written) => {
  await codesBook()
  await edit(file, xml => xml.replace(/<c r="B3"[^>]*>[\s\S]*?<\/c>/, written))
  const c = spreadsheetConnector(file, contract()); await c.read()
  // A removal above moves the cell first, as the file wrote it; the set then replaces it.
  await c.write([{ op: 'remove', id: 'a1' }, { op: 'set', id: 'a2', fields: { name: 'Two again' } }])
  expect(sheetjs('B2')).toEqual(['s', 'Two again'])
  expect(cellXml(await sheetXml(), 'B2')).not.toMatch(/t="[ed]"|<v>(#N\/A|2026)/)
})

it('T-U-042 only the list\'s own sheet keeps its cells as written: another sheet\'s cell at the same place changes nothing here', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List'), other = wb.addWorksheet('Other')
  ws.addRow(['ID', 'Name', 'Code'])
  for (const [id, name, code] of [['a1', 'One', 7], ['a2', 'Two', 8], ['a3', 'Three', 9]]) ws.addRow([id, name, code])
  for (let r = 1; r <= 4; r++) other.getCell('C' + r).value = { error: '#N/A' }
  await wb.xlsx.writeFile(file)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }])
  expect([sheetjs('C2'), sheetjs('C3')]).toEqual([['n', 8], ['n', 9]])
})

it('T-U-042 an add or a set writes a yes/no as a true or false, and an empty text as empty, and the write\'s check agrees', async () => {
  await codesBook()
  const c = spreadsheetConnector(file, contract({ fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' }, extra: { column: 'Extra', type: 'yesno' } } }))
  await c.read()
  await c.write([{ op: 'add', fields: { id: 'a5', name: '', extra: true } }, { op: 'set', id: 'a1', fields: { name: '' } }])
  expect(sheetjs('D6')).toEqual(['b', true])
  await c.write([{ op: 'set', id: 'a5', fields: { extra: false } }])
  expect(sheetjs('A6')).toEqual(['s', 'a5'])
  expect(sheetjs('D6')).toEqual(['b', false])
  // The emptied and the empty texts read back as nothing.
  expect((await c.read()).filter(r => ['a1', 'a5'].includes(r.id)).map(r => r.fields.name || null)).toEqual([null, null])
})

it('T-U-042 a removal moves rows styled as a whole, marked customFormat="true" as LibreOffice writes it, and the check agrees', async () => {
  // The row's style covers its cells with no element of their own; the library writes such a cell
  // in the row's style when it moves the row, which looks the same.
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addRow(['ID', 'Name', 'Rating'])
  for (const [id, name] of [['a1', 'One'], ['a2', 'Two'], ['a3', 'Three']]) ws.addRow([id, name]).font = { bold: true }
  ws.getCell('C2').value = 5
  await wb.xlsx.writeFile(file)
  await edit(file, xml => xml.replace(/customFormat="1"/g, 'customFormat="true"'))
  expect(await sheetXml()).toMatch(/<row r="3"[^>]*\bs="\d+"[^>]*customFormat="true"/)
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }])
  expect(sheetjs('A2')).toEqual(['s', 'a2'])
  expect(sheetjs('C2')).toBeNull()
})

it('T-U-166 rich text written in the cell itself moves with its row, and gives way to a new value', async () => {
  await codesBook()
  const rich = '<is><r><rPr><b/></rPr><t>in</t></r><r><t xml:space="preserve"> line</t></r></is>'
  await edit(file, xml => xml.replace(/<c r="B4"[^>]*>[\s\S]*?<\/c>/, `<c r="B4" t="inlineStr">${rich}</c>`))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }])
  expect(sheetjs('B3')).toEqual(['s', 'in line'])
  expect(cellXml(await sheetXml(), 'B3')).toContain(rich)
  expect((await c.read()).map(r => r.fields.name)).toEqual(['Two', 'in line', 'Four'])
  // Moved and changed by one plan: the new text alone is in the cell.
  await c.write([{ op: 'remove', id: 'a2' }, { op: 'set', id: 'a3', fields: { name: 'plain' } }])
  expect(sheetjs('B2')).toEqual(['s', 'plain'])
  expect(cellXml(await sheetXml(), 'B2')).not.toMatch(/<is>|inlineStr/)
})

it('T-U-042 a set keeps what else the file holds in the cell, beside the old value', async () => {
  await codesBook()
  const more = '<extLst><ext uri="{made-up}"/></extLst>'
  await edit(file, xml => xml.replace(/<c r="B3"[^>]*>[\s\S]*?<\/c>/, `<c r="B3" t="e"><v>#N/A</v>${more}</c>`))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }, { op: 'set', id: 'a2', fields: { name: 'Two again' } }])
  expect(sheetjs('B2')).toEqual(['s', 'Two again'])
  expect(cellXml(await sheetXml(), 'B2')).toContain(more)
  expect(cellXml(await sheetXml(), 'B2')).not.toContain('#N/A')
})

it('T-U-042 a cell of a kind no reader knows moves as the file has it', async () => {
  await codesBook()
  await edit(file, xml => xml.replace(/<c r="D3"[^>]*>[\s\S]*?<\/c>/, '<c r="D3" t="made"><v>17</v></c>'))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'remove', id: 'a1' }])
  expect(cellXml(await sheetXml(), 'D2')).toMatch(/ t="made"[^>]*><v>17<\/v>/)
})

// ---- Formulas that fill several cells ------------------------------------------------------
/** Sixteen columns of made-up data, ten rows; `cells` are written over it as XML, or added to their row. */
async function wideBook(cells, other) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  const columns = Array.from({ length: 16 }, (_, i) => i)
  ws.addRow(['ID', 'Name', ...columns.slice(2).map(i => 'C' + i)])
  for (let r = 2; r <= 15; r++) ws.addRow(['a' + r, 'Name ' + r, ...columns.slice(2).map(i => r * 100 + i)])
  if (other) wb.addWorksheet(other).getCell('D5').value = 5
  await wb.xlsx.writeFile(file)
  for (const [part, xmls] of [[SHEET, cells], ...(other ? [['xl/worksheets/sheet2.xml', { D5: '<c r="D5"><f t="array" ref="D5:D9">ROW()</f><v>5</v></c>' }]] : [])]) {
    const zip = await JSZip.loadAsync(readFileSync(file))
    let xml = await zip.file(part).async('string')
    for (const [ref, cell] of Object.entries(xmls)) {
      const own = cellXml(xml, ref)
      xml = own ? xml.replace(own, cell) : xml.replace(new RegExp(`(<row r="${ref.replace(/\D/g, '')}"[^>]*>[\\s\\S]*?)</row>`), `$1${cell}</row>`)
      expect(xml).toContain(cell)
    }
    zip.file(part, xml)
    writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  }
}
const array = (ref, range) => ({ [ref]: `<c r="${ref}"><f t="array" ref="${range}">ROW()</f><v>5</v></c>` })
const wide = contract({ columns: 'A:P' })
it.each([
  ['down twelve rows', array('D2', 'D2:D15'), 'a14', 'D2'],
  ['across twelve columns', array('D9', 'D9:P9'), 'a5', 'D9'],
  ['across two columns', array('D9', 'D9:E9'), 'a5', 'D9'],
  ['from its last cell, far below its first', array('D15', 'D2:D15'), 'a14', 'D15'],
  ['from its last cell, far right of its first', array('P9', 'C9:P9'), 'a5', 'P9'],
  ['written from its end to its start', array('D2', 'D14:D2'), 'a14', 'D2'],
  ['a data table with no range', { D9: '<c r="D9"><f t="dataTable"/><v>5</v></c>' }, 'a5', 'D9'],
])('T-U-042 a formula that fills several cells (%s) refuses a removal that would move any of them, and says why', async (_, cells, id, ref) => {
  await wideBook(cells)
  const before = readFileSync(file)
  const c = spreadsheetConnector(file, wide); await c.read()
  const cell = 'List!' + ref
  await expect(c.write([{ op: 'remove', id }])).rejects.toMatchObject({ code: 'cant-move', details: { what: 'formula', ref: cell },
    message: englishT('officeFiles:spreadsheet.moves.cantRemove', { reason: englishT('officeFiles:spreadsheet.moves.manyCellFormula', { cell }) }) })
  expect(readFileSync(file)).toEqual(before)
})
it.each([['D18', 'D12:D18'], ['D18', 'D18:D12']])('T-U-042 a formula below the list (%s) that reaches up into the moving rows (%s) refuses the removal', async (ref, range) => {
  await wideBook({})
  await edit(file, xml => xml.replace('</sheetData>', `<row r="18">${Object.values(array(ref, range))[0]}</row></sheetData>`))
  const c = spreadsheetConnector(file, wide); await c.read()
  await expect(c.write([{ op: 'remove', id: 'a14' }])).rejects.toMatchObject({ code: 'cant-move', details: { what: 'formula', ref: 'List!' + ref } })
})
it.each([
  ['outside the list\'s columns', { columns: 'A:C' }, array('E9', 'E9:E12'), undefined],
  ['on another sheet, whose name is as long', { columns: 'A:P' }, {}, 'Else'],
  ['over its own cell alone', { columns: 'A:P' }, array('D9', 'D9:D9'), undefined],
  ['that is ordinary, with a range left on it', { columns: 'A:P' }, { D9: '<c r="D9"><f ref="D9:D10">ROW()</f><v>9</v></c>' }, undefined],
])('T-U-042 a formula %s doesn\'t stop a removal', async (_, extra, cells, other) => {
  await wideBook(cells, other)
  const c = spreadsheetConnector(file, contract(extra)); await c.read()
  await c.write([{ op: 'remove', id: 'a5' }])
  expect((await c.read()).map(r => r.id)).not.toContain('a5')
  expect(sheetjs('A5')).toEqual(['s', 'a6'])
})

// ---- Empty cells with settings of their own, on the row an add fills ------------------------
it.each(['name', 'a column the contract doesn\'t name', 'a column of formulas'])('T-U-042 an add starts each cell afresh: a setting left on an empty cell of %s is not the new row\'s', async which => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addRow(['ID', 'Name', 'Notes', 'Length'])
  for (const r of [2, 3]) ws.addRow(['a' + r, 'Name', 'x', { formula: `LEN(B${r})`, result: 4 }])
  await wb.xlsx.writeFile(file)
  const ref = { name: 'B4', 'a column of formulas': 'D4' }[which] ?? 'C4'
  await edit(file, xml => xml.replace('</sheetData>', `<row r="4"><c r="${ref}" ph="1"/></row></sheetData>`))
  const c = spreadsheetConnector(file, contract()); await c.read()
  await c.write([{ op: 'add', fields: { id: 'a4', name: 'New' } }])
  const xml = await sheetXml()
  expect(sheetjs('B4')).toEqual(['s', 'New'])
  expect(cellXml(xml, 'D4')).toContain('<f>LEN(B4)</f>')
  expect(xml).not.toContain('ph="1"')
})
