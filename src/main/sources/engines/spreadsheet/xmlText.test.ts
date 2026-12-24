// Text as a workbook's cells hold it (ECMA-376 ST_Xstring), as Excel reads and writes it. The disk is
// read as raw XML and by ExcelJS's own zip, never through the engine. All data is made up.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { spreadsheetConnector } from './spreadsheetConnector'
import { cellText, textOfCell } from './xmlText'

let dir: string, file: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cell-text-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const fields = { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } }
async function book(...names: ExcelJS.CellValue[]) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addRow(['ID', 'Name'])
  names.forEach((name, i) => ws.addRow(['r' + (i + 1), name]))
  await wb.xlsx.writeFile(file)
  return wb
}
const xml = async (path: string) => (await JSZip.loadAsync(readFileSync(file))).file(path)!.async('string')

it.each([
  ['a\rb', 'a_x000D_b'], ['a\r\nb', 'a_x000D_\nb'], ['_x0041_', '_x005F_x0041_'], ['_xAbCd_ and _x00e9_', '_x005F_xAbCd_ and _x005F_x00e9_'],
  ['_x004_', '_x004_'], ['_x00411_', '_x00411_'], ['_X0041_', '_X0041_'], ['x0041_', 'x0041_'], ['plain_text', 'plain_text'], ['__x0041_', '__x005F_x0041_'], ['', ''],
])('T-U-166 writes %j as %j and reads it back', (text, held) => {
  expect(cellText(text)).toBe(held)
  expect(textOfCell(held)).toBe(text)
})
it('T-U-166 reads a character code in either case of its digits', () => {
  expect(textOfCell('a_x000d_b_x00E9__x00e9_')).toBe('a\rbéé')
})

it('T-U-166 a carriage return and text like a character code reach the file as Excel writes them', async () => {
  await book('A', 'B')
  const c = spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields })
  await c.read()
  await c.write([{ op: 'set', id: 'r1', fields: { name: 'one\r\ntwo' } }, { op: 'add', fields: { id: 'r3', name: '_x0041_' } }])
  const strings = await xml('xl/sharedStrings.xml')
  expect(strings).toContain('one_x000D_\ntwo')
  expect(strings).toContain('>_x005F_x0041_<')
  expect((await c.read()).map(r => r.fields.name)).toEqual(['one\r\ntwo', 'B', '_x0041_'])
})

it('T-U-166 text another app wrote with character codes reads as Excel shows it: plain, rich, in the cell, a heading and a choice', async () => {
  const wb = await book('one_x000D_\ntwo', { richText: [{ font: { bold: true }, text: 'a_x000D_' }, { text: 'b' }] }, 'inline', 'Re_x0064_')
  wb.addWorksheet('Choices').addRow(['Re_x0064_'])
  wb.worksheets[0].getCell('C1').value = 'Col_x006F_ur'; wb.worksheets[0].getCell('C2').value = 'red'
  await wb.xlsx.writeFile(file)
  const zip = await JSZip.loadAsync(readFileSync(file)), path = 'xl/worksheets/sheet1.xml'
  const sheet = (await zip.file(path)!.async('string')).replace(/<c r="B4"[^>]*>[\s\S]*?<\/c>/, '<c r="B4" t="inlineStr"><is><r><t>in_x000D_</t></r><r><t>line</t></r></is></c>')
  zip.file(path, sheet); writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const c = spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields: { ...fields, colour: { column: 'Colour', type: 'choice', allowedFrom: { sheet: 'Choices', range: 'A1:A5' } } } })
  expect((await c.read()).map(r => r.fields.name)).toEqual(['one\r\ntwo', 'a\rb', 'in\rline', 'Red'])
  expect((await c.read())[0].fields.colour).toBe('Red')
  expect(await c.allowed()).toEqual({ colour: ['Red'] })
  // A row that moves keeps its text as the file has it.
  await c.write([{ op: 'remove', id: 'r1' }])
  expect(await xml('xl/sharedStrings.xml')).toContain('one_x000D_')
  expect((await c.read()).map(r => r.fields.name)).toEqual(['a\rb', 'in\rline', 'Red'])
})

it('T-U-166 a yes/no cell holding anything but a true or false is a row with a problem', async () => {
  const wb = await book(true, false, 'yes', 1)
  void wb
  const c = spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields: { ...fields, name: { column: 'Name', type: 'yesno' } } })
  expect((await c.read()).map(r => r.fields.name)).toEqual([true, false, 'yes', 1])
  expect(await c.check()).toEqual([['r3', 4], ['r4', 5]].map(([id, row]) => ({ id, row, field: 'name', problem: englishT('officeFiles:spreadsheet.problems.notYesNo') })))
  await expect(c.write([{ op: 'set', id: 'r1', fields: { name: 'maybe' } }])).rejects.toMatchObject({ code: 'contract', details: [expect.objectContaining({ id: 'r1', field: 'name' })] })
})

it('T-U-166 a list item that would come back as others, changed or not at all is refused, and says why', async () => {
  await book('x')
  for (const [separator, fine, changed] of [[undefined, [['a b', 'c;d']], [['a, b'], ['', 'a'], [' a']]], ['|', [['a, b', 'c']], [['a|b'], ['a ']]]] as const) {
    const c = spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields: { ...fields, name: { column: 'Name', type: 'list', separator } } })
    await c.read()
    for (const name of changed) {
      const was = readFileSync(file)
      await expect(c.write([{ op: 'set', id: 'r1', fields: { name } }])).rejects.toMatchObject({ code: 'invalid-value', message: englishT('officeFiles:spreadsheet.values.listItem', { column: 'Name', separator: separator ?? ',' }), details: { field: 'name' } })
      expect(readFileSync(file).equals(was)).toBe(true)
    }
    for (const name of fine) { await c.write([{ op: 'set', id: 'r1', fields: { name } }]); expect((await c.read())[0].fields.name).toEqual(name) }
  }
})

it('T-U-166 a link goes with its value, and empty text has none', async () => {
  await book('ann@example.com')
  const c = spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields: { ...fields, name: { column: 'Name', type: 'text', link: 'mailto' } } })
  await c.read()
  await c.write([{ op: 'set', id: 'r1', fields: { name: 'ben@example.com' } }])
  expect(await xml('xl/worksheets/_rels/sheet1.xml.rels')).toContain('"mailto:ben@example.com"')
  await c.write([{ op: 'set', id: 'r1', fields: { name: '' } }, { op: 'add', fields: { id: 'r2', name: '' } }])
  expect(await xml('xl/worksheets/sheet1.xml')).not.toContain('<hyperlink ')
})
