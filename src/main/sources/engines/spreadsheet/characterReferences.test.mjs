// Strings written with numeric character references (Don&#039;t, &#26085;&#26399;), and a string of
// whitespace alone, as some producers write them: a write reads them as the characters they are,
// keeps the file's own string table, and changes nothing else. All fixtures are made-up data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { spreadsheetConnector } from './spreadsheetConnector'

const STRINGS = 'xl/sharedStrings.xml'
const contract = { sheet: 'List', identifier: 'id', fields: { id: { column: 'Code', type: 'text' }, name: { column: 'Name', type: 'text' } } }
let dir, file
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'character-references-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function referencesBook() {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List'), other = wb.addWorksheet('Notes')
  ws.getRow(1).values = ['Code', 'Name']
  ws.getRow(2).values = ['k1', "Don't stop"]
  ws.getRow(3).values = ['k2', '日期 时间']
  other.getCell('A1').value = 'SPACER'
  await wb.xlsx.writeFile(file)
  const zip = await JSZip.loadAsync(readFileSync(file))
  const xml = await zip.file(STRINGS).async('string')
  let next = xml
  for (const [from, to] of [['Don&apos;t stop', 'Don&#039;t stop'], ['日期 时间', '&#26085;&#26399; &#x65F6;&#38388;'], ['<t>SPACER</t>', '<t> \t\n</t>']]) {
    expect(next).toContain(from)
    next = next.replace(from, to)
  }
  zip.file(STRINGS, next)
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
}
const cells = () => { const book = XLSX.read(readFileSync(file)); return Object.fromEntries(book.SheetNames.flatMap(s => Object.entries(book.Sheets[s]).filter(([k]) => !k.startsWith('!')).map(([k, c]) => [s + '!' + k, c.v]))) }

it('T-U-042 a write reads numeric character references as their characters and keeps the file\'s string table', async () => {
  await referencesBook()
  const before = cells()
  expect(before['List!B2']).toBe("Don't stop")
  expect(before['Notes!A1']).toBe(' \t\n')
  const strings = await (await JSZip.loadAsync(readFileSync(file))).file(STRINGS).async('string')
  const c = spreadsheetConnector(file, contract)
  expect(await c.read()).toEqual([{ id: 'k1', fields: { id: 'k1', name: "Don't stop" } }, { id: 'k2', fields: { id: 'k2', name: '日期 时间' } }])
  await c.write([{ op: 'add', fields: { id: 'k3', name: 'Fern' } }])
  expect(cells()).toEqual({ ...before, 'List!A4': 'k3', 'List!B4': 'Fern' })
  // The file's own strings, byte for byte, with the new ones after them.
  const now = await (await JSZip.loadAsync(readFileSync(file))).file(STRINGS).async('string')
  expect(now).toBe(strings.replace(/ (?:count|uniqueCount)="\d+"/g, '').replace('</sst>', '<si><t xml:space="preserve">k3</t></si><si><t xml:space="preserve">Fern</t></si></sst>'))
  await c.write([{ op: 'set', id: 'k1', fields: { name: 'Moss' } }])
  expect(cells()['List!B2']).toBe('Moss')
  expect(cells()['List!B3']).toBe('日期 时间')
})
