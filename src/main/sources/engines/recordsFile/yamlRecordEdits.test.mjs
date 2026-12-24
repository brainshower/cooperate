// What changing a record in a block-style YAML file does to its text (Test Plan T-U-050): only the
// values the plan names are written anew, wherever they sit; comments, spacing, quoting, key order,
// anchors and line endings around them stay. Every expected file is written out by hand, and every
// change is undone byte for byte. A layout that can't be edited like that is refused and left as it
// was. All data is made up.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { jsonConnector } from './recordsFile'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yaml-record-edits-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const fields = {
  id: { type: 'text' }, name: { type: 'text' }, note: { type: 'text' }, n: { type: 'number' }, day: { type: 'date' }, flag: { type: 'yesno', values: ['yes', 'no'] },
  tags: { type: 'list', of: 'text' }, people: { type: 'list', of: 'text', path: 'people[].who' }, city: { type: 'text', path: 'addr.city' }, zip: { type: 'text', path: 'addr.zip' }, lat: { type: 'text', path: 'addr.geo.lat' },
}
const idRequired = { fields: { ...fields, id: { type: 'text', required: true } } }
const set = (id, given) => ({ op: 'set', id, fields: given })
const lines = (...all) => all.join('\n') + '\n'
function open(text, { keyed = false, ...over } = {}) {
  const path = join(dir, 'things.yaml'); writeFileSync(path, text)
  const c = jsonConnector(path, { format: 'yaml', ...(/^books:/m.test(text) && { records: 'books' }), ...(keyed ? { keyedBy: 'id' } : { identifier: 'id' }), fields, ...over })
  return { c, disk: () => readFileSync(path, 'utf8') }
}
async function changes(text, plan, after, over) {
  const { c, disk } = open(text, over)
  c.read(); c.check()
  const done = await (await c.prepare(plan)).commit()
  expect(disk()).toBe(after)
  done.restore()
  expect(disk()).toBe(text)
}
async function refuses(text, plan, error, over) {
  const { c, disk } = open(text, over)
  c.read(); c.check()
  await expect(c.prepare(plan)).rejects.toMatchObject(error)
  expect(disk()).toBe(text)
  expect(readdirSync(dir)).toEqual(['things.yaml'])
}
const cantEdit = label => ({ code: 'cant-move', message: englishT('engines:records.cantEdit', { what: englishT('engines:records.what.record', { label }), file: 'things.yaml' }) })

