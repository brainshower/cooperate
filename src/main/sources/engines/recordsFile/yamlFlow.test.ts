import { beforeEach, afterEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jsonConnector } from './recordsFile'
import { englishT } from '../../../../shared/i18n'

// The refusal when a flow list's membership change would have to move a comment or an anchor.
const flowMoves = { code: 'cant-move', message: englishT('engines:records.flowMoves') }
let dir: string, file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yaml-flow-'))
  file = join(dir, 'tasks.yaml')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const fields = {
  id: { type: 'text' },
  title: { type: 'text' },
  cost: { type: 'number' },
  tags: { type: 'list', of: 'text' },
}
const before =
  '# Inventory\r\nversion: 7\r\nrows: [ { id : a, title: One, vendor: 003.00, tags: [ red,blue ] },\t{id: b,title: Two} , ] # kept\r\nend: literal'
it('preserves every untouched byte of a compact flow file during scalar, nested and structural changes', async () => {
  writeFileSync(file, before)
  const c = jsonConnector(file, { format: 'yaml', records: 'rows', identifier: 'id', fields })
  const edit = async (plan: unknown, expected: string) => {
    const p = await c.prepare(plan),
      result = p.commit()
    expect(readFileSync(file, 'utf8')).toBe(expected)
    result.restore()
    expect(readFileSync(file, 'utf8')).toBe(before)
  }
  await edit(
    [{ op: 'set', id: 'a', fields: { title: 'Different' } }],
    before.replace('title: One', 'title: Different'),
  )
  await edit(
    [{ op: 'set', id: 'a', fields: { tags: ['red', 'green'] } }],
    before.replace('[ red,blue ]', '[ red,green ]'),
  )
  await edit(
    [{ op: 'remove', id: 'a' }],
    before.replace('{ id : a, title: One, vendor: 003.00, tags: [ red,blue ] },\t', ''),
  )
  await edit(
    [{ op: 'add', fields: { id: 'c', title: 'Three' } }],
    before.replace('{id: b,title: Two}', '{id: b,title: Two},\t{ id: c, title: Three }'),
  )
})
it('leaves interior comments, anchors and adjacent records untouched on a scalar change', async () => {
  const text = 'rows: [ &ref {id: a,title: One}, # retained\n    {id: b,title: Two} ]\nother: *ref\n'
  writeFileSync(file, text)
  const c = jsonConnector(file, { format: 'yaml', records: 'rows', identifier: 'id', fields })
  const p = await c.prepare([{ op: 'set', id: 'b', fields: { title: 'Three' } }])
  p.commit()
  expect(readFileSync(file, 'utf8')).toBe(text.replace('title: Two', 'title: Three'))
  // Refused on purpose: "# retained" ends a's line and runs to the line's end, so b's going
  // means rejoining the bracket to a line that ends in a comment. Kept on that line, the comment
  // swallows the "]" and the file no longer parses; moved, it ends up beside a different item.
  await expect(c.prepare([{ op: 'remove', id: 'b' }])).rejects.toMatchObject(flowMoves)
  expect(readFileSync(file, 'utf8')).toBe(text.replace('title: Two', 'title: Three'))
})
it('rewrites only the actual file-date and record-value spans in a nested keyed flow map', async () => {
  const text =
    "m: 5\nstamp: '2020-01-01' # keep\nbox: { rows: {a: {title: First},  b : {title:  Second}} }\nend: 3.00\n"
  writeFileSync(file, text)
  const c = jsonConnector(file, {
    format: 'yaml',
    records: 'box.rows',
    keyedBy: 'id',
    fields,
    fileFields: { stamp: { type: 'date', onWrite: 'today' } },
  })
  const p = await c.prepare([{ op: 'set', id: 'a', fields: { title: 'New' } }], { today: '2027-02-01' })
  p.commit()
  expect(readFileSync(file, 'utf8')).toBe(
    text.replace('2020-01-01', '2027-02-01').replace('title: First', 'title: New'),
  )
})
it.each([
  [
    'box: {rows: [{id: a,title: One}]}\nend: 3\n',
    'box.stamp',
    'box: {rows: [{id: a,title: Two}], stamp: "2027-02-01"}\nend: 3\n',
  ],
  [
    'box:\n  rows: [{id: a,title: One}]\nend: 3\n',
    'box.stamp',
    'box:\n  rows: [{id: a,title: Two}]\n  stamp: "2027-02-01"\nend: 3\n',
  ],
  ['box:\n  rows: [{id: a,title: One}]', 'stamp', 'box:\n  rows: [{id: a,title: Two}]\nstamp: "2027-02-01"'],
])(
  'adds absent metadata beside an edited flow list without disturbing the surrounding producer layout',
  async (text, key, expected) => {
    writeFileSync(file, text)
    const c = jsonConnector(file, {
      format: 'yaml',
      records: 'box.rows',
      identifier: 'id',
      fields,
      fileFields: { stamp: { path: key, onWrite: 'today', type: 'date' } },
    })
    const update = await c.prepare([{ op: 'set', id: 'a', fields: { title: 'Two' } }], {
      today: '2027-02-01',
    })
    const applied = update.commit()
    expect(readFileSync(file, 'utf8')).toBe(expected)
    applied.restore()
    expect(readFileSync(file, 'utf8')).toBe(text)
  },
)

