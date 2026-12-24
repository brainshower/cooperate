// The stress round's unseen cases, all made-up data. Workbooks are drafted by ExcelJS (tables,
// no notes) and saved by Excel, so the files tested are Excel's own. The CSV and JSON are
// written as another app would write them.
import ExcelJS from 'exceljs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const box = join(homedir(), 'Library/Containers/com.microsoft.Excel/Data/poc-stress'); mkdirSync(box, { recursive: true })
const item = (id, ext, name, description) => `id: ${id}\nextension: ${ext}\nkind: book\nname: ${name}\ndescription: ${description}\nsettings: {}\nformatVersion: 1\ncreated: 2026-11-10T09:00:00.000Z\narchivedAt: null\ncontrollers: []\n`
const sample = (ext, files = {}, meta) => {
  const dir = join(ROOT, 'samples', ext); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'item.yaml'), item(`itm_${ext.replace(/-/g, '').slice(0, 6)}01`, ext, ...meta))
  for (const [n, body] of Object.entries(files)) writeFileSync(join(dir, n), body)
  return dir
}
const excelSave = (draft, out) => execFileSync('osascript', ['-e', `tell application "Microsoft Excel"
  set display alerts to false
  open (POSIX file "${join(box, draft)}")
  repeat 20 times
    if (count of workbooks) > 0 then
      if (name of every workbook) contains "${draft}" then exit repeat
    end if
    delay 0.5
  end repeat
  save workbook as workbook "${draft}" filename (POSIX file "${join(box, out)}" as string) file format Excel XML file format
  close workbook "${out}" saving no
end tell`], { stdio: 'inherit', timeout: 120000 })

// 1. Projects: one sheet with two tables side by side that share a column name ("Due"), and a
//    summary sheet whose formulas refer to the tables.
{
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Board', { views: [{ state: 'frozen', ySplit: 3 }] })
  ws.getCell('A1').value = 'Studio projects'; ws.getCell('A1').font = { bold: true, size: 14 }
  ws.addTable({ name: 'Projects', ref: 'A3', headerRow: true, style: { theme: 'TableStyleMedium2', showRowStripes: true },
    columns: [{ name: 'Code' }, { name: 'Project' }, { name: 'Owner' }, { name: 'Status' }, { name: 'Due' }],
    rows: [
      ['P-101', 'Spring catalogue', 'Robin', 'Active', new Date('2027-03-01T00:00:00Z')],
      ['P-102', 'Website refresh', 'Sam', 'Active', new Date('2027-01-15T00:00:00Z')],
      ['P-103', 'Trade show stand', 'Robin', 'Planned', new Date('2027-05-20T00:00:00Z')],
      ['P-104', 'Brand guidelines', 'Alex', 'Done', new Date('2026-10-30T00:00:00Z')],
    ] })
  ws.addTable({ name: 'Milestones', ref: 'H3', headerRow: true, style: { theme: 'TableStyleLight9', showRowStripes: true },
    columns: [{ name: 'Project' }, { name: 'Milestone' }, { name: 'Due' }, { name: 'Done' }],
    rows: [
      ['P-101', 'Photo shoot', new Date('2026-12-10T00:00:00Z'), 'Yes'],
      ['P-101', 'Proofs to printer', new Date('2027-02-01T00:00:00Z'), 'No'],
      ['P-102', 'Wireframes signed off', new Date('2026-11-20T00:00:00Z'), 'Yes'],
      ['P-102', 'Launch', new Date('2027-01-15T00:00:00Z'), 'No'],
      ['P-103', 'Stand design', new Date('2027-03-15T00:00:00Z'), 'No'],
      ['P-104', 'Final PDF', new Date('2026-10-30T00:00:00Z'), 'Yes'],
    ] })
  for (let r = 4; r <= 7; r++) ws.getCell(`E${r}`).numFmt = 'd mmm yyyy'
  for (let r = 4; r <= 9; r++) ws.getCell(`J${r}`).numFmt = 'd mmm yyyy'
  ws.columns = [{ width: 9 }, { width: 22 }, { width: 10 }, { width: 10 }, { width: 13 }, { width: 3 }, { width: 3 }, { width: 9 }, { width: 24 }, { width: 13 }, { width: 7 }]
  const sum = wb.addWorksheet('Summary')
  sum.getCell('A1').value = 'Active projects'; sum.getCell('B1').value = { formula: 'COUNTIF(Projects[Status],"Active")' }
  sum.getCell('A2').value = 'Milestones still to do'; sum.getCell('B2').value = { formula: 'COUNTIF(Milestones[Done],"No")' }
  sum.columns = [{ width: 24 }, { width: 8 }]
  await wb.xlsx.writeFile(join(box, 'draft-projects.xlsx'))
  excelSave('draft-projects.xlsx', 'projects.xlsx')
  copyFileSync(join(box, 'projects.xlsx'), join(sample('projects', {}, ['Studio projects', 'Projects and their milestones.']), 'projects.xlsx'))
}

