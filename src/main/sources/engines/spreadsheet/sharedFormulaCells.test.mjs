// A shared formula's cells written as empty elements, <f t="shared" si="0"></f>, rather than
// self-closed, as Excelize writes them: each is the shared formula moved to its cell, so a write
// that moves rows keeps them and their results, and its check reads them that way. All fixtures
// are made-up data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { spreadsheetConnector } from './spreadsheetConnector'
import { inspect } from './inspect'

const SHEET = 'xl/worksheets/sheet1.xml'
const contract = { sheet: 'List', identifier: 'id', fields: { id: { column: 'Code', type: 'text' }, name: { column: 'Name', type: 'text' } } }
let dir, file
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'shared-formula-cells-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('T-U-042 an add keeps a shared formula whose cells are written as empty elements, with their results', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.getRow(1).values = ['Code', 'Name']
  for (const [i, row] of [['k1', 'Fern'], ['k2', 'Moss'], ['k3', 'Ash']].entries()) ws.getRow(2 + i).values = row
  ws.getCell('H2').value = 'SPACER'
  await wb.xlsx.writeFile(file)
  const zip = await JSZip.loadAsync(readFileSync(file))
  const xml = await zip.file(SHEET).async('string')
  const shared = /<c r="H2"[^>]*>[\s\S]*?<\/c>/
  expect(xml).toMatch(shared)
  zip.file(SHEET, xml.replace(shared, '<c r="H2"><f t="shared" ref="H2:J2" si="0">LEN(B2)</f><v>4</v></c><c r="I2"> <f t="shared" si="0"></f> <v>0</v></c><c r="J2"><f t="shared" si="0"></f></c>'))
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const c = spreadsheetConnector(file, contract)
  await c.read()
  await c.write([{ op: 'add', fields: { id: 'k4', name: 'Elm' } }])
  let cells = (await inspect(file)).cells
  expect([cells['List!H2'].formula, cells['List!I2'].formula, cells['List!J2']?.formula]).toEqual(['LEN(B2)', 'LEN(C2)', 'LEN(D2)'])
  expect([cells['List!H2'].value, cells['List!I2'].value]).toEqual(['4', '0'])
  expect(cells['List!A5'].value).toBe('k4')
})
