// The unseen case for the fresh agent: a stock sheet, all made up. ExcelJS drafts it and Excel
// saves its own copy.
import ExcelJS from 'exceljs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
const ROOT = resolve(new URL('..', import.meta.url).pathname)
const box = join(homedir(), 'Library/Containers/com.microsoft.Excel/Data/poc-inventory'); mkdirSync(box, { recursive: true })
const wb = new ExcelJS.Workbook()
const ws = wb.addWorksheet('Stock', { views: [{ state: 'frozen', ySplit: 2 }] })
ws.mergeCells('A1:F1'); ws.getCell('A1').value = 'Studio stock'; ws.getCell('A1').font = { bold: true, size: 14 }
ws.getRow(2).values = ['SKU', 'Item', 'Location', 'Quantity', 'Reorder at', 'Last counted']; ws.getRow(2).font = { bold: true }
const items = [
  ['PAP-A4', 'Copy paper, A4 (box)', 'Shelf A', 12, 5, '2026-11-03'],
  ['PEN-BLK', 'Gel pens, black (pack)', 'Shelf A', 3, 4, '2026-11-03'],
  ['TAPE-MSK', 'Masking tape (roll)', 'Shelf B', 18, 6, '2026-10-28'],
  ['GLUE-STK', 'Glue sticks (pack)', 'Shelf B', 7, 3, '2026-10-28'],
  ['MILK-OAT', 'Oat milk (1 L)', 'Cold room', 2, 6, '2026-11-20'],
  ['COFF-BN', 'Coffee beans (1 kg)', 'Shelf C', 4, 2, '2026-11-18'],
  ['CUP-PPR', 'Paper cups (sleeve)', 'Shelf C', 0, 2, '2026-11-18'],
]
items.forEach((r, i) => { const row = ws.getRow(3 + i); row.values = [r[0], r[1], r[2], r[3], r[4], new Date(r[5] + 'T00:00:00Z')]; row.getCell(6).numFmt = 'd mmm yyyy'
  row.getCell(3).dataValidation = { type: 'list', allowBlank: false, formulae: ['Locations!$A$1:$A$4'] } })
ws.addConditionalFormatting({ ref: 'D3:D9', rules: [{ type: 'expression', formulae: ['D3<E3'], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } } }] })
ws.getCell('A11').value = 'Total units'; ws.getCell('A11').font = { bold: true }; ws.getCell('D11').value = { formula: 'SUM(D3:D9)' }
ws.columns = [{ width: 12 }, { width: 26 }, { width: 12 }, { width: 10 }, { width: 11 }, { width: 14 }]
const loc = wb.addWorksheet('Locations'); ['Shelf A', 'Shelf B', 'Shelf C', 'Cold room'].forEach((l, i) => { loc.getCell(`A${i + 1}`).value = l })
await wb.xlsx.writeFile(join(box, 'draft.xlsx'))
execFileSync('osascript', ['-e', `tell application "Microsoft Excel"
  set display alerts to false
  open (POSIX file "${join(box, 'draft.xlsx')}")
  repeat 20 times
    if (count of workbooks) > 0 then
      if (name of every workbook) contains "draft.xlsx" then exit repeat
    end if
    delay 0.5
  end repeat
  save workbook as workbook "draft.xlsx" filename (POSIX file "${join(box, 'stock.xlsx')}" as string) file format Excel XML file format
  close workbook "stock.xlsx" saving no
end tell`], { stdio: 'inherit', timeout: 120000 })
copyFileSync(join(box, 'stock.xlsx'), join(ROOT, 'samples/inventory/stock.xlsx'))
copyFileSync(join(ROOT, 'samples/crm/item.yaml'), join(ROOT, 'samples/inventory/item.yaml'))
rmSync(box, { recursive: true, force: true })
console.log('samples/inventory/stock.xlsx')