// 2. Budget: formulas in every data row (difference, % used), a total row, money formats, and a
//    monthly income on another sheet that a formula refers to by name.
{
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Budget')
  ws.getCell('A1').value = 'Household budget, December'; ws.getCell('A1').font = { bold: true, size: 14 }
  ws.getRow(3).values = ['Category', 'Planned', 'Spent', 'Left', '% used', 'Notes']; ws.getRow(3).font = { bold: true }
  const rows = [['Rent', 1200, 1200, ''], ['Groceries', 450, 312.4, ''], ['Transport', 120, 96.5, 'Monthly pass'], ['Utilities', 180, 0, 'Bill due 15th'], ['Eating out', 150, 171.2, 'Over: birthday dinner'], ['Savings', 300, 300, '']]
  rows.forEach((r, i) => {
    const n = 4 + i; const row = ws.getRow(n)
    row.values = [r[0], r[1], r[2], { formula: `B${n}-C${n}` }, { formula: `IF(B${n}=0,"",C${n}/B${n})` }, r[3]]
    for (const c of [2, 3, 4]) row.getCell(c).numFmt = '"$"#,##0.00'
    row.getCell(5).numFmt = '0%'
  })
  ws.getCell('A11').value = 'Total'; ws.getCell('A11').font = { bold: true }
  for (const [c, f] of [['B', 'SUM(B4:B9)'], ['C', 'SUM(C4:C9)'], ['D', 'SUM(D4:D9)']]) { ws.getCell(`${c}11`).value = { formula: f }; ws.getCell(`${c}11`).numFmt = '"$"#,##0.00'; ws.getCell(`${c}11`).font = { bold: true } }
  ws.getCell('A12').value = 'Left of income'; ws.getCell('D12').value = { formula: 'Income-C11' }; ws.getCell('D12').numFmt = '"$"#,##0.00'
  ws.addConditionalFormatting({ ref: 'E4:E9', rules: [{ type: 'cellIs', operator: 'greaterThan', formulae: ['1'], style: { font: { color: { argb: 'FF9C0006' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } } }] })
  ws.columns = [{ width: 16 }, { width: 11 }, { width: 11 }, { width: 11 }, { width: 8 }, { width: 24 }]
  const s = wb.addWorksheet('Settings'); s.getCell('A1').value = 'Monthly income'; s.getCell('B1').value = 3100; s.getCell('B1').numFmt = '"$"#,##0.00'
  wb.definedNames.add('Settings!$B$1', 'Income')
  await wb.xlsx.writeFile(join(box, 'draft-budget.xlsx'))
  excelSave('draft-budget.xlsx', 'budget.xlsx')
  copyFileSync(join(box, 'budget.xlsx'), join(sample('budget', {}, ['December budget', 'The household budget for December.']), 'budget.xlsx'))
}
rmSync(box, { recursive: true, force: true })

// 3. Expenses: a CSV as a European bank exports it: semicolons, a BOM, CRLF line endings,
//    decimal commas, day.month.year dates, and a quoted field with a semicolon in it.
{
  const lines = ['Datum;Beschreibung;Betrag;Kategorie;Beleg', '03.11.2026;Bäckerei Krume;4,80;Essen;nein', '05.11.2026;"Bahn; Monatskarte";89,00;Reise;ja', '12.11.2026;Bürobedarf Klammer;23,45;Büro;ja', '19.11.2026;Café Mohn;12,50;Essen;nein', '21.11.2026;Druckerei Satz;140,00;Büro;ja']
  sample('expenses', { 'expenses.csv': '﻿' + lines.join('\r\n') + '\r\n' }, ['Expenses', 'Business expenses from the bank export.'])
}

// 4. Books: a JSON file another app keeps, with nested authors and optional fields.
{
  const books = { version: 2, updated: '2026-11-20', books: [
    { isbn: '978-0-00-000001-1', title: 'The Quiet Orchard', authors: [{ name: 'Mara Ellison' }], year: 2019, status: 'read', rating: 4, tags: ['fiction'] },
    { isbn: '978-0-00-000002-8', title: 'Maps of Small Rivers', authors: [{ name: 'Tobias Wren' }, { name: 'Ines Calder' }], year: 2022, status: 'reading', tags: ['nature', 'essays'] },
    { isbn: '978-0-00-000003-5', title: 'Practical Bookbinding', authors: [{ name: 'Hal Prentice' }], year: 2015, status: 'to-read', tags: [] },
  ] }
  sample('books', { 'books.json': JSON.stringify(books, null, 2) + '\n' }, ['Reading list', 'Books read, being read and to read.'])
}

// 5 and 6 start without a file: the habit tracker keeps its own records, and the new CRM starts
// from nothing.
sample('habits', {}, ['Habits', 'Daily habits.'])
sample('clients', {}, ['Clients', 'A new client list.'])
console.log('samples: projects, budget, expenses, books, habits, clients')