describe('a changed value', () => {
  it.each([
    ['an empty value is filled, and the line after it stays',
      lines('- id: a', '  day:', '  note: x'), [set('a', { day: '2026-01-01' })],
      lines('- id: a', '  day: "2026-01-01"', '  note: x')],
    ['a value that becomes several lines is written in the file\'s line endings',
      'books:\r\n  - id: a\r\n    name : one\r\n    note: x\r\n', [set('a', { name: 'a\nb' })],
      'books:\r\n  - id: a\r\n    name: a\r\n\r\n      b\r\n    note: x\r\n'],
    ['a value that was several lines is written as a pair of its own, at its own column',
      lines('-   id: a', '    name: one', '      more', '    note: x'), [set('a', { name: 'two' })],
      lines('-   id: a', '    name: two', '    note: x')],
    ['a block of text becomes one line, and one line becomes a block',
      lines('- id: a', '  note: |', '    one', '    two', '  name: "x"'), [set('a', { note: 'now', name: 'p\nq\n' })],
      lines('- id: a', '  note: |-', '    now', '  name: "p\\nq\\n"')],
    ['an empty block at the end of the file takes text, with no final line break',
      '- id: a\n  note: |', [set('a', { note: 'x' })],
      '- id: a\n  note: |-\n    x'],
    ['a list set to nothing, where nothing is written as null',
      lines('- id: a', '  tags: [x, y] # two', '  name: n'), [set('a', { tags: null })],
      lines('- id: a', '  tags: null # two', '  name: n'), { absent: 'null' }],
    ['a list whose pair has space before its colon is written as a pair of its own when it becomes nothing',
      lines('- id: a', '  tags : [x, y]', '  name : n'), [set('a', { tags: null })],
      lines('- id: a', '  tags: null', '  name : n'), { absent: 'null' }],
    ['a list on several lines, with its own indentation, beside a deeper comment',
      lines('- id: a', '  people:', '  - who: V', '  - who: M', '    part: q', '   # near flag', '  flag: yes'), [set('a', { people: ['N', 'M'] })],
      lines('- id: a', '  people:', '    - who: "N"', '    - who: M', '      part: q', '   # near flag', '  flag: yes')],
    ['a list that is not indented, followed by a blank line',
      lines('- tags:', '    - x', '', '  id: a', '- id: b'), [set('a', { tags: ['z'] })],
      lines('- tags:', '    - z', '', '  id: a', '- id: b')],
    ['a value with an anchor no one uses, set to nothing, loses the anchor with the value',
      lines('- id: a', '  city: x', '  addr:', '    city: &kept old', '    zip: z'), [set('a', { city: null })],
      lines('- id: a', '  city: x', '  addr:', '    city: null', '    zip: z'), { absent: 'null' }],
    ['a quoted word stays quoted where the file writes others plain',
      lines('- id: a', '  note: yes', '- id: b', '  note: "yes"'), [set('b', { note: 'no' })],
      lines('- id: a', '  note: yes', '- id: b', '  note: "no"')],
    ['a list whose order changes keeps a number too long for JavaScript',
      lines('- id: a', '  people:', '    - who: V', '      ref: 9007199254740993', '    - who: M'), [set('a', { people: ['M', 'V'] })],
      lines('- id: a', '  people:', '    - who: M', '    - who: V', '      ref: 9007199254740993')],
    ['a map takes the place of nothing',
      lines('- id: a', '  addr:', '  name : n'), [set('a', { zip: 'Z' })],
      lines('- id: a', '  addr:', '    zip: Z', '  name : n')],
    ['a word that stood plain as yes or no does not make a date plain',
      lines('- id: a', '  note: yes'), [set('a', { note: '2026-01-01' })],
      lines('- id: a', '  note: "2026-01-01"')],
    ['text in a date\'s place that only ends like one stays text',
      lines('%YAML 1.1', '---', 'books:', '  - id: a', '    name: 2024-05-06'), [set('a', { name: 'due 2024-01-02' })],
      lines('%YAML 1.1', '---', 'books:', '  - id: a', '    name: due 2024-01-02')],
    ['text in a date\'s place that only starts like one, or names no day, stays text; a day stays a date',
      lines('%YAML 1.1', '---', 'books:', ...['a', 'b', 'c'].flatMap(id => ['  - id: ' + id, '    name: 2024-05-06'])), [set('a', { name: '2024-01-02 or so' }), set('b', { name: '2024-02-30' }), set('c', { name: '2024-02-29' })],
      lines('%YAML 1.1', '---', 'books:', '  - id: a', '    name: "2024-01-02 or so"', '  - id: b', '    name: "2024-02-30"', '  - id: c', '    name: 2024-02-29')],
    ['a record on one line in a block list takes a new value inside its braces',
      lines('books:', '  - {id: a, name: A, n: 1}  # one line', 'end: 1'), [set('a', { name: 'B', lat: '5' })],
      lines('books:', '  - {id: a, name: B, n: 1, addr: {geo: {lat: "5"}}}  # one line', 'end: 1')],
    ['a record on one line with its anchor',
      lines('- &first {id: a, name: A}', '- id: b'), [set('a', { name: 'B' })],
      lines('- &first {id: a, name: B}', '- id: b')],
    ['a map of which nothing is left becomes an empty one',
      lines('- id: a', '  addr: # where', '    city: X', '', '  name: N'), [set('a', { city: null })],
      lines('- id: a', '  addr:', '    # where', '    {}', '', '  name: N')],
    ['a map with an explicit key is written as a pair of its own; the rest of the record stays',
      lines('- id: a', '  name : "x"', '  addr:', '    ? geo', '    :', '      lat: "1"', '  n: 1.50'), [set('a', { lat: '2', city: 'C' })],
      lines('- id: a', '  name : "x"', '  addr:', '    geo:', '      lat: "2"', '    city: C', '  n: 1.50')],
  ])('T-U-050 %s', async (_name, text, plan, after, over) => changes(text, plan, after, over))
})

