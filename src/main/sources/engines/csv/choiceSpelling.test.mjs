// A choice in another case is the allowed value: read and written in the allowed spelling; a write
// that only says what the cell already says leaves its bytes (REQ-010 c5, T-U-030). Made-up data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { csvConnector } from './csvConnector'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'csv-choice-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
function open(text, allowed = ['Red', 'Green', '=x']) {
  const path = join(dir, 'list.csv'); writeFileSync(path, text)
  const c = csvConnector(path, { format: 'csv', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, colour: { column: 'Colour', type: 'choice', allowed }, note: { column: 'Note', type: 'text' } } })
  return { c, disk: () => readFileSync(path, 'utf8'), read: () => c.read().map(row => row.fields.colour) }
}
const set = (id, fields) => ({ op: 'set', id, fields })

it('T-U-030 a new choice is written in the allowed spelling, in a change and an add, and undone', async () => {
  const text = 'ID,Colour,Note\na, rED ,"x"\nb,,y\n'
  const { c, disk, read } = open(text)
  expect(read()).toEqual(['Red', null])
  const done = await (await c.prepare([set('b', { colour: ' green' }), { op: 'add', fields: { id: 'c', colour: 'RED' } }])).commit()
  expect(disk()).toBe('ID,Colour,Note\na, rED ,"x"\nb,Green,y\nc,Red,\n')
  expect(c.check()).toEqual([])
  done.restore()
  expect(disk()).toBe(text)
})
it('T-U-030 a choice that only says what its cell says is left as typed, beside another change and alone', async () => {
  const { c, disk } = open('ID,Colour,Note\na, rED ,"x"\nb,"green"\nc,\'=X,\n')
  for (const colour of ['Red', 'RED', ' red ']) expect(await c.write([set('a', { colour })])).toEqual({ changed: ['a'] })
  // A row shorter than the header isn't filled out either.
  await c.write([set('b', { colour: 'Green' }), set('c', { colour: '=x' })])
  expect(disk()).toBe('ID,Colour,Note\na, rED ,"x"\nb,"green"\nc,\'=X,\n')
  await c.write([set('a', { colour: 'Red', note: 'z' })])
  expect(disk()).toBe('ID,Colour,Note\na, rED ,"z"\nb,"green"\nc,\'=X,\n')
  await c.write([set('a', { colour: 'Green' }), set('a', { colour: 'red' })])
  expect(disk()).toBe('ID,Colour,Note\na,Red,"z"\nb,"green"\nc,\'=X,\n')
})
it('T-U-030 where two allowed values differ only in case, the exact spelling wins', async () => {
  const { c, disk, read } = open('ID,Colour,Note\na,Red,\nb,red,\n', ['red', 'Red'])
  expect(read()).toEqual(['Red', 'red'])
  await c.write([set('a', { colour: 'red' }), set('b', { colour: 'Red' })])
  expect(disk()).toBe('ID,Colour,Note\na,red,\nb,Red,\n')
})
it('T-U-030 text that is no choice is refused as before', async () => {
  const { c } = open('ID,Colour,Note\na,Red,\n')
  for (const colour of ['Blue', 7, true]) await expect(c.write([set('a', { colour })])).rejects.toMatchObject({ code: 'contract' })
})
