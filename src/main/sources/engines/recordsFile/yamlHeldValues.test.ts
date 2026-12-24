// Values a YAML records file can't hold as they are, and text it holds quoted. All data is made up.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { jsonConnector } from './recordsFile'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'held-values-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const fields = { id: { type: 'text' }, amount: { type: 'number' }, ns: { type: 'list', of: 'number' }, note: { type: 'text' } }
function open(format: 'yaml' | 'json', text: string) {
  const path = join(dir, 'things.' + format); writeFileSync(path, text)
  return { path, c: jsonConnector(path, { format, identifier: 'id', fields }) }
}

it.each([123456789012345680000, -123456789012345680000, 2 ** 53])('T-U-166 a whole number YAML would read back as inexact (%d) is refused, alone and in a list; JSON holds it', async value => {
  const text = '- id: a\n  amount: 1\n', { path, c } = open('yaml', text)
  for (const given of [{ amount: value }, { ns: [1, value] }]) for (const step of [{ op: 'set', id: 'a', fields: given }, { op: 'add', fields: { id: 'b', ...given } }]) {
    const at = englishT('engines:records.plan.at', { step: 1 })
    await expect(c.write([step])).rejects.toMatchObject({ code: 'invalid-value', message: englishT('engines:records.plan.inexactWhole', { at, field: Object.keys(given)[0] }) })
  }
  expect(readFileSync(path, 'utf8')).toBe(text)
  const json = open('json', '[{"id":"a"}]')
  await json.c.write([{ op: 'set', id: 'a', fields: { amount: value, ns: [value] } }])
  expect(JSON.parse(readFileSync(json.path, 'utf8'))).toEqual([{ id: 'a', amount: value, ns: [value] }])
})
it('T-U-166 the largest exact whole number, a larger power of ten and a fraction are held', async () => {
  const { path, c } = open('yaml', '- id: a\n')
  await c.write([{ op: 'set', id: 'a', fields: { amount: 9007199254740991, ns: [1e21, 0.5] } }])
  expect(readFileSync(path, 'utf8')).toBe('- id: a\n  amount: 9007199254740991\n  ns:\n    - 1e+21\n    - 0.5\n')
  expect(c.read()[0].fields).toMatchObject({ amount: 9007199254740991, ns: [1e21, 0.5] })
})

