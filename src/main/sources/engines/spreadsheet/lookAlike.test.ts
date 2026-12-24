// Look-alike sheets in one workbook (REQ-007.8, REQ-031.9): the same headings in the same order,
// and the one whose name carries the latest date. Made-up workbooks only.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, expect, it } from 'vitest'
import { latestSheet, lookAlikeGroups, sheetNameDate } from './lookAlike'
import { spreadsheetConnector } from './spreadsheetConnector'

// The full library, untyped: the app's own declaration covers only what the engine uses.
const XlsxPopulate = createRequire(import.meta.url)('xlsx-populate')

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

async function workbook(sheets: Record<string, unknown[][]>) {
  const dir = mkdtempSync(join(tmpdir(), 'look-alike-'))
  dirs.push(dir)
  const wb = await XlsxPopulate.fromBlankAsync()
  Object.entries(sheets).forEach(([name, rows], index) => (index ? wb.addSheet(name) : wb.sheet(0).name(name)).cell('A1').value(rows))
  const file = join(dir, 'contacts.xlsx')
  await wb.toFileAsync(file)
  return file
}
const contract = { format: 'xlsx', sheet: 'Contacts', headerRow: 1, identifier: 'email',
  fields: { email: { column: 'Email', type: 'text' }, name: { column: 'Name', type: 'text' } } }
const HEAD = ['Email', 'Name', 'Company']

it('T-U-157 discover reports the sheets with the same headings in the same order, and the one named latest', async () => {
  const file = await workbook({
    Contacts: [HEAD, ['ana@example.test', 'Ana Sample', 'Bolt Works']],
    'Contacts (old)': [HEAD],
    'Contacts Nov 2026': [HEAD, ['bo@example.test', 'Bo Invented', 'Cog Supply']],
    Reordered: [['Name', 'Email', 'Company']],
    Fewer: [['Email', 'Name']],
    Notes: [['Anything']],
  })
  const found = await spreadsheetConnector(file, contract).discover()
  expect(found.lookAlike).toEqual([{ sheets: ['Contacts', 'Contacts (old)', 'Contacts Nov 2026'], latest: 'Contacts Nov 2026' }])
  // Each sheet's headings, as the main process compares them after a Refresh.
  expect(await spreadsheetConnector(file, contract).headings()).toMatchObject({ Contacts: HEAD, Reordered: ['Name', 'Email', 'Company'], Fewer: ['Email', 'Name'] })
})

it('T-U-157 with no date in any name, discover names the look-alike sheets and suggests none; a workbook of one list reports none', async () => {
  const copies = await workbook({ Contacts: [HEAD], 'Contacts (old)': [HEAD], 'Contacts copy': [HEAD] })
  expect((await spreadsheetConnector(copies, contract).discover()).lookAlike).toEqual([{ sheets: ['Contacts', 'Contacts (old)', 'Contacts copy'], latest: null }])
  const single = await workbook({ Contacts: [HEAD], Companies: [['Name', 'Country']] })
  expect((await spreadsheetConnector(single, contract).discover()).lookAlike).toEqual([])
})

it('T-U-157 groups only sheets with headings, exactly as written and in order', () => {
  expect(lookAlikeGroups({ A: ['x', 'y'], B: ['x', 'y'], C: ['y', 'x'], D: [], E: [], F: ['x', 'y', 'z'] })).toEqual([['A', 'B']])
  expect(lookAlikeGroups({ A: ['Email'], B: ['email'] })).toEqual([])
})

it.each([
  ['Contacts Nov 2026', { year: 2026, month: 11 }],
  ['Contacts November 2026', { year: 2026, month: 11 }],
  ['Contacts nov. 2026', { year: 2026, month: 11 }],
  ['Contacts Sept-2026', { year: 2026, month: 9 }],
  ['Contacts 2026 March', { year: 2026, month: 3 }],
  ['Contacts 2026-11', { year: 2026, month: 11 }],
  ['Contacts 2026-11-05', { year: 2026, month: 11, day: 5 }],
  ['Contacts 11/2026', { year: 2026, month: 11 }],
  ['Contacts 2026', { year: 2026 }],
  ['Contacts 2026-13', { year: 2026 }],
])('T-U-157 reads the date in the sheet name %s', (name, date) => {
  expect(sheetNameDate(name)).toEqual(date)
})

it.each(['Contacts', 'Contacts (old)', 'Contacts 3', 'Contacts 12345', 'Mayfield list', 'Contacts 1850'])('T-U-157 finds no date in %s', name => {
  expect(sheetNameDate(name)).toBeNull()
})

it('T-U-157 suggests the latest dated name; a tie, or dates that cannot be ordered, suggest none', () => {
  expect(latestSheet(['Contacts', 'Contacts Oct 2026', 'Contacts Nov 2026', 'Contacts (old)'])).toBe('Contacts Nov 2026')
  expect(latestSheet(['Contacts 2025', 'Contacts 2026-01'])).toBe('Contacts 2026-01')
  expect(latestSheet(['Contacts', 'Contacts 2025'])).toBe('Contacts 2025')
  expect(latestSheet(['Contacts Nov 2026', 'Contacts 2026-11'])).toBeNull()
  expect(latestSheet(['Contacts 2026', 'Contacts Nov 2026'])).toBeNull()
  expect(latestSheet(['Contacts', 'Contacts (old)'])).toBeNull()
})

it('T-U-157 a sheet\'s headings leave out blank columns, and are read as shown, so a gap or a spaced heading still looks alike', async () => {
  const file = await workbook({ Contacts: [HEAD], 'Contacts (old)': [['Email', '', ' Name ', 'Company']] })
  expect(await spreadsheetConnector(file, contract).headings()).toMatchObject({ Contacts: HEAD, 'Contacts (old)': HEAD })
  expect((await spreadsheetConnector(file, contract).discover()).lookAlike).toEqual([{ sheets: ['Contacts', 'Contacts (old)'], latest: null }])
})