describe('the comment beside a changed value', () => {
  it.each([
    ['stays when an empty value is filled', lines('- id: a', '  name: # why', '  n: 1'), { name: 'x' }, lines('- id: a', '  name: x # why', '  n: 1')],
    ['stays when a list takes the place of nothing', lines('- id: a', '  tags: null   # why', '  n: 1'), { tags: ['x'] }, lines('- id: a', '  tags:', '    # why', '    - x', '  n: 1')],
    ['stays when nothing takes the place of a block of text', lines('- id: a', '  note: | # why', '    one', '  n: 1'), { note: null }, lines('- id: a', '  note: null # why', '  n: 1')],
    ['stays when nothing takes the place of folded text', lines('- id: a', '  note: >- # why', '    one', '  n: 1'), { note: null }, lines('- id: a', '  note: null # why', '  n: 1')],
    ['stays when nothing takes the place of a list', lines('- id: a', '  tags: # why', '    - x', '  n: 1'), { tags: null }, lines('- id: a', '  tags:', '    # why', '    null', '  n: 1')],
    ['stays when a date of YAML\'s own takes text', lines('%YAML 1.1', '---', 'books:', '  - id: a', '    name: 2024-05-06 # why'), { name: 'soon' }, lines('%YAML 1.1', '---', 'books:', '  - id: a', '    name: soon # why')],
    ['stays, and the comment on the next line stays there, when one line becomes several', lines('- id: a', '  name: x # why', '   # next', '  n: 1'), { name: 'p\nq\n' }, lines('- id: a', '  name: | # why', '    p', '    q', '   # next', '  n: 1')],
    ['on the next line is not put beside the value', lines('- id: a', '  name:', '    # next', '  n: 1'), { name: 'x' }, lines('- id: a', '  name: x', '    # next', '  n: 1')],
    ['on the next line is not put beside the value when several lines take its place', lines('- id: a', '  note: x', '    # next', '  n: 1'), { note: 'p\n\nq' }, lines('- id: a', '  note: p', '', '', '    q', '    # next', '  n: 1')],
    ['at the edge after a list is not put beside what takes its place', lines('- id: a', '  people:', '    - who: V', '  # next', '  n: 1'), { people: null }, lines('- id: a', '  people: null', '  # next', '  n: 1')],
  ])('T-U-050 %s', async (_name, text, given, after) => changes(text, [set('a', given)], after, { absent: 'null' }))
})