it.each(['one\n\n', '\n', '\n\n\n', 'a\n\nb\n\n'])('T-U-166 text ending in blank lines (%j) is written quoted: added, set over plain text and over a block', async note => {
  const { path, c } = open('yaml', '- id: a\n  note: x\n- id: b\n  note: |\n    two\n    lines\n')
  await c.write([{ op: 'set', id: 'a', fields: { note } }, { op: 'set', id: 'b', fields: { note } }, { op: 'add', fields: { id: 'c', note } }])
  expect(c.read().map(r => r.fields.note)).toEqual([note, note, note])
  const held = JSON.stringify(note)
  expect(readFileSync(path, 'utf8')).toBe(['a', 'b', 'c'].map(id => `- id: ${id}\n  note: ${held}\n`).join(''))
})
it('T-U-166 text ending in one line break stays a block', async () => {
  const { path, c } = open('yaml', '- id: a\n')
  await c.write([{ op: 'add', fields: { id: 'b', note: 'one\ntwo\n' } }])
  expect(readFileSync(path, 'utf8')).toBe('- id: a\n- id: b\n  note: |\n    one\n    two\n')
})
it('T-U-166 text with a blank line inside it stays a block', async () => {
  const { path, c } = open('yaml', '- id: a\n')
  await c.write([{ op: 'add', fields: { id: 'b', note: 'one\n\ntwo\n' } }])
  expect(readFileSync(path, 'utf8')).toBe('- id: a\n- id: b\n  note: |\n    one\n\n    two\n')
})
it.each([
  ['beside the changed field', '- id: a\n  ratio: 1.9000000000000000001 # exact\n  note: x\n', '- id: a\n  ratio: 1.9000000000000000001 # exact\n  note: "y"\n'],
  ['in a map beside the changed field', '- id: a\n  inside: { ratio: 1.9000000000000000001 }\n  at:\n    ratio: 1.9000000000000000001\n  note: x\n', '- id: a\n  inside: { ratio: 1.9000000000000000001 }\n  at:\n    ratio: 1.9000000000000000001\n  note: "y"\n'],
])('T-U-166 a number with more digits than JavaScript holds keeps its text %s, in a changed record and in the others', async (_name, text, after) => {
  const other = text.replace('id: a', 'id: b')
  const { path, c } = open('yaml', other + text)
  const done = await (await c.prepare([{ op: 'set', id: 'a', fields: { note: 'y' } }])).commit()
  expect(readFileSync(path, 'utf8')).toBe(other + after)
  done.restore()
  expect(readFileSync(path, 'utf8')).toBe(other + text)
})
it('T-U-166 a number too long to hold is a problem in a field of any type but text, said as its type says it', () => {
  const path = join(dir, 'things.yaml'); writeFileSync(path, '- id: a\n' + ['t', 'n', 'd', 'c', 'l', 'y'].map(f => `  ${f}: 9007199254740993\n`).join(''))
  const c = jsonConnector(path, { format: 'yaml', identifier: 'id', fields: { id: { type: 'text' }, t: { type: 'text' }, n: { type: 'number' }, d: { type: 'date' }, c: { type: 'choice', allowed: ['one', '9007199254740993'] }, l: { type: 'list' }, y: { type: 'yesno' } } })
  expect(c.check().map(p => [p.field, p.problem])).toEqual([
    ['n', englishT('engines:records.inexact')], ['d', englishT('engines:shared.notADate')], ['c', englishT('engines:shared.notOneOf', { allowed: 'one, 9007199254740993' })],
    ['l', englishT('engines:records.notAList')], ['y', englishT('engines:shared.notYesNo')],
  ])
  expect(c.read()[0].fields).toEqual({ id: 'a', t: '9007199254740993', n: '9007199254740993', d: '9007199254740993', c: '9007199254740993', l: '9007199254740993', y: '9007199254740993' })
})
// A text's last lines can look like a comment or a blank line between records; they're the text's.
it.each(['a\n# x', 'a\n# x\n', '# x\n', 'a\n \n', 'a\n\t\n', ' \n', 'a long enough text to be written on several lines\n# x', 'a long enough text to be written on several lines\n \n', "it's\n#"])('T-U-166 text whose last line looks like a comment or is blank (%j) is written and read back, added and changed in every style', async note => {
  for (const style of ['x', "'x'", '"x"', '|\n    x', '>-\n    x', '|\n    x\n\n    # y']) {
    const text = `- id: a\n  note: ${style}\n\n# about c\n- id: c\n`
    const { path, c } = open('yaml', text)
    c.read()
    const done = await (await c.prepare([{ op: 'set', id: 'a', fields: { note } }, { op: 'add', fields: { id: 'b', note } }])).commit()
    expect(c.read().map(r => r.fields.note)).toEqual([note, null, note])
    expect(readFileSync(path, 'utf8')).toContain('\n\n# about c\n- id: c\n- id: b\n')
    done.restore()
    expect(readFileSync(path, 'utf8')).toBe(text)
  }
})
it.each([
  ['a block ending in a # line', '|\n    x\n    # y\n'], ['a block that keeps its blank lines', '|+\n    x\n\n\n'], ['quoted text ending in a # line', "'x\n\n    # y'\n"],
])('T-U-166 a record that ends in %s takes a new field after it, loses it, and keeps the comment below', async (_name, held) => {
  const text = `- id: a\n  note: ${held}# below\n- id: c\n`
  const { path, c } = open('yaml', text)
  for (const [given, after] of [[{ amount: 1 }, `- id: a\n  note: ${held}  amount: 1\n# below\n- id: c\n`], [{ note: null }, '- id: a\n# below\n- id: c\n'], [{ note: 'new' }, null]] as const) {
    c.read()
    const done = await (await c.prepare([{ op: 'set', id: 'a', fields: given }])).commit()
    if (after) expect(readFileSync(path, 'utf8')).toBe(after)
    else expect(readFileSync(path, 'utf8')).toMatch(/^- id: a\n {2}note: (?:\||')?[^#]*new'?\n+# below\n- id: c\n$/)
    done.restore()
    expect(readFileSync(path, 'utf8')).toBe(text)
  }
})
