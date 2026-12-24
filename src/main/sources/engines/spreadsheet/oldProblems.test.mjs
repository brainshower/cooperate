// A value with a problem already in a sheet never blocks a change to another field, and never lets a
// new value with a problem of its own in, wherever its row moves (REQ-012 c4, T-U-035). Made up.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import XlsxPopulate from 'xlsx-populate'
import { spreadsheetConnector } from './spreadsheetConnector'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sheet-old-problems-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const fields = { id: { column: 'ID', type: 'text' }, n: { column: 'N', type: 'number', min: 0 }, yes: { column: 'Yes', type: 'yesno' }, c: { column: 'C', type: 'choice', allowed: ['Red', 'Blue'] }, mail: { column: 'Mail', type: 'text', format: 'email' }, day: { column: 'Day', type: 'date' } }
async function open() {
  const wb = await XlsxPopulate.fromBlankAsync(), sheet = wb.sheet(0).name('S')
  const rows = [['ID', 'N', 'Yes', 'C', 'Mail', 'Day'], ['z', 1, true, 'Red', 'z@x.yz', null], ['a', 'abc', 'maybe', 'Green', 'bad', 'later'], ['b', 2, false, 'Blue', 'b@x.yz', null]]
  rows.forEach((row, y) => row.forEach((v, x) => { if (v !== null) sheet.cell(y + 1, x + 1).value(v) }))
  const path = join(dir, 'a.xlsx')
  await wb.toFileAsync(path)
  const c = spreadsheetConnector(path, { sheet: 'S', headerRow: 1, identifier: 'id', fields })
  await c.read()
  return { c, path, row: async id => (await c.read()).find(r => r.id === id)?.fields }
}
it.each([['n', 'xyz'], ['n', -9], ['yes', 'perhaps'], ['c', 'Purple'], ['mail', 'nope']])('T-U-035 a new bad %s (%j) is refused where the old one was bad too', async (field, value) => {
  const { c, path } = await open(), was = readFileSync(path)
  await expect(c.write([{ op: 'set', id: 'a', fields: { [field]: value } }])).rejects.toMatchObject({ code: 'contract', details: [{ row: 3, field }] })
  // Where the row moves up in the same write, too.
  await expect(c.write([{ op: 'set', id: 'a', fields: { [field]: value } }, { op: 'remove', id: 'z' }])).rejects.toMatchObject({ code: 'contract', details: [{ row: 2, field }] })
  expect(readFileSync(path).equals(was)).toBe(true)
})
it('T-U-035 the same bad values left alone, moved up or written again block nothing, and each can be fixed on its own', async () => {
  const { c, row } = await open(), bad = { n: 'abc', yes: 'maybe', c: 'Green', mail: 'bad' }
  await c.write([{ op: 'set', id: 'a', fields: { ...bad } }, { op: 'remove', id: 'z' }])
  expect(await row('a')).toMatchObject(bad)
  await c.write([{ op: 'set', id: 'a', fields: { c: 'Red' } }, { op: 'add', fields: { id: 'd', n: 4 } }])
  expect(await row('a')).toMatchObject({ ...bad, c: 'Red' })
})