describe('a field taken out', () => {
  it.each([
    ['the first, beside the dash: the next takes its place',
      lines('books:', '  - flag: yes', '    day: 2024-01-01 # d', '    id: a', '    note: >-', '      x'), [set('a', { flag: null })],
      lines('books:', '  - day: 2024-01-01 # d', '    id: a', '    note: >-', '      x')],
    ['the first two, beside a dash with more than one space',
      lines('-   flag: yes', '    note: x # goes', '    id:   a', '    name: n'), [set('a', { flag: null, note: null })],
      lines('-   id:   a', '    name: n')],
    ['the first two, under a dash of its own: the comment inside the record and the next one\'s stay',
      lines('# top', '-', '  # about name', '  name: 42', '  # about day', '  day:', '# at the edge', '  # about id', '  id: a', '- id: b'), [set('a', { name: null, day: null, zip: 'Z' })],
      lines('# top', '-', '  # about name', '# at the edge', '  # about id', '  id: a', '  addr:', '    zip: Z', '- id: b')],
    ['one in the middle: the comments above it go, a blank line and a comment further in stay',
      lines('- id: a', '  flag: yes', '', '      # further in', '  # about note', ' # about note too', '  note: x', '  # about n', '  n:   0x1F'), [set('a', { note: null, n: 7 })],
      lines('- id: a', '  flag: yes', '', '      # further in', '  # about n', '  n:   0x7')],
    ['two apart, and one between them changed',
      lines('- id: a', '  note: x', '  name: one   # keep', '  # n', '  n: 1', '  day: 2024-01-01'), [set('a', { note: null, n: null, name: 'two' })],
      lines('- id: a', '  name: two   # keep', '  day: 2024-01-01')],
    ['the last: its comments go, and what follows the record stays',
      lines('- addr:', '    city: plain # inline', '  id: a', '  # about flag', '  flag: yes', '', '# next', '- id: b'), [set('a', { flag: null })],
      lines('- addr:', '    city: plain # inline', '  id: a', '', '# next', '- id: b')],
    ['the last two, and new ones put there, in a file with CRLF endings',
      'books:\r\n- id: a\r\n   # in\r\n  n: 2.50\r\n  x: 42\r\n  name: goes\r\n  note: plain # goes\r\n  # t\r\nend: 1\r\n', [set('a', { city: 'C', name: null, note: null })],
      'books:\r\n- id: a\r\n   # in\r\n  n: 2.50\r\n  x: 42\r\n  addr:\r\n    city: C\r\n  # t\r\nend: 1\r\n'],
    ['the first of a record held under its key',
      lines('books:', '  "a": # k', '    "flag": yes', '    tags: &t [a, b]', '    x : yes', '  b: {name: B}', 'end: 1'), [set('a', { flag: null })],
      lines('books:', '  "a": # k', '    tags: &t [a, b]', '    x : yes', '  b: {name: B}', 'end: 1'), { keyed: true }],
  ])('T-U-050 %s', async (_name, text, plan, after, over) => changes(text, plan, after, over))

  it('T-U-050 the first beside the dash, with a comment above the one that would take its place, is refused', async () => {
    await refuses(lines('- people:', '  - who: V', '  # about day', '  day: 2024-01-01', '  id: a'), [set('a', { people: null })], cantEdit('a'))
    await refuses(lines('- name: x', '  note: y', '  # about the id', '  id: a'), [set('a', { name: null, note: null })], cantEdit('a'))
  })
  it('T-U-050 every field of a record held under its key, with another put there, is refused', async () => {
    const text = lines('books:', '  a:', '    name: A', '  b:', '    name: B')
    await refuses(text, [set('a', { name: null, note: 'x' })], cantEdit('a'), { keyed: true })
    await refuses(text, [set('a', { name: null, note: 'x', id: 'z' })], cantEdit('a'), { keyed: true })
  })
})

