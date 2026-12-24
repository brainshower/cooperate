// Build 3's test files, all made-up data. ExcelJS writes drafts (no notes, so its table bug
// doesn't apply), and Excel opens and saves each one, so the files tested are Excel's own.
import ExcelJS from 'exceljs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const box = join(homedir(), 'Library/Containers/com.microsoft.Excel/Data/poc-build3')
mkdirSync(box, { recursive: true })

// 1. Sparse: a title, headers on row 3 under other names, gaps, one row that breaks the rules,
//    no table, and a total under the data.
{
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('People')
  ws.mergeCells('A1:E1'); ws.getCell('A1').value = 'Client list'; ws.getCell('A1').font = { bold: true, size: 14 }
  ws.getRow(3).values = ['Full name', 'E-mail', 'Org', 'Stage', 'Notes']; ws.getRow(3).font = { bold: true }
  const rows = [
    ['Avery Hart', 'avery@northwind.example', 'Northwind', 'Lead', ''],
    ['Blake Moreno', 'blake@contoso.example', '', 'Won', 'Renewal in March'],
    ['Casey Lin', 'casey@fabrikam.example', 'Fabrikam', '', 'Stage not set yet'],
    ['Devon Price', 'devon@tailspin.example', '', 'Lost', ''],
    ['Emery Shah', 'emery@litware.example', 'Litware', 'Won', ''],
  ]
  rows.forEach((r, i) => { ws.getRow(4 + i).values = r })
  ws.getCell('A10').value = 'Total'; ws.getCell('A10').font = { bold: true }
  ws.getCell('B10').value = { formula: 'COUNTA(A4:A8)' }
  ws.columns = [{ width: 18 }, { width: 28 }, { width: 14 }, { width: 10 }, { width: 24 }]
  await wb.xlsx.writeFile(join(box, 'draft-sparse.xlsx'))
}
// 2. Template: an Excel table with headers, a dropdown and one empty, formatted row, as Excel
//    keeps for an empty table.
{
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Contacts')
  ws.addTable({ name: 'Contacts', ref: 'A1', headerRow: true, style: { theme: 'TableStyleMedium9', showRowStripes: true },
    columns: ['Name', 'Email', 'Company', 'Status'].map(name => ({ name, filterButton: true })), rows: [[null, null, null, null]] })
  ws.getCell('D2').dataValidation = { type: 'list', allowBlank: true, formulae: ['"Lead,Proposal,Won,Lost"'] }
  ws.columns = [{ width: 20 }, { width: 30 }, { width: 18 }, { width: 12 }]
  await wb.xlsx.writeFile(join(box, 'draft-template.xlsx'))
}
const save = (from, to) => `
  open (POSIX file "${join(box, from)}")
  repeat 20 times
    if (count of workbooks) > 0 then
      if (name of every workbook) contains "${from}" then exit repeat
    end if
    delay 0.5
  end repeat
  save workbook as workbook "${from}" filename (POSIX file "${join(box, to)}" as string) file format Excel XML file format
  close workbook "${to}" saving no`
execFileSync('osascript', ['-e', `tell application "Microsoft Excel"\n  set display alerts to false${save('draft-sparse.xlsx', 'people.xlsx')}\nend tell`], { stdio: 'inherit', timeout: 120000 })
copyFileSync(join(box, 'people.xlsx'), join(ROOT, 'samples/people-sparse/people.xlsx'))
execFileSync('osascript', ['-e', `tell application "Microsoft Excel"\n  set display alerts to false${save('draft-template.xlsx', 'contacts.xlsx')}\nend tell`], { stdio: 'inherit', timeout: 120000 })
copyFileSync(join(box, 'contacts.xlsx'), join(ROOT, 'samples/people-template/contacts.xlsx'))
rmSync(box, { recursive: true, force: true })

// 3. CSV: the same people, as a person would type it: LF, quoted commas, a bare quote.
writeFileSync(join(ROOT, 'samples/people-csv/people.csv'), [
  'name,email,company,status',
  'Avery Hart,avery@northwind.example,Northwind,Lead',
  'Blake Moreno,blake@contoso.example,"Contoso, Inc.",Won',
  'Kit "KC" Cole,kit@contoso.example,Contoso,Proposal',
  'Emery Shah,emery@litware.example,Litware,Won',
  '',
].join('\n'))
for (const d of ['people-sparse', 'people-template', 'people-csv']) cpSync(join(ROOT, 'samples/crm/item.yaml'), join(ROOT, `samples/${d}/item.yaml`))
console.log('made people-sparse/people.xlsx, people-template/contacts.xlsx, people-csv/people.csv')
