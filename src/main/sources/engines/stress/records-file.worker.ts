import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import JSON5 from 'json5'
import { jsonConnector, type RecordsContract } from '../recordsFile/recordsFile'
import { recordSequences } from './recordSequences'
import type { CaseResult, CorpusEntry } from './shared.corpus'
const otherYaml: { load(s: string): unknown } = createRequire(join(process.cwd(), 'package.json'))('js-yaml')
type Item = { id: string; name: string }
interface Root {
  library: { items: Item[] | Record<string, Omit<Item, 'id'>> }
}
async function exercise({
  entry,
  fixture,
  scratch,
}: {
  entry: CorpusEntry
  fixture?: string
  scratch: string
}): Promise<CaseResult> {
  const id = entry.name,
    yaml = /yaml|documents|alias/.test(id),
    keyed = id === 'keyed-json'
  const file = join(scratch, 'list.' + (yaml ? 'yaml' : 'json'))
  if (id === 'json-schema-tests' && fixture) {
    const input = readFileSync(fixture, 'utf8')
    writeFileSync(file, input)
    const engine = jsonConnector(file, {
      format: 'json',
      records: 'tests',
      identifier: 'description',
      fields: { description: { type: 'text', required: true } },
    })
    const rows = engine.read(),
      first = rows[0].id!
    assert.equal(first, 'integer type matches integers')
    const unchanged = await engine.prepare([])
    unchanged.commit()
    assert.equal(readFileSync(file, 'utf8'), input)
    const edited = await engine.prepare([{ op: 'set', id: first, fields: { description: 'integer sample' } }])
    const result = edited.commit()
    assert.equal(readFileSync(file, 'utf8'), input.replace(JSON.stringify(first), '"integer sample"'))
    result.restore()
    assert.equal(readFileSync(file, 'utf8'), input)
    return { status: 'working' }
  }
  const fields = {
    id: { type: 'text', required: true },
    name: { type: 'text', required: true },
    cost: { type: 'number' },
  }
  const contract: RecordsContract = {
    format: yaml ? 'yaml' : 'json',
    records: 'library.items',
    identifier: 'id',
    fields,
    ...(keyed ? { keyedBy: 'id' } : {}),
  }
  const records = [
    { id: 'a', name: 'First' },
    { id: 'b', name: 'Second' },
  ]
  if (id === 'large-json' || id === 'large-yaml')
    for (let i = 0; i < (yaml ? 2000 : 50000); i++) records.push({ id: 'r' + i, name: 'Record ' + i })
  let text = fixture
    ? readFileSync(fixture, 'utf8')
    : JSON.stringify({
        library: {
          items: keyed ? Object.fromEntries(records.map((r) => [r.id, { name: r.name }])) : records,
        },
      })
  if (!fixture && yaml)
    text =
      'library:\n  items:\n' +
      records.map((r) => '    - id: ' + r.id + '\n      name: ' + r.name + '\n').join('')
  if (id === 'yaml-flow-compact') text = 'library: { items: [{id: a,name: First,vendor: 3.500},\t{id: b,name: Second}] } # retained\r\n'
  if (id === 'yaml-flow') text = 'library: {items: [{id: a, name: First}, {id: b, name: Second}]} # monitor\n'
  if (id === 'yaml-tag') text = text.replace('name: First', 'name: !!str First')
  if (id === 'yaml-11') text = '%YAML 1.1\n---\n' + text
  if (id === 'json-bom-crlf')
    text = '\uFEFF' + JSON.stringify(JSON.parse(text), null, '\t').replace(/\n/g, '\r\n') + '\r\n'
  if (id === 'duplicate-key') text = '{"library":{"items":[{"id":"a","name":"First","name":"Second"}]}}'
  if (id === 'inexact-number')
    text = '{"library":{"items":[{"id":"a","name":"First","cost":9007199254740993},{"id":"b","name":"Second"}]}}'
  if (id === 'multiple-documents') text += '---\nanother: document\n'
  if (id === 'shared-alias')
    text = 'library:\n  items:\n    - &book\n      id: a\n      name: First\nexternal: *book\n'
  if (id.endsWith('-invalid-utf8')) {
    writeFileSync(file, Buffer.concat([
      Buffer.from('{"library":{"items":[{"id":"a","name":"First","opaque":"'),
      Buffer.from([0xc3,0x28]),
      Buffer.from('"}]}}'),
    ]))
  } else writeFileSync(file, text)
  const bytes = readFileSync(file),
    c = jsonConnector(file, contract)
  function independent() {
    const current = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const root = (yaml ? otherYaml.load(current) : JSON5.parse(current)) as Root
    const items = root.library.items
    return Array.isArray(items)
      ? new Map(items.map((r) => [r.id, r.name]))
      : new Map(Object.entries(items).map(([k, v]) => [k, v.name]))
  }
  try {
    if (entry.refusal) {
      c.read()
      await c.write([{ op: 'set', id: 'a', fields: { name: 'Changed' } }])
      return { status: 'failed', reason: 'Expected a safe refusal' }
    }
    const initial = independent()
    assert.deepEqual(new Map(c.read().map((r) => [r.id, r.fields.name])), initial)
    const noop = await c.prepare([])
    noop.commit()
    assert.deepEqual(readFileSync(file), bytes)
    const scalar = (await c.prepare([{ op: 'set', id: 'a', fields: { name: 'Checked' } }])).commit()
    assert.equal(readFileSync(file, 'utf8'), text.replace('First', 'Checked'))
    scalar.restore()
    assert.deepEqual(readFileSync(file), bytes)
    if (id === 'random-sequences')
      return { status: 'working', ...(await recordSequences(c, independent, 20261126)) }
    const edited = await c.prepare([
      { op: 'set', id: 'a', fields: { name: 'Changed' } },
      { op: 'remove', id: 'b' },
      { op: 'add', fields: { id: 'new', name: 'New' } },
    ])
    const applied = edited.commit()
    initial.set('a', 'Changed')
    initial.delete('b')
    initial.set('new', 'New')
    assert.deepEqual(independent(), initial)
    applied.restore()
    assert.deepEqual(readFileSync(file), bytes)
    return { status: 'working' }
  } catch (error) {
    if (!readFileSync(file).equals(bytes)) return { status: 'damaged', reason: String(error) }
    const code = (error as { code?: string }).code
    return entry.refusal?.includes(code ?? '')
      ? { status: 'refused', reason: code + ': ' + String(error) }
      : { status: 'failed', reason: String(error) }
  }
}
exercise(JSON.parse(readFileSync(0, 'utf8')))
  .then((result) => process.stdout.write(JSON.stringify(result)))
  .catch((e) => {
    process.stderr.write(String(e))
    process.exitCode = 1
  })