describe('a field put in', () => {
  it.each([
    ['in the last map and in the record, each at its own column',
      lines('books:', '  - id: a', '    addr:', '      city: C # inline', '  - id: b'), [set('a', { zip: 'Z', people: ['V'] })],
      lines('books:', '  - id: a', '    addr:', '      city: C # inline', '      zip: Z', '    people:', '      - who: V', '  - id: b')],
    ['after a map in its tag, at the end of a file with no final line break',
      'books:\n  - id: a\n    x: !!seq [p, q]', [set('a', { city: 'a\nb' })],
      'books:\n  - id: a\n    x: !!seq [p, q]\n    addr:\n      city: |-\n        a\n        b'],
    ['to a record whose dash stands alone, with a comment beside it',
      lines('- # the first', '  id: a', '  name: n', '- id: b'), [set('a', { note: 'x' })],
      lines('- # the first', '  id: a', '  name: n', '  note: x', '- id: b')],
  ])('T-U-050 %s', async (_name, text, plan, after, over) => changes(text, plan, after, over))

  it('T-U-050 a key too long to be written on one line with its value is refused', async () => {
    await refuses(lines('- id: a', '  name: n'), [set('a', { name: 'm', long: 'x' })], cantEdit('a'), { fields: { ...fields, long: { type: 'text', path: 'k'.repeat(1100) } } })
  })
  it.each([
    ['where the record\'s last value is empty and a comment at the edge follows',
      lines('books:', '  a:', '    n: 1', '    day:', '# between', '  b:', '    n: 2'), [set('a', { flag: true, n: 3 })],
      lines('books:', '  a:', '    n: 3', '    day:', '    flag: "yes"', '# between', '  b:', '    n: 2'), { keyed: true }],
    ['below the comments further in that are the last value\'s: a map\'s, a list\'s and an empty value\'s',
      lines('- id: a', '  addr:', '    city: C', '    # about the city', '  # at the keys', '- id: b', '  tags:', '  - x', '', '      # about x', '# c\'s', '- id: c', '  day: # soon', '    # about the day'),
      [set('a', { name: 'A' }), set('b', { name: 'B' }), set('c', { name: 'C' })],
      lines('- id: a', '  addr:', '    city: C', '    # about the city', '  name: A', '  # at the keys', '- id: b', '  tags:', '  - x', '', '      # about x', '  name: B', '# c\'s', '- id: c', '  day: # soon', '    # about the day', '  name: C')],
    ['below them at the end of a file with CRLF endings and no final one',
      '- id: a\r\n  tags:\r\n    - x\r\n    # about x', [set('a', { name: 'A' })], '- id: a\r\n  tags:\r\n    - x\r\n    # about x\r\n  name: A'],
    ['in an inner map, below its last value\'s comments, the record\'s own after it',
      lines('- id: a', '  addr:', '    geo:', '      lat: 1', '      # about lat', '    # about geo', '  # end'), [set('a', { zip: 'Z' })],
      lines('- id: a', '  addr:', '    geo:', '      lat: 1', '      # about lat', '    zip: Z', '    # about geo', '  # end')],
  ])('T-U-050 %s', async (_name, text, plan, after, over) => changes(text, plan, after, over))
})

describe('an empty value given a new one', () => {
  it.each([
    ['at the end of a file with no final line break, under a comment', '- id: a\n  name:\n# note', [set('a', { name: 'x' })], '- id: a\n  name: x\n# note'],
    ['the same with one', lines('- id: a', '  name:', '# note'), [set('a', { name: 'x' })], lines('- id: a', '  name: x', '# note')],
    ['beside a comment, with another further in and one at the edge', '- id: a\n  name: # beside\n    # further in\n# note', [set('a', { name: 'x' })], '- id: a\n  name: x # beside\n    # further in\n# note'],
    ['a list, in CRLF', '- id: a\r\n  tags:\r\n# note', [set('a', { tags: ['x'] })], '- id: a\r\n  tags:\r\n    - x\r\n# note'],
    ['with a record put in after it', '- id: a\n  name:\n# note', [set('a', { name: 'x' }), { op: 'add', fields: { id: 'b' } }], '- id: a\n  name: x\n- id: b\n# note'],
  ])('T-U-050 %s', async (_name, text, plan, after, over) => changes(text, plan, after, over))
})

