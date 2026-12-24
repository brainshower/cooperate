// A choice in another case is the allowed value: read and written in the allowed spelling; a write
// that only says what the cell already says leaves its cell (REQ-010 c5, T-U-030). Made-up data.
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { spreadsheetConnector } from './spreadsheetConnector'

let dir, file
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sheet-choice-')); file = join(dir, 'book.xlsx') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
async function book(rows, choice = { allowed: ['Red', 'Green', '7'] }) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addRows([['ID', 'Colour', 'Note'], ...rows])
  wb.addWorksheet('Colours').addRows([['Red'], ['Green'], ['red']])
  await wb.xlsx.writeFile(file)
  return spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, colour: { column: 'Colour', type: 'choice', ...choice }, note: { column: 'Note', type: 'text' } } })
}
const cells = () => XLSX.utils.sheet_to_json(XLSX.read(readFileSync(file)).Sheets.List, { header: 1 }).slice(1)
const set = (id, fields) => ({ op: 'set', id, fields })
const read = async c => (await c.read()).map(row => row.fields.colour)

it('T-U-030 a new choice is written in the allowed spelling, changed to and added, and undone', async () => {
  const c = await book([['a', ' rED ', 'x'], ['b', null, 'y']])
  const was = readFileSync(file)
  expect(await read(c)).toEqual(['Red', null])
  const done = await (await c.prepare([set('b', { colour: ' green' }), { op: 'add', fields: { id: 'c', colour: 'RED' } }])).commit()
  expect(cells()).toEqual([['a', ' rED ', 'x'], ['b', 'Green', 'y'], ['c', 'Red']])
  await done.restore()
  expect(readFileSync(file).equals(was)).toBe(true)
})
it('T-U-030 a choice that only says what its cell says is left as typed, beside another change and alone', async () => {
  const c = await book([['a', ' rED ', 'x'], ['b', 7, 'y']])
  await read(c)
  const was = readFileSync(file)
  for (const colour of ['Red', 'RED', ' red ']) expect(await c.write([set('a', { colour })])).toMatchObject({ changed: ['a'] })
  await c.write([set('b', { colour: '7' })])
  await c.write([set('a', { colour: 'Red' }), set('b', { colour: '7' })])
  expect(readFileSync(file).equals(was)).toBe(true)
  await c.write([set('a', { colour: 'Red', note: 'z' })])
  expect(cells()).toEqual([['a', ' rED ', 'z'], ['b', 7, 'y']])
})
it('T-U-030 a choice set back after another change in the same plan is written', async () => {
  const c = await book([['a', 'rED', 'x'], ['b', 'Red', 'y']])
  await c.write([set('a', { colour: 'green' }), set('a', { colour: 'red' }), { op: 'add', fields: { id: 'c', colour: 'Red' } }, set('c', { colour: 'GREEN' }), set('c', { colour: 'green' })])
  expect(cells()).toEqual([['a', 'Red', 'x'], ['b', 'Red', 'y'], ['c', 'Green']])
})
it('T-U-030 where two allowed values differ only in case, the exact spelling wins, listed in the contract or in a sheet', async () => {
  for (const choice of [{ allowed: ['red', 'Red'] }, { allowedFrom: { sheet: 'Colours', range: 'A1:A3' } }]) {
    const c = await book([['a', 'Red', 'x'], ['b', 'red', 'y']], choice)
    expect(await read(c)).toEqual(['Red', 'red'])
    await c.write([set('a', { colour: 'red' }), set('b', { colour: 'Red' })])
    expect(cells()).toEqual([['a', 'red', 'x'], ['b', 'Red', 'y']])
  }
})
it('T-U-030 text given to a cell that holds a number is written as text, as before', async () => {
  const c = await book([['a', 'Red', 5]])
  await c.read()
  await c.write([set('a', { note: '5' })])
  expect(XLSX.read(readFileSync(file)).Sheets.List.C2).toMatchObject({ t: 's', v: '5' })
})
it('T-U-030 what is no choice is refused as before', async () => {
  const c = await book([['a', 'Red', 'x']])
  for (const colour of ['Blue', 8]) await expect(c.write([set('a', { colour })])).rejects.toMatchObject({ code: 'contract' })
  expect(cells()).toEqual([['a', 'Red', 'x']])
})
it('T-U-030 a formula that shows a choice in another case stays when the choice is only repeated', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
  ws.addRows([['ID', 'Colour'], ['a', { formula: 'UPPER("red")', result: 'RED' }], ['b', 'Red']])
  await wb.xlsx.writeFile(file)
  const c = spreadsheetConnector(file, { sheet: 'List', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, colour: { column: 'Colour', type: 'choice', allowed: ['Red', 'Green'] } } })
  await c.read()
  await c.write([set('a', { colour: 'red' })])
  await c.write([set('a', { colour: 'red' }), set('b', { colour: 'green' })])
  expect(XLSX.read(readFileSync(file)).Sheets.List.B2).toMatchObject({ f: 'UPPER("red")', v: 'RED' })
  expect(cells()[1]).toEqual(['b', 'Green'])
  await expect(c.write([set('a', { colour: 'green' })])).rejects.toMatchObject({ code: 'formula-cell' })
})

it('T-U-030 no steps at all keep nothing for Undo and leave the file', async () => {
  const c = await book([['a', 'Red', 'x']])
  await c.read()
  const was = readFileSync(file), kept = []
  const done = (await c.prepare([])).commit(() => kept.push('kept'))
  done.restore()
  expect([done.changed, kept]).toEqual([[], []])
  expect(readFileSync(file).equals(was)).toBe(true)
})
it('T-U-030 a plan that changes no cell keeps the file\'s own bytes, checked as any write is', async () => {
  const c = await book([['a', 'rED', 'x'], ['b', 'Red', 'y'], [null, 'GREEN', 'z']])
  await c.read(); await c.check()
  const was = readFileSync(file), seen = []
  const p = await c.prepare([set('a', { colour: 'Red' }), set('A', { colour: 'RED' }), set('b', { colour: 'red' }), { op: 'set', row: 4, fields: { colour: 'green' } }], { verify: (after, ids, { rows }) => { seen.push(Object.keys(after).length, ids, rows.map(r => r.fields.colour)) } })
  expect(p.changed).toEqual(['a', 'b'])
  expect(seen).toEqual([3, ['a', 'b'], ['Red', 'Red', 'Green']])
  const kept = []
  const done = p.commit((path, before, after) => kept.push([path, before.bytes.equals(was), after === before.fp]))
  expect(kept).toEqual([[realpathSync(file), true, true]])
  expect(done.changed).toEqual(['a', 'b'])
  done.restore()
  expect(readFileSync(file).equals(was)).toBe(true)
  expect(readdirSync(dir)).toEqual(['book.xlsx'])
})
it('T-U-030 undoing a change that left the bytes is refused once someone has changed the file since', async () => {
  const c = await book([['a', 'rED', 'x']])
  await c.read()
  const done = (await c.prepare([set('a', { colour: 'Red' })])).commit()
  await book([['a', 'Green', 'theirs']])
  const theirs = readFileSync(file)
  expect(() => done.restore()).toThrow(expect.objectContaining({ code: 'changed-since' }))
  expect(readFileSync(file).equals(theirs)).toBe(true)
})
