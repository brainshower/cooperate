// Makes the committed made-up spreadsheet fixtures that REQ-058 criterion 2.1 asks for and the
// first corpus lacked: features on the mapped list itself, related sheets, look-alike copies,
// other scripts, and a 1904 workbook with dates in the list. Run from cate/:
//   node scripts/make-spreadsheet-fixtures.mjs
// Every file holds invented data, and the author fields are fixed to a synthetic name.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'src/main/sources/engines/stress/corpus/spreadsheet')
mkdirSync(out, { recursive: true })
const AUTHOR = 'Synthetic spreadsheet fixtures'

function book(date1904 = false) {
  const b = new ExcelJS.Workbook()
  b.creator = AUTHOR; b.lastModifiedBy = AUTHOR; b.company = ''; b.created = new Date('2026-01-01T00:00:00Z'); b.modified = new Date('2026-01-01T00:00:00Z')
  b.properties.date1904 = date1904
  return b
}
const save = async (b, name, patch) => {
  const file = join(out, name)
  await b.xlsx.writeFile(file)
  if (patch) {
    const zip = await JSZip.loadAsync(readFileSync(file))
    await patch(zip)
    writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  }
  console.log('wrote', name)
}
const contacts = [
  ['C-001', 'Ada Example', 'ada@example.invalid', 'K-10', '555-0101'],
  ['C-002', 'Bo Sample', 'bo@example.invalid', 'K-11', '555-0102'],
  ['C-003', 'Cy Specimen', 'cy@example.invalid', 'K-10', '555-0103'],
  ['C-004', 'Di Placeholder', 'di@example.invalid', 'K-12', '555-0104'],
]
const companies = [['K-10', 'Fern Works', 'Northville'], ['K-11', 'Ash Supply', 'Southtown'], ['K-12', 'Moss and Co', 'Eastport']]
function contactsSheet(b, name, rows, extra = {}) {
  const s = b.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] })
  s.addRow(['Contact ID', 'Name', 'Email', 'Company ID', 'Phone'])
  rows.forEach(r => s.addRow(r))
  s.getRow(1).font = { bold: true }
  return s
}

