// A choice in another case is the allowed value: read and written in the allowed spelling; a write
// that only says what the record already says leaves its bytes (REQ-010 c5, T-U-030). Made-up data.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { jsonConnector } from './recordsFile'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'records-choice-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
function open(format, text, allowed = ['Red', 'Green', '7']) {
  const path = join(dir, 'things.' + format); writeFileSync(path, text)
  const c = jsonConnector(path, { format, identifier: 'id', fields: { id: { type: 'text' }, colour: { type: 'choice', allowed, path: 'at.colour' }, note: { type: 'text' } } })
  return { c, disk: () => readFileSync(path, 'utf8'), read: () => c.read().map(row => row.fields.colour) }
}
const set = (id, fields) => ({ op: 'set', id, fields })

it.each([
  ['json', colour => `[{"id":"a","at":{"colour":${JSON.stringify(colour)}}},{"id":"b","note":"y"}]`, '[{"id":"a","at":{"colour":" rED "}},{"id":"b","note":"y","at":{"colour":"Green"}},{"id":"c","at":{"colour":"Red"}}]'],
  ['yaml', colour => `- id: a\n  at:\n    colour: "${colour}" # typed\n- id: b\n  note: y\n`, '- id: a\n  at:\n    colour: " rED " # typed\n- id: b\n  note: y\n  at:\n    colour: Green\n- id: c\n  at:\n    colour: Red\n'],
])('T-U-030 %s: a new choice is written in the allowed spelling; one that only says what the record says is left as typed', async (format, text, after) => {
  const { c, disk, read } = open(format, text(' rED '))
  expect(read()).toEqual(['Red', null])
  for (const colour of ['Red', 'RED', 'red ']) await c.write([set('a', { colour })])
  expect(disk()).toBe(text(' rED '))
  const done = await (await c.prepare([set('a', { colour: 'Red' }), set('b', { colour: ' green' }), { op: 'add', fields: { id: 'c', colour: 'RED' } }])).commit()
  expect(disk()).toBe(after)
  expect(c.check()).toEqual([])
  done.restore()
  expect(disk()).toBe(text(' rED '))
  await c.write([set('a', { colour: 'GREEN' })])
  expect(disk()).toBe(text('Green'))
  await c.write([set('a', { colour: 'red' }), set('a', { colour: 'green' })])
  expect(disk()).toBe(text('Green'))
})
it('T-U-030 where two allowed values differ only in case, the exact spelling wins; a number is no choice', async () => {
  const { c, disk, read } = open('json', '[{"id":"a","at":{"colour":"Red"}},{"id":"b","at":{"colour":"red"}},{"id":"c","at":{"colour":7}}]', ['red', 'Red', '7'])
  expect(read()).toEqual(['Red', 'red', 7])
  await c.write([set('a', { colour: 'red' }), set('b', { colour: 'Red' }), set('c', { colour: '7' })])
  expect(disk()).toBe('[{"id":"a","at":{"colour":"red"}},{"id":"b","at":{"colour":"Red"}},{"id":"c","at":{"colour":"7"}}]')
  for (const colour of ['Blue', 7]) await expect(c.write([set('a', { colour })])).rejects.toMatchObject({ code: 'contract' })
})
