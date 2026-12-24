// A value with a problem already in the file never blocks a change to another field, and never lets a
// new value with a problem of its own in (REQ-012 c4, T-U-035). Then: the last record taken out of a
// file with empty lines and no final newline. All data is made up.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { csvConnector } from './csvConnector'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'csv-old-problems-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const fields = { id: { column: 'ID', type: 'text' }, n: { column: 'N', type: 'number', min: 0 }, yes: { column: 'Yes', type: 'yesno' }, c: { column: 'C', type: 'choice', allowed: ['Red', 'Blue'] }, mail: { column: 'Mail', type: 'text', format: 'email' }, day: { column: 'Day', type: 'date' }, note: { column: 'Note', type: 'text', required: true } }
function open(text, over = fields) {
  const path = join(dir, 'list.csv'); writeFileSync(path, text)
  const c = csvConnector(path, { format: 'csv', identifier: 'id', fields: over })
  c.read()
  return { c, disk: () => readFileSync(path, 'utf8') }
}
const HEAD = 'ID,N,Yes,C,Mail,Day,Note\n', BAD = HEAD + 'a,abc,maybe,Green,bad,later,\nb,1,yes,Red,b@x.yz,2026-01-01,y\n'

it.each([['n', 'xyz'], ['n', -9], ['yes', 'perhaps'], ['c', 'Purple'], ['mail', 'nope'], ['day', 'soon']])('T-U-035 a new bad %s (%j) is refused where the old one was bad too', async (field, value) => {
  const { c, disk } = open(BAD)
  await expect(c.write([{ op: 'set', id: 'a', fields: { [field]: value } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'a', row: 2, field }] })
  expect(disk()).toBe(BAD)
  expect(readdirSync(dir)).toEqual(['list.csv'])
})
it('T-U-035 the same bad values written again, or left alone, block nothing, and each can be fixed on its own', async () => {
  const { c, disk } = open(BAD)
  await c.write([{ op: 'set', id: 'a', fields: { n: 'abc', yes: 'maybe', c: 'Green', mail: 'bad', day: 'later', note: '' } }])
  expect(disk()).toBe(BAD)
  for (const [field, value, text] of [['n', 5, 'a,5,maybe'], ['yes', true, 'a,5,yes'], ['note', 'x', 'later,x']]) {
    await c.write([{ op: 'set', id: 'a', fields: { [field]: value } }])
    expect(disk()).toContain(text)
  }
  // Below the minimum stays a number: the same one is no new problem, another is.
  const low = open(HEAD + 'a,-5,yes,Red,a@x.yz,2026-01-01,x\n')
  await low.c.write([{ op: 'set', id: 'a', fields: { n: -5, note: 'z' } }])
  await expect(low.c.write([{ op: 'set', id: 'a', fields: { n: -6 } }])).rejects.toMatchObject({ code: 'contract' })
})
it('T-U-035 an old problem on a short row, whose cell isn\'t there, blocks nothing either', async () => {
  const { c, disk } = open('ID,Note,N\na\n', { id: fields.id, n: { ...fields.n, required: true }, note: { column: 'Note', type: 'text' } })
  await c.write([{ op: 'set', id: 'a', fields: { note: 'x' } }])
  expect(disk()).toBe('ID,Note,N\na,x,\n')
})

it.each([
  ['one empty line', 'ID,Note\na,x\n\nb,y', 'ID,Note\na,x'],
  ['two, with CRLF', 'ID,Note\r\na,x\r\n\r\n\r\nb,y', 'ID,Note\r\na,x'],
  ['none', 'ID,Note\na,x\nb,y', 'ID,Note\na,x'],
  ['a line of delimiters, which stays', 'ID,Note\na,x\n\n,\nb,y', 'ID,Note\na,x\n\n,'],
  ['every record', 'ID,Note\n\nb,y', 'ID,Note'],
  ['one, in a file with a final newline, which keeps it', 'ID,Note\na,x\n\nb,y\n', 'ID,Note\na,x\n\n'],
])('T-U-044 the last record goes with the empty lines above it when the file has no final newline: %s', async (_name, text, after) => {
  const { c, disk } = open(text, { id: fields.id, note: { column: 'Note', type: 'text' } })
  const done = (await c.prepare([{ op: 'remove', id: 'b' }])).commit()
  expect(disk()).toBe(after)
  done.restore()
  expect(disk()).toBe(text)
})
it('T-U-044 the same with a record put in after it', async () => {
  const { c, disk } = open('ID,Note\na,x\n\nb,y', { id: fields.id, note: { column: 'Note', type: 'text' } })
  await c.write([{ op: 'remove', id: 'b' }, { op: 'add', fields: { id: 'c', note: 'z' } }])
  expect(disk()).toBe('ID,Note\na,x\nc,z')
})
