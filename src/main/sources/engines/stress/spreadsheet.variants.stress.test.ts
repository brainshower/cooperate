import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { beforeAll, expect, it } from 'vitest'
import { spreadsheetConnector } from '../spreadsheet/spreadsheetConnector'
import { runCorpus } from './shared.corpus'
import { knownBugs } from './knownBugs'
import { variants } from './spreadsheet.variants'

// Generated variants (REQ-058 criterion 1.3) of every committed workbook and public-collection
// workbook that works. Each variant changes one named part of the file; the add, change, remove and
// undo checks of criterion 3 run on it, and so do a removal of the first and of the last row. The
// variants are made at test time in a scratch folder and are never kept.
let report: Awaited<ReturnType<typeof runCorpus>>
beforeAll(async () => { report = await runCorpus('spreadsheet', process.cwd(), { variants: true, report: 'spreadsheet-variants' }) }, 7_200_000)

const rows = () => report.files.flatMap(file => (file.variants ?? []).map(v => ({ ...v, key: file.name + ' :: ' + v.name })))
it('T-S-021 no generated variant is damaged, fails or hangs, apart from the known bugs', () => {
  expect(report.timedOut).toBe(0)
  expect(report.files.filter(f => (f.status === 'failed' || f.status === 'damaged') && !f.variants?.length).map(f => [f.name, f.reason])).toEqual([])
  expect(rows().filter(v => (v.status === 'damaged' || v.status === 'failed') && !knownBugs[v.key]).map(v => [v.key, v.status, v.stage, v.reason])).toEqual([])
})
// The engine's own check of its write caught these and refused, leaving the file as it was: correct,
// and not to be loosened. None is left: the six of the last round were a cell the library wrote in its
// row's style (customFormat="true"), a rich-text cell it moved, two variants that put their part inside
// a colour rule, and a Total Row moved onto a hidden row (now refused as no room). Any file hitting
// check-failed is new and fails below.
const checkFailed = new Set<string>([])
it('T-S-022 every refusal of a variant leaves the file as it was and gives an engine reason', () => {
  // Only the refusals a variant is expected to meet; any other code (check-failed, say) is the engine rejecting its own write and gets looked at.
  for (const v of rows().filter(x => x.status === 'refused')) expect(v.reason, v.key).toMatch(checkFailed.has(v.key) ? /^check-failed: / : /^(contract|no-room|cant-move|read-only|unreadable): /)
})
it('T-S-023 every kind of variant, and both removals, were tried on some file', () => {
  const tried = new Set(rows().filter(v => v.status !== 'skipped').map(v => v.name))
  for (const name of [...variants.map(v => v.name), 'remove-first-row', 'remove-last-row']) expect(tried.has(name), name).toBe(true)
})
it('T-S-024 the variants still show the known bugs, so a fix is noticed and the entry retired', () => {
  for (const key of Object.keys(knownBugs).filter(k => k.includes(' :: '))) {
    const row = rows().find(v => v.key === key)
    expect(row, key).toBeDefined()
    expect(row!.status === 'failed' || row!.status === 'damaged', key + ' now works: remove it from knownBugs').toBe(true)
  }
})
it('T-S-025 a removal keeps digit text on the rows it moves up as text, on a made-up list', async () => {
  // Found on poi/64508.xlsx and poi/64667.xlsx (column F, "Barcode") by remove-first-row: a text cell
  // holding only digits came back as a number. A text value starting with 0 stayed text.
  const folder = mkdtempSync(join(tmpdir(), 'digit-text-'))
  try {
    const file = join(folder, 'list.xlsx')
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('List')
    sheet.addRow(['ID', 'Name', 'Barcode'])
    for (const [id, name, code] of [['a1', 'One', '0630996510285'], ['a2', 'Two', '9001890119712'], ['a3', 'Three', '9001890119999']]) sheet.addRow([id, name, code])
    await book.xlsx.writeFile(file)
    const source = spreadsheetConnector(file, { sheet: 'List', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, label: { column: 'Name', type: 'text' } } })
    await source.read()
    const before = XLSX.read(readFileSync(file)).Sheets.List
    expect([before.C2.t, before.C3.t, before.C4.t]).toEqual(['s', 's', 's'])
    ;(await source.prepare([{ op: 'remove', id: 'a1' }])).commit()
    const after = XLSX.read(readFileSync(file)).Sheets.List
    // The rows moved up one, so Barcode now sits in C2 and C3, as text.
    expect([[after.C2.t, after.C2.v], [after.C3.t, after.C3.v]]).toEqual([['s', '9001890119712'], ['s', '9001890119999']])
  } finally { rmSync(folder, { recursive: true, force: true }) }
})
