// What a note's frontmatter holds and what it can't, beyond one value on one line. All data is made up.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { markdownFolder } from './markdownFolder'
import { updateMarkdown } from './markdownText'

let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'held-values-')) })
afterEach(() => rmSync(folder, { recursive: true, force: true }))
const contract = { identifier: 'id', body: 'text', fields: { id: { type: 'text' }, name: { type: 'text' }, tags: { type: 'list' }, n: { type: 'number' }, ns: { type: 'list', of: 'number' } } }

it.each([
  ['a list', '---\nid: a\ntags:\n  - x\n  - y\nname: b\n---\nB', 'tags', '---\nid: a\nname: b\n---\nB'],
  ['a list with its key\'s indent', '---\nid: a\ntags:\n- x\n- y\nname: b # kept\n---\nB', 'tags', '---\nid: a\nname: b # kept\n---\nB'],
  ['a list, the last key', '---\nid: a\ntags:\n  - x\n---\nB', 'tags', '---\nid: a\n---\nB'],
  ['a list with CRLF', '---\r\nid: a\r\ntags:\r\n  - x\r\nname: b\r\n---\r\nB', 'tags', '---\r\nid: a\r\nname: b\r\n---\r\nB'],
  ['text over several lines', '---\nid: a\nname: |\n  one\n  two\ntags: [x]\n---\nB', 'name', '---\nid: a\ntags: [x]\n---\nB'],
  ['one line', '---\nid: a\nname: b\ntags: [x]\n---\nB', 'name', '---\nid: a\ntags: [x]\n---\nB'],
])('T-U-166 clearing %s takes its own lines and no other', (_, text, key, expected) => {
  expect(updateMarkdown(text, { [key]: null }, undefined)).toBe(expected)
})

it.each([
  ['n', NaN], ['n', Infinity], ['ns', [1, -Infinity]], ['name', 'a\uD800b'], ['tags', ['fine', '\uDC00']], ['text', 'half \uD83D'],
])('T-U-166 %s given %j can\'t be held: an add and a change are refused, nothing written', async (field, value) => {
  const path = join(folder, 'a.md'), text = '---\nid: a\n---\nB'
  writeFileSync(path, text)
  const c = markdownFolder(folder, contract)
  for (const step of [{ op: 'set', id: 'a', fields: { [field]: value } }, { op: 'add', fields: { id: 'b', [field]: value } }])
    await expect(c.write([step])).rejects.toMatchObject({ code: 'invalid-value', message: englishT('engines:markdown.cantHold', { field }), details: { field } })
  expect(readFileSync(path, 'utf8')).toBe(text)
  expect(c.read()).toHaveLength(1)
})

it('T-U-166 a zero is written without a sign, alone and in a list', async () => {
  writeFileSync(join(folder, 'a.md'), '---\nid: a\n---\nB')
  const c = markdownFolder(folder, contract)
  await c.write([{ op: 'set', id: 'a', fields: { n: -0, ns: [-0, 1], text: 'B' } }])
  expect(readFileSync(join(folder, 'a.md'), 'utf8')).toBe('---\nid: a\nn: 0\nns: [0, 1]\n---\nB')
})

it.each([
  [123456789012345680000, '123456789012345680000.0'], [9007199254740991, '9007199254740991'], [2 ** 53, '9007199254740992.0'], [1e21, '1e+21'], [-0.5, '-0.5'],
])('T-U-166 TOML holds %d as %s, and YAML as its digits', (value, held) => {
  expect(updateMarkdown('+++\nid = "a"\n+++\nB', { n: value }, undefined)).toBe('+++\nn = ' + held + '\nid = "a"\n+++\nB')
  expect(updateMarkdown('---\nid: a\n---\nB', { n: value }, undefined)).toBe('---\nid: a\nn: ' + held.replace(/\.0$/, '') + '\n---\nB')
})
it('T-U-166 TOML holds a delete character as its code', () => {
  expect(updateMarkdown('+++\nid = "a"\n+++\n', { name: 'x\x7fy\x7f', tags: ['\x7f'] }, undefined)).toBe('+++\ntags = ["\\u007f"]\nname = "x\\u007fy\\u007f"\nid = "a"\n+++\n')
  expect(updateMarkdown('---\nid: a\n---\n', { name: 'x\x7f' }, undefined)).toBe('---\nid: a\nname: "x\x7f"\n---\n')
})