it('inserts missing metadata into a block document without serializing an unrelated record or scalar', async () => {
  const source =
    'vendor: 0007\nbox:\n  rows:\n    - id: a\n      title: First\n    - {id: b,title: "Second", isbn: 00002}\nend: { x: 03.00 }\n'
  writeFileSync(file, source)
  const c = jsonConnector(file, {
    format: 'yaml',
    records: 'box.rows',
    identifier: 'id',
    fields,
    fileFields: { stamp: { path: 'box.stamp', type: 'date', onWrite: 'today' } },
  })
  const prepared = await c.prepare([{ op: 'set', id: 'a', fields: { title: 'Changed' } }], {
    today: '2027-02-01',
  })
  prepared.commit()
  expect(readFileSync(file, 'utf8')).toBe(
    source.replace('First', 'Changed').replace('end:', '  stamp: "2027-02-01"\nend:'),
  )
})

it.each([
  ['rows: [ ]\n', 'rows: [ { id: z, title: New }]\n'],
  ['rows: [ ]\r\n', 'rows: [ { id: z, title: New }]\r\n'],
])(
  'creates in an empty flow list while retaining the surrounding producer whitespace',
  async (source, expected) => {
    writeFileSync(file, source)
    const engine = jsonConnector(file, { format: 'yaml', records: 'rows', identifier: 'id', fields })
    const applied = (await engine.prepare([{ op: 'add', fields: { id: 'z', title: 'New' } }])).commit()
    expect(readFileSync(file, 'utf8')).toBe(expected)
    applied.restore()
    expect(readFileSync(file, 'utf8')).toBe(source)
  },
)

it.each([
  ['rows: [ # before the only row\n {id: a,title: First}]\n', 'before'],
  ['rows: [{id: a,title: First} # after the only row\n ]\n', 'after'],
  ['rows: [{id: a,title: First}, # gap between two rows\n {id: b,title: Last}]\n', 'gap'],
])('refuses to discard an unassigned flow comment when changing membership', async (source) => {
  // Refused on purpose: in a flow list a comment shares its line with brackets or commas, not a
  // record of its own, so it isn't clear whether it describes the record, the list or the next
  // record. Removing the record would either lose the person's note or leave it describing
  // something else; the comment also runs to the end of its line, so the closing bracket can't
  // follow it there.
  writeFileSync(file, source)
  const engine = jsonConnector(file, { format: 'yaml', records: 'rows', identifier: 'id', fields })
  await expect(engine.prepare([{ op: 'remove', id: 'a' }])).rejects.toMatchObject(flowMoves)
  expect(readFileSync(file, 'utf8')).toBe(source)
})

it('preserves a producer’s trailing comma while adding or deleting the final flow row', async () => {
  const source = 'rows: [ {id: a,title: First},  {id: b,title: Last}, ]\n'
  writeFileSync(file, source)
  const engine = jsonConnector(file, { format: 'yaml', records: 'rows', identifier: 'id', fields })
  const applied = (await engine.prepare([{ op: 'remove', id: 'b' }])).commit()
  expect(readFileSync(file, 'utf8')).toBe('rows: [ {id: a,title: First}, ]\n')
  applied.restore()
  const emptied = (
    await engine.prepare([
      { op: 'remove', id: 'a' },
      { op: 'remove', id: 'b' },
    ])
  ).commit()
  expect(readFileSync(file, 'utf8')).toBe('rows: [  ]\n')
  emptied.restore()
  expect(readFileSync(file, 'utf8')).toBe(source)
})

it('groups missing nested date declarations by actual parent and retains physical CRLF and final newline', async () => {
  const source = 'rows: [ {id: a,title: First} ]\r\nproducer: {x: 1.20}\r\n'
  writeFileSync(file, source)
  const engine = jsonConnector(file, {
    format: 'yaml',
    records: 'rows',
    identifier: 'id',
    fields,
    fileFields: {
      checked: { path: 'meta.checked', type: 'date', onWrite: 'today' },
      updated: { path: 'meta.last.updated', type: 'date', onWrite: 'today' },
    },
  })
  await engine.write([{ op: 'set', id: 'a', fields: { title: 'Other' } }], { today: '2027-02-03' })
  expect(readFileSync(file, 'utf8')).toBe(
    source.replace('First', 'Other') +
      'meta:\r\n  checked: "2027-02-03"\r\n  last:\r\n    updated: "2027-02-03"\r\n',
  )
})

it('deleting the last block row preserves vendor metadata, indentation and every comment outside the collection', async () => {
  const source =
    'vendor: {id: 0023,  money: 3.400}  # untouched\nrows: # list\n  # labels\n  - id: a\n    title: First\nother: [yes,no]\n'
  writeFileSync(file, source)
  const engine = jsonConnector(file, { format: 'yaml', records: 'rows', identifier: 'id', fields })
  const applied = (await engine.prepare([{ op: 'remove', id: 'a' }])).commit()
  expect(readFileSync(file, 'utf8')).toBe(source.replace('  - id: a\n    title: First', '  []'))
  expect(engine.read()).toEqual([])
  applied.restore()
  expect(readFileSync(file, 'utf8')).toBe(source)
})
