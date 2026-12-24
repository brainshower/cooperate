// T-U-166: the field matrix (../fieldMatrix.mjs) for ODS, which is read and never written. A value
// of every type reads as it was typed; every operation is refused. The workbook is made by SheetJS.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { expect, it } from 'vitest'
import { readOnlyMatrix } from '../fieldMatrix.mjs'
import { odsConnector } from './ods'

const fields = { id: { column: 'ID', type: 'text' }, text: { column: 'Text', type: 'text' }, number: { column: 'Number', type: 'number' }, date: { column: 'Date', type: 'date' }, choice: { column: 'Choice', type: 'choice', allowed: ['Red', 'Grün'] }, list: { column: 'List', type: 'list' }, yesno: { column: 'Yes', type: 'yesno' } }
const path = dir => join(dir, 'list.ods')
const make = (dir, rows) => {
  const ws = XLSX.utils.aoa_to_sheet([Object.values(fields).map(f => f.column), ...rows], { UTC: true })
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'List')
  writeFileSync(path(dir), XLSX.write(wb, { type: 'buffer', bookType: 'ods' }))
}
const open = dir => odsConnector(path(dir), { sheet: 'List', identifier: 'id', fields })
const rows = [
  ['a', '007', 0, new Date('2026-02-28T00:00:00Z'), 'Red', 'x, y', true],
  ['b', '=1+1', -1.5, new Date('2024-02-29T00:00:00Z'), 'grün', '日本', false],
  ['c', 'one line', null, null, null, null, null],
]
readOnlyMatrix({ name: 'ODS', make: dir => make(dir, rows), open })

it('T-U-166 ODS: a value of every type reads as it was typed, and a wrong one is a row with a problem', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ods-fields-'))
  try {
    make(dir, [...rows, ['d', 'x', 'many', 'n/a', 'Blue', 'z', 'maybe']])
    const bytes = readFileSync(path(dir))
    expect((await open(dir).read()).map(r => Object.values(r.fields))).toEqual([
      ['a', '007', 0, '2026-02-28', 'Red', ['x', 'y'], true],
      ['b', '=1+1', -1.5, '2024-02-29', 'Grün', ['日本'], false],
      ['c', 'one line', null, null, null, null, null],
      ['d', 'x', 'many', 'n/a', 'Blue', ['z'], 'maybe'],
    ])
    expect((await open(dir).check()).map(p => [p.id, p.field])).toEqual([['d', 'number'], ['d', 'date'], ['d', 'choice'], ['d', 'yesno']])
    expect(readFileSync(path(dir))).toEqual(bytes)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