describe('a record left out', () => {
  it.each([
    ['the last, after a blank line, which goes with it', lines('- id: a', '  n: 1', '', '- id: b', '  n: 2'), [{ op: 'remove', id: 'b' }], lines('- id: a', '  n: 1')],
    ['the same with no final line break', '- id: a\n  n: 1\n\n- id: b\n  n: 2', [{ op: 'remove', id: 'b' }], '- id: a\n  n: 1'],
    ['the same with CRLF and text after the list', 'books:\r\n  - id: a\r\n\r\n  - id: b\r\n# about next\r\nnext: 1\r\n', [{ op: 'remove', id: 'b' }], 'books:\r\n  - id: a\r\n# about next\r\nnext: 1\r\n'],
    ['the last two', lines('- id: a', '', '- id: b', '', '- id: c'), [{ op: 'remove', id: 'b' }, { op: 'remove', id: 'c' }], lines('- id: a')],
    ['the last, below a comment and a blank line: the comment stays', lines('books:', '  - id: a', '  # section', '', '  # about b', '  - id: b'), [{ op: 'remove', id: 'b' }], lines('books:', '  - id: a', '  # section')],
    ['the last, with the one before it changed', lines('books:', '  - id: a', '    n: 1', '  # section', '', '  - id: b'), [set('a', { n: 3 }), { op: 'remove', id: 'b' }], lines('books:', '  - id: a', '    n: 3', '  # section')],
    ['the last with a comment in it and one after the list', lines('- id: a', '', '- id: b', '  # in b', '# end'), [{ op: 'remove', id: 'b' }], lines('- id: a', '# end')],
    ['the last, whose value is a map with a comment further in and one after the list', lines('- id: a', '- id: b', '  addr:', '    city: C', '    # about C', '# end'), [{ op: 'remove', id: 'b' }], lines('- id: a', '# end')],
    ['the first: a section\'s comment after it, with a blank line on either side, is nobody\'s and stays', lines('- id: a', '  n: 1', '    # about n', '', '# section', '', '# about b', '- id: b'), [{ op: 'remove', id: 'a' }], lines('# section', '', '# about b', '- id: b')],
    ['one in the middle: the comment after it stays', lines('- id: a', '', '- id: b', '  # tail', '# tail too', '', '- id: c'), [{ op: 'remove', id: 'b' }], lines('- id: a', '', '# tail too', '', '- id: c')],
    ['one, with another put in: what stays is above the new one', lines('- id: a', '', '- id: b', '# tail', '', '- id: c'), [{ op: 'remove', id: 'b' }, { op: 'remove', id: 'c' }, { op: 'add', fields: { id: 'd' } }], lines('- id: a', '', '# tail', '', '- id: d')],
    ['all but a new one', lines('- id: a', '# tail', '', '- id: b'), [{ op: 'remove', id: 'a' }, { op: 'remove', id: 'b' }, { op: 'add', fields: { id: 'c' } }], lines('# tail', '', '- id: c')],
    ['the only one, with an empty last value, above a comment', lines('books:', '  - id: a', '    n:', '  # end', 'next: 1'), [{ op: 'remove', id: 'a' }], lines('books:', '  []', '  # end', 'next: 1')],
    ['the only one, in a file with no final line break', '- id: a', [{ op: 'remove', id: 'a' }], '[]'],
    ['all of them: the comment between them stays', lines('- id: a', '', '# section', '', '# about b', '- id: b', '# end'), [{ op: 'remove', id: 'a' }, { op: 'remove', id: 'b' }], lines('[]', '# section', '', '# end')],
    ['all of them, with no final line break', '- id: a\n\n# section\n\n- id: b', [{ op: 'remove', id: 'a' }, { op: 'remove', id: 'b' }], '[]\n# section'],
    ['the last one held under its key, after a blank line', lines('a:', '  name: A', '', 'b:', '  name: B'), [{ op: 'remove', id: 'b' }], lines('a:', '  name: A'), { keyed: true }],
    ['the last, after text that ends in blank lines of its own', lines('- id: a', '  note: |+', '    x', '', '- id: b'), [{ op: 'remove', id: 'b' }], lines('- id: a', '  note: |+', '    x', '')],
  ])('T-U-050 %s', async (_name, text, plan, after, over) => changes(text, plan, after, over))
})

describe('a comment', () => {
  it('T-U-050 the copy lost, or has once more, is found, and the write refused', async () => {
    const text = lines('# top', '- id: a', '  name: x # about x', '  # about n', '  n: 1', '', '- id: b', '  name: y')
    const tampered = async (plan, from, to) => {
      const { c, disk } = open(text)
      c.read()
      await expect(c.prepare(plan, { tamper: copy => writeFileSync(copy, readFileSync(copy, 'utf8').replace(from, to)) })).rejects.toMatchObject({ code: 'check-failed', details: expect.arrayContaining([englishT('engines:records.differs.comment', { comment: '# about n' })]) })
      expect(disk()).toBe(text)
    }
    await tampered([set('a', { name: 'z' })], '  # about n\n', '')
    await tampered([set('b', { name: 'z' })], '  # about n\n', '')
    await tampered([set('b', { name: 'z' })], 'name: z', 'name: z # about n')
    await tampered([{ op: 'remove', id: 'b' }], '# about n', '')
    // A cleared field's own comments go with it, those further in after it too; one that isn't
    // its own and stands above nothing is never lost with it.
    await changes(lines('- id: a', '  name: x # beside', '    # further in', '  n: 1'), [set('a', { name: null })], lines('- id: a', '  n: 1'))
    await refuses(lines('- id: a', '  name: x', '# whose', '', '  n: 1'), [set('a', { name: null })], { code: 'check-failed', details: [englishT('engines:records.differs.comment', { comment: '# whose' })] })
    await changes(text, [set('a', { name: null, n: null })], lines('# top', '- id: a', '', '- id: b', '  name: y'))
  })
})