const note = (header: string) => '---\n' + header + '---\nB'
it.each([
  ['a list replaced from its first item, its quoted items holding hashes', 'x:\n  - "C# notes"\n  - \'it\'\'s #1\'\n  - plain\ny: 1\n', ['new', 'plain'], 'x:\n  - new\n  - plain\ny: 1\n'],
  ['two quoted items with hashes, wide after the dash', 'x:\n-   "a \\" # b"\n-  \'c # d\'\ny: 1\n', ['z'], 'x:\n- z\ny: 1\n'],
  ['a list whose item runs over two lines, one with a dash', 'x:\n  - one\n    two - three\n  - four\ny: 1\n', ['one two - three', 'five'], 'x:\n  - one\n    two - three\n  - five\ny: 1\n'],
  ['a block list emptied', 'x:\n  - a\ny: 1\n', [], 'x:\n  []\ny: 1\n'],
  ['a block list made text', 'x:\n  - a\ny: 1\n', 'word', 'x:\n  word\ny: 1\n'],
  ['a flow list on a line of its own', 'x:\n  [old]\ny: 1\n', ['a', 'b'], 'x:\n  [a, b]\ny: 1\n'],
  ['a flow list on a line of its own, with a dash in it', 'x:\n  [a - b]\ny: 1\n', ['c'], 'x:\n  [c]\ny: 1\n'],
  ['text on a line of its own made a list', 'x:\n  old\ny: 1\n', ['a'], 'x:\n  [a]\ny: 1\n'],
  ['a list under an explicit key', '? x\n: - a\n  - b\ny: 1\n', ['a', 'c'], '? x\n: [a, c]\ny: 1\n'],
  ['a plain date made a word that reads as yes or no', 'x: 2026-10-02\n', 'no', 'x: "no"\n'],
  ['a plain date made a list of one date', 'x: 2026-10-02\n', ['2026-11-01'], 'x: ["2026-11-01"]\n'],
  ['a plain date made digits that only end as one', 'x: 2026-10-02\n', '12026-11-01', 'x: "12026-11-01"\n'],
  ['a plain date made text that only starts as one', 'x: 2026-10-02\n', '2026-11-01: x', 'x: "2026-11-01: x"\n'],
  ['text made a date', 'x: later\n', '2026-11-01', 'x: "2026-11-01"\n'],
  ['text ending as a date made a date', 'x: 12026-10-02\n', '2026-11-01', 'x: "2026-11-01"\n'],
  ['text starting as a date made a date', 'x: 2026-10-02 or so\n', '2026-11-01', 'x: "2026-11-01"\n'],
])('T-U-166 changes %s in the layout the note has', (_, header, value, expected) => {
  expect(updateMarkdown(note(header), { x: value }, undefined)).toBe(note(expected))
})
it('T-U-166 refuses to replace an item whose plain text has a comment after it', () => {
  expect(() => updateMarkdown(note('x:\n  - y - "a # b"\n'), { x: ['z'] }, undefined)).toThrow(englishT('engines:markdown.frontmatter.cantChange', { field: 'x' }))
})

it.each([
  ['{x: 1 , y: 2, z: 3}\n', 'x', '{y: 2, z: 3}\n'],
  ['{x: 1,y: 2}\n', 'x', '{y: 2}\n'],
  ['{x: 1,y: 2}\n', 'y', '{x: 1}\n'],
  ['{x: 1, y: 2} # a, b\n', 'y', '{x: 1} # a, b\n'],
  ['{x: 1,y: 2,  z: 3}\n', 'z', '{x: 1,y: 2}\n'],
  ['{x: 1 }\n', 'x', '{ }\n'],
])('T-U-166 clears a pair of %j with one comma beside it', (header, key, expected) => {
  expect(updateMarkdown(note(header), { [key]: null }, undefined)).toBe(note(expected))
})
it.each(['&k x: 1\ny: 2\n', '{&k x: 1, y: 2}\n', '{x: 1 # kept\n}\n'])('T-U-166 refuses to clear x of %j, which would move or drop something else', header => {
  let refused: unknown
  try { updateMarkdown(note(header), { x: null }, undefined) } catch (error) { refused = error }
  expect(refused).toMatchObject({ code: 'contract', message: englishT('engines:markdown.frontmatter.cantRemove', { field: 'x' }) })
})

it('T-U-166 frontmatter that can\'t be read says what is wrong with it', () => {
  const problem = (text: string) => { try { updateMarkdown(text, { x: 1 }, undefined) } catch (error) { return (error as Error).message } }
  const said = englishT('engines:markdown.frontmatter.unreadable', { detail: '' })
  expect(problem('---\nx: 1\nx: 2\n---\n')).toMatch(/unique/)
  expect(problem('+++\nx = \n+++\n')).toMatch(/TOML/)
  for (const text of ['---\nx: 1\nx: 2\n---\n', '+++\nx = \n+++\n']) expect(problem(text)).not.toBe(said)
})