// Related sheets (REQ-002 criterion 7): Contacts points at Companies by Company ID.
{
  const b = book()
  const c = contactsSheet(b, 'Contacts', contacts)
  c.getCell('C2').value = { text: 'ada@example.invalid', hyperlink: 'mailto:ada@example.invalid' }
  c.getCell('D2').dataValidation = { type: 'list', formulae: ['Companies!$A$2:$A$4'] }
  const k = b.addWorksheet('Companies', { views: [{ state: 'frozen', ySplit: 1 }] })
  k.addRow(['Company ID', 'Company', 'City']); companies.forEach(r => k.addRow(r))
  await save(b, 'contacts-companies.xlsx')
}
// Look-alike copies (REQ-007 criterion 8): the right sheet and two that resemble it.
{
  const b = book()
  contactsSheet(b, 'Contacts', contacts)
  contactsSheet(b, 'Contacts (old)', contacts.slice(0, 2).map(r => [r[0], r[1].toUpperCase(), r[2], r[3], r[4]]))
  contactsSheet(b, 'Contacts Nov 2026', [...contacts, ['C-005', 'Ed Novel', 'ed@example.invalid', 'K-11', '555-0105']])
  await save(b, 'contacts-lookalikes.xlsx')
}
// Features on the mapped list itself: a title above the header, merged cells, a table, conditional
// formatting, a dropdown, hyperlinks, rich text, notes, a formula column, a gap in the rows, a defined
// name over the list, an autofilter and frozen panes.
function listWithFeatures(b, { table }) {
  const s = b.addWorksheet('List', { views: [{ state: 'frozen', ySplit: 3 }] })
  s.mergeCells('A1:D1'); s.getCell('A1').value = 'Garden stock, invented'
  s.mergeCells('A2:B2'); s.getCell('A2').value = 'Checked in spring'
  s.addRow(['ID', 'Name', 'Qty', 'Total', 'Notes'])
  const data = [['p1', 'Fern', 4], ['p2', 'Ash', 9], ['p3', 'Moss', 12], ['p4', 'Birch', 2], [null, null, null], ['p6', 'Elm', 7]]
  data.forEach(([id, name, qty], i) => {
    const r = s.addRow([id, name, qty, null, null]); const n = r.number
    if (id) r.getCell(4).value = { formula: `C${n}*2`, result: qty * 2 }
  })
  s.getCell('B5').value = { text: 'Fern', hyperlink: 'https://example.invalid/fern' }
  s.getCell('E5').value = { richText: [{ font: { bold: true }, text: 'Shade' }, { text: ' lover' }] }
  s.getCell('B6').note = 'Invented note'
  s.getCell('C6').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 100] }
  s.getCell('E6').dataValidation = { type: 'list', formulae: ['"Sun,Shade,Either"'] }
  s.addConditionalFormatting({ ref: 'C5:C10', rules: [{ type: 'cellIs', operator: 'lessThan', formulae: [5], priority: 1, style: { font: { color: { argb: 'FFFF0000' } } } }] })
  b.definedNames.add('List!$A$3:$E$10', 'Stock')
  if (table) s.addTable({ name: 'GardenStock', ref: 'A3', headerRow: true, columns: ['ID', 'Name', 'Qty', 'Total', 'Notes'].map(name => ({ name })), rows: data.filter(d => d[0]).map(([id, name, qty], i) => [id, name, qty, { formula: `C${i + 4}*2`, result: qty * 2 }, null]) })
  else s.autoFilter = 'A3:E10'
  return s
}
{ const b = book(); listWithFeatures(b, { table: false }); await save(b, 'list-with-features.xlsx') }
{
  // ExcelJS's table writer owns the cells, so the table variant keeps only the table and its cells.
  const b = book()
  const s = b.addWorksheet('List')
  s.addTable({ name: 'Plants', ref: 'B2', headerRow: true, totalsRow: false, columns: [{ name: 'ID' }, { name: 'Name' }, { name: 'Qty' }], rows: [['p1', 'Fern', 4], ['p2', 'Ash', 9], ['p3', 'Moss', 12]] })
  s.getCell('A1').value = 'Table under a title'
  await save(b, 'list-in-table.xlsx')
}
// Other scripts and right-to-left, inline strings and a hidden row in the mapped list.
{
  const b = book()
  const s = b.addWorksheet('List', { views: [{ rightToLeft: true }] })
  s.addRow(['ID', 'Name'])
  ;[['a1', 'مرحبا بالعالم'], ['a2', 'שלום עולם'], ['a3', '日本語のテスト'], ['a4', 'Привет, мир'], ['a5', 'Ünïcödé façade'], ['a6', 'emoji 🌱 plant']].forEach(r => s.addRow(r))
  s.getRow(4).hidden = true
  await save(b, 'scripts-list.xlsx')
}
{
  const b = book()
  const s = b.addWorksheet('List'); s.addRow(['ID', 'Name']); ;[['i1', 'Inline one'], ['i2', 'Inline two'], ['i3', 'Shared three']].forEach(r => s.addRow(r))
  await save(b, 'inline-strings-list.xlsx', async zip => {
    const path = 'xl/worksheets/sheet1.xml'
    let xml = await zip.file(path).async('string')
    xml = xml.replace(/<c r="(A[23])"([^>]*)t="s"([^>]*)><v>\d+<\/v><\/c>/g, (m, ref) => ref === 'A2' ? '<c r="A2" t="inlineStr"><is><t>i1</t></is></c>' : '<c r="A3" t="inlineStr"><is><t>i2</t></is></c>')
    zip.file(path, xml)
  })
}
// A 1904 workbook whose list has a date column beside the mapped columns.
{
  const b = book(true)
  const s = b.addWorksheet('List'); s.addRow(['ID', 'Name', 'Due'])
  ;[['d1', 'First', new Date('2026-03-01T00:00:00Z')], ['d2', 'Second', new Date('2026-03-15T00:00:00Z')], ['d3', 'Third', new Date('2026-04-01T00:00:00Z')]].forEach(r => s.addRow(r))
  s.getColumn(3).numFmt = 'yyyy-mm-dd'
  await save(b, 'list-1904-dates.xlsx')
}
// A sheet with protection (no password) and hidden columns on the mapped list.
{
  const b = book()
  const s = b.addWorksheet('List'); s.addRow(['ID', 'Name', 'Internal']); ;[['h1', 'Visible', 'x'], ['h2', 'Also visible', 'y']].forEach(r => s.addRow(r))
  s.getColumn(3).hidden = true
  await s.protect('', { selectLockedCells: true })
  await save(b, 'protected-list.xlsx')
}