describe('a record in a layout that cannot be edited in place', () => {
  it.each([
    ['an explicit key', lines('- id: a', '  ? name', '  : one')],
    ['an anchor on a key', lines('- id: a', '  &k name: one')],
    ['a key with more digits than a number holds', lines('- id: a', '  1.9000000000000000001: kept', '  name: one')],
  ])('T-U-050 %s is refused, and the file stays as it was', async (_name, text) => refuses(text, [set('a', { name: 'two', note: 'x' })], cantEdit('a')))

  it('T-U-050 a record with no identifier, changed by its row, is named by the row', async () => {
    await refuses(lines('- id: a', '- name: x', '  ? note', '  : v'), [{ op: 'set', row: 1, fields: { name: 'new' } }], cantEdit(englishT('engines:records.atRow', { row: 1 })), idRequired)
  })
})

describe('a record held under its key', () => {
  it.each([
    ['keeps the key\'s own spelling when only its fields change',
      lines('"\\u0041":', '  name: x'), [set('A', { name: 'z' })], lines('"\\u0041":', '  name: z')],
    ['renamed with nothing else changed', lines('a : # k', '  name : x', 'b: {name: B}'), [set('a', { id: 'z' })], lines('z : # k', '  name : x', 'b: {name: B}')],
    ['renamed and changed, at the start of the file', lines('a: {name: A, n: 1}'), [set('a', { id: 'z', name: 'B' })], lines('z: {name: B, n: 1}')],
    ['removed and another added, in a file that starts with a blank line and has no final one',
      '\na:\n    name: A\nb:\n  name: B', [{ op: 'remove', id: 'b' }, { op: 'add', fields: { id: 'c', name: 'C' } }], '\na:\n    name: A\nc:\n  name: C'],
    ['the last one removed, in a file with no final line break', 'a:\n  name: A\nb:\n  name: B', [{ op: 'remove', id: 'b' }], 'a:\n  name: A'],
  ])('T-U-050 %s', async (_name, text, plan, after) => changes(text, plan, after, { keyed: true }))
})

describe('the text of what the plan did not change', () => {
  it('T-U-050 a comment further in than an empty last field stays with it, above the new field', async () => {
    await changes(lines('- id: a', '  day: null', '      # further in'), [set('a', { tags: ['x'] })], lines('- id: a', '  day: null', '      # further in', '  tags:', '    - x'))
  })
  it('T-U-050 a map that would be rewritten around a kept field is refused, naming each field by its path', async () => {
    const text = lines('- id: a', '  addr:', '    # c', '    city:   !tag x', '    ? zip', '    : z')
    await refuses(text, [set('a', { lat: '1' })], { code: 'check-failed', details: [englishT('engines:records.differs.textOf', { id: 'a', fields: 'addr.city, addr.zip' })] })
  })
  it('T-U-050 a record with no identifier is named by its place when a kept field\'s text changed on the copy', async () => {
    const { c, disk } = open(lines('- id: a', '- name: x', '  note: "v"'), idRequired)
    c.read(); c.check()
    const was = disk()
    await expect(c.prepare([{ op: 'set', row: 1, fields: { name: 'y' } }], { tamper: copy => writeFileSync(copy, readFileSync(copy, 'utf8').replace('"v"', "'v'")) }))
      .rejects.toMatchObject({ code: 'check-failed', details: [englishT('engines:records.differs.textOf', { id: englishT('engines:records.differs.record', { n: 2 }), fields: 'note' })] })
    expect(disk()).toBe(was)
  })
})
