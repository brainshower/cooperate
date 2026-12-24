// A choice of an item's own records in another case is the allowed value: read and written in the
// allowed spelling; a write that only says what the record already says leaves its file (REQ-010
// c5, T-U-030). All records are made up.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { recordsConnector } from './recordsConnector'

let item
beforeEach(() => { item = mkdtempSync(join(tmpdir(), 'record-choice-')); mkdirSync(join(item, 'records')) })
afterEach(() => rmSync(item, { recursive: true, force: true }))
const path = id => join(item, 'records', id + '.md'), disk = id => readFileSync(path(id), 'utf8')
const record = (colour, kind = 'thing') => `---\nid: a\nkind: ${kind}\ncolour:   ${colour} # typed\nname: n\ncreated: 2026-01-01T00:00:00Z\nupdated: 2026-01-01T00:00:00Z\n---\nBody`
const open = (allowed = ['Red', 'Green']) => recordsConnector(item, { thing: { fields: { colour: { type: 'choice', allowed }, name: { type: 'text' } } } }, { now: () => '2026-02-02T00:00:00Z' })
const set = (fields, more = {}) => ({ op: 'set', id: 'a', fields, ...more })
const colour = c => c.read({})[0].fields.colour

it('T-U-030 a record\'s choice reads as the allowed value, and the rules see it so; one it only repeats leaves the file', async () => {
  writeFileSync(path('a'), record('rED'))
  const c = open(), seen = []
  expect(colour(c)).toBe('Red')
  expect(c.check()).toEqual([])
  for (const given of ['Red', 'RED', ' red ']) {
    const done = await (await c.prepare([set({ colour: given })], { verify: (_after, ids, { rows }) => { seen.push([ids, rows[0].fields.colour]) } })).commit()
    expect(done.changed).toEqual(['a'])
  }
  expect(seen).toEqual(Array(3).fill([['a'], 'Red']))
  expect(disk('a')).toBe(record('rED'))
})
it('T-U-030 beside another change, a repeated choice stays as typed; a new one is written in the allowed spelling, and undone', async () => {
  writeFileSync(path('a'), record('rED'))
  const c = open()
  await c.write([set({ colour: 'Red', name: 'm' })])
  expect(disk('a')).toContain('colour: rED\nname: m\n')
  await c.write([set({ colour: 'red' }, { body: 'New' })])
  expect(disk('a')).toMatch(/colour: rED\n[\s\S]*---\nNew$/)
  const was = disk('a')
  const done = await (await c.prepare([set({ colour: ' gREEN' }), { op: 'add', id: 'b', kind: 'thing', fields: { colour: 'red' } }])).commit()
  expect(disk('a')).toContain('colour: Green\n'); expect(disk('b')).toContain('colour: Red\n')
  done.restore()
  expect(disk('a')).toBe(was)
  await c.write([set({ colour: 'green' }), set({ colour: 'RED' })])
  expect(disk('a')).toContain('colour: Red\n')
  await c.write([set({ colour: null })])
  expect(disk('a')).not.toContain('colour')
})
it('T-U-030 what a record already says, of any type, leaves the file: a name, and a key already empty', async () => {
  const text = record('').replace('name: n', 'name: "n"')
  writeFileSync(path('a'), text)
  await open().write([set({ name: 'n', colour: null })])
  expect(disk('a')).toBe(text)
})
it('T-U-030 a list, a number, an absent key and the body it repeats leave the file too; a new one of either is written', async () => {
  const text = record('Red').replace('name: n\n', 'name: n\ntags: [x,  y]\nsize: 1.50\n') + '\n'
  const kinds = { thing: { fields: { name: { type: 'text' }, colour: { type: 'choice', allowed: ['Red', 'Blue'] }, tags: { type: 'list' }, size: { type: 'number' }, gone: { type: 'text' } }, body: { type: 'markdown' } } }
  const src = () => recordsConnector(item, kinds, { now: () => '2026-02-02T00:00:00.000Z' })
  writeFileSync(path('a'), text)
  for (const step of [{ fields: { tags: ['x', 'y'], size: 1.5, gone: null } }, { fields: {}, body: 'Body\n' }, { body: 'Body\n' }, { fields: { tags: ['x', 'y'] }, body: 'Body\n' }]) {
    await src().write([{ op: 'set', id: 'a', ...step }])
    expect(disk('a')).toBe(text)
  }
  for (const [step, is] of [[{ fields: { tags: ['y', 'x'] } }, { fields: { tags: ['y', 'x'] } }], [{ body: 'New\n' }, { body: 'New\n' }], [{ body: '' }, { body: '' }], [{ fields: { name: 'n' }, body: 'Body' }, { body: 'Body' }]]) {
    writeFileSync(path('a'), text)
    await src().write([{ op: 'set', id: 'a', ...step }])
    expect(src().read()[0]).toMatchObject(is)
    expect(disk('a')).toContain('updated: 2026-02-02')
  }
})
it('T-U-030 a record a step names is kept for Undo, though its file stays the same; one no step names is not', async () => {
  writeFileSync(path('a'), record('rED')); writeFileSync(path('b'), record('Red').replace('id: a', 'id: b'))
  const kept = []
  const done = (await open().prepare([set({ colour: 'Red' })])).commit(undefined, (file, before, after) => kept.push([basename(file), before.bytes.toString(), after === before.fp]))
  expect(kept).toEqual([['a.md', record('rED'), true]])
  done.restore()
  expect(disk('a')).toBe(record('rED'))
  // Named and then removed, it is only removed.
  await open().write([set({ colour: 'Red' }), { op: 'remove', id: 'a' }])
  expect(readdirSync(join(item, 'records'))).toEqual(['b.md'])
})
it('T-U-030 a change with nothing in it is still a change, as the action asked for', async () => {
  writeFileSync(path('a'), record('Red'))
  await open().write([set({})])
  expect(disk('a')).toContain('updated: 2026-02-02')
})
it('T-U-030 where two allowed values differ only in case, the exact spelling wins', async () => {
  writeFileSync(path('a'), record('Red'))
  const c = open(['red', 'Red'])
  expect(colour(c)).toBe('Red')
  await c.write([set({ colour: 'red' })])
  expect(colour(c)).toBe('red')
  expect(disk('a')).toContain('colour: red\n')
})
it('T-U-030 only a declared choice\'s text is matched', async () => {
  writeFileSync(path('a'), record('7'))
  const c = open(['7'])
  expect(colour(c)).toBe(7)
  expect(c.check().map(p => p.field)).toEqual(['colour'])
  for (const given of [{ colour: 'Blue' }, { colour: 8 }, { colour: ['7'] }]) await expect(c.write([set(given)])).rejects.toMatchObject({ code: 'contract' })
  writeFileSync(path('a'), record('rED', 'gone'))
  expect(colour(open())).toBe('rED')
  expect(open().check()).toHaveLength(1)
  writeFileSync(path('a'), record('rED'))
  expect(recordsConnector(item, { thing: { fields: { colour: { type: 'text', allowed: ['Red'] }, name: { type: 'text' } } } }).read({})[0].fields.colour).toBe('rED')
})

