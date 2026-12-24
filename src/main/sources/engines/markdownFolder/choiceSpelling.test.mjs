// A choice in another case is the allowed value: read and written in the allowed spelling; a write
// that only says what the note already says leaves its bytes (REQ-010 c5, T-U-030). Made-up notes.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { markdownFolder } from './markdownFolder'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'markdown-choice-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const yaml = colour => `---\ntitle: a\nshade:   ${colour}   # typed\n---\nBody\n`
const toml = colour => `+++\ntitle = "b"\nshade =   "${colour}" # typed\n+++\nBody\n`
function open(allowed = ['Red', 'Green'], over = {}) {
  const c = markdownFolder(dir, { identifier: 'title', fields: { title: { type: 'text' }, colour: { key: 'shade', type: 'choice', allowed }, note: { type: 'text' }, size: { type: 'text', allowed: ['Big'] } }, body: 'text', ...over })
  return { c, read: async () => (await c.read()).map(row => row.fields.colour) }
}
const write = (name, text) => writeFileSync(join(dir, name + '.md'), text), disk = name => readFileSync(join(dir, name + '.md'), 'utf8')
const set = (id, fields) => ({ op: 'set', id, fields })

it('T-U-030 a note\'s choice reads as the allowed value, in YAML and TOML; one it only repeats is left as typed', async () => {
  write('a', yaml('rED')); write('b', toml(' GREEN'))
  const { c, read } = open()
  expect(await read()).toEqual(['Red', 'Green'])
  expect(await c.check()).toEqual([])
  for (const colour of ['Red', 'RED', ' red ']) expect(await c.write([set('a', { colour })])).toMatchObject({ changed: ['a'] })
  await c.write([set('b', { colour: 'Green' })])
  expect(disk('a')).toBe(yaml('rED')); expect(disk('b')).toBe(toml(' GREEN'))
  // Beside another change, it still stays as typed.
  await c.write([set('a', { colour: 'Red', text: 'New\n' })])
  expect(disk('a')).toBe(yaml('rED').replace('Body', 'New'))
})
it('T-U-030 a note a step names is kept for Undo, though its bytes stay the same; a note no step names is not', async () => {
  write('a', yaml('rED')); write('b', toml('Green'))
  const { c, read } = open(), kept = []
  await read()
  const done = (await c.prepare([set('a', { colour: 'Red' })])).commit(undefined, (path, before, after) => kept.push([basename(path), before.bytes.toString(), after === before.fp]))
  expect(kept).toEqual([['a.md', yaml('rED'), true]])
  done.restore()
  expect(disk('a')).toBe(yaml('rED'))
  expect(readdirSync(dir).sort()).toEqual(['a.md', 'b.md'])
})
it('T-U-030 a new choice is written in the allowed spelling, changed to and added, and undone', async () => {
  write('a', yaml('Red')); write('b', toml('Red'))
  const { c, read } = open()
  await read()
  const done = await (await c.prepare([set('a', { colour: 'GREEN' }), set('b', { colour: ' green' }), { op: 'add', fields: { title: 'c', colour: 'red' } }])).commit()
  expect(await read()).toEqual(['Green', 'Green', 'Red'])
  expect(disk('a')).toBe(yaml('Green')); expect(disk('b')).toBe(toml('Green')); expect(disk('c')).toContain('shade: Red\n')
  await done.restore()
  expect(disk('a')).toBe(yaml('Red')); expect(disk('b')).toBe(toml('Red'))
  await read()
  await c.write([set('a', { colour: 'green' }), set('a', { colour: 'red' })])
  expect(disk('a')).toBe(yaml('Red'))
})
it('T-U-030 where two allowed values differ only in case, the exact spelling wins', async () => {
  write('a', yaml('Red')); write('b', toml('red'))
  const { c, read } = open(['red', 'Red'])
  expect(await read()).toEqual(['Red', 'red'])
  await c.write([set('a', { colour: 'red' }), set('b', { colour: 'Red' })])
  expect(disk('a')).toBe(yaml('red')); expect(disk('b')).toBe(toml('Red'))
})
it('T-U-030 only a choice\'s text is matched: a number, another value, and text of another type stay as they are', async () => {
  write('a', yaml('7')); write('b', toml('Blue')); write('c', yaml('Red').replace('title: a', 'title: c'))
  const { c, read } = open(['Red', '7'])
  expect(await read()).toEqual([7, 'Blue', 'Red'])
  expect((await c.check()).map(p => [p.id, p.field])).toEqual([['a', 'colour'], ['b', 'colour']])
  for (const given of [{ colour: 'Pink' }, { colour: 8 }, { size: 'big' }]) await expect(c.write([set('c', given)])).rejects.toMatchObject({ code: 'contract' })
  await expect(c.write([set('c', { shade: 'Red' })])).rejects.toMatchObject({ code: 'invalid-plan' })
  expect(disk('b')).toBe(toml('Blue'))
})
it('T-U-030 a body declared as a choice keeps its own text', async () => {
  write('a', '---\ntitle: a\n---\nred')
  const { c } = open(['Red'], { fields: { title: { type: 'text' }, text: { type: 'choice', allowed: ['Red'] } }, body: 'text' })
  expect((await c.read())[0].fields.text).toBe('red')
})
it('T-U-030 a number or text the note already holds stays as it is written, and a key already empty stays', async () => {
  write('a', '---\ntitle: a\nnote: "plain"\nshade: # none yet\n---\nBody\n')
  const { c, read } = open()
  expect(await read()).toEqual([null])
  await c.write([set('a', { note: 'plain', text: 'Body\n' })])
  expect(disk('a')).toBe('---\ntitle: a\nnote: "plain"\nshade: # none yet\n---\nBody\n')
  await c.write([set('a', { note: null, colour: null })])
  expect(disk('a')).toBe('---\ntitle: a\nshade: # none yet\n---\nBody\n')
})