it('T-U-035 a problem a record already has stops no change to another field; a new bad value, and a new problem, are refused', async () => {
  const kinds = { thing: { fields: { colour: { type: 'choice', allowed: ['Red'] }, due: { type: 'date' }, need: { type: 'text', required: true }, name: { type: 'text' } } } }
  writeFileSync(path('a'), '---\nid: a\nkind: thing\ncolour: blue\ndue: soon\nextra: x\nname: n\ncreated: 2026-01-01T00:00:00Z\n---\nBody')
  const c = recordsConnector(item, kinds, { now: () => '2026-02-02T00:00:00Z' })
  expect(c.check().map(p => p.field)).toEqual(['colour', 'due', 'need', 'extra'])
  await c.write([set({ name: 'm' }, { body: 'New' })])
  expect(disk('a')).toContain('name: m\n'); expect(disk('a')).toContain('due: soon\n')
  const was = disk('a')
  for (const fields of [{ due: 'later' }, { colour: 'green' }, { name: 5 }, { other: 'y' }]) {
    await expect(c.write([set(fields)])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'a', field: Object.keys(fields)[0] }] })
    expect(disk('a')).toBe(was)
  }
  await expect(c.write([{ op: 'remove', id: 'a' }, { op: 'add', id: 'b', kind: 'thing', fields: { due: 'soon', need: 'x' } }])).rejects.toMatchObject({ code: 'contract' })
  await c.write([set({ due: '2026-03-01', colour: 'red', need: 'x', extra: null })])
  expect(c.check()).toEqual([])
})
