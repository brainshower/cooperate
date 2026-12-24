import { describe, expect, it } from 'vitest'
import { findNodeAtLocation } from 'jsonc-parser'
import { isDeepStrictEqual } from 'node:util'
import { jsonEntries, readJsonTree, repeatedJsonKeys, readJsonValue, editJsonRecords } from './jsonText'
import type { RecordItem } from './jsonText'
import { englishT } from '../../../../shared/i18n'

describe('JSONC syntax positions and checked token edits', () => {
  it.each([
    ['{}\n\n []\r\n', englishT('engines:shared.jsonLines', { file: 'data' })],
    ['{\n  "key": @\n}', englishT('engines:records.invalidJson', { file: 'data', line: '2', column: '10' })],
    ['', englishT('engines:records.invalidJson', { file: 'data', line: '1', column: '1' })],
  ])('reports document versus line format and exact parser location', (source, message) => {
    expect(() => readJsonTree(source, 'data')).toThrow(expect.objectContaining({ message, code: 'contract' }))
  })
  it('reads nested numbers from their source lexemes, unusual property names and reports each duplicate once', () => {
    const text =
      '{"items":[{"id":1,"id":22.0e-2,"nested":{"":1,"":2}}],"other":{"k":true,"k":false,"k":null},"__proto__":"fiction"}'
    const tree = readJsonTree(text, 'data'),
      group = findNodeAtLocation(tree, ['items'])!
    const seen: string[] = []
    const value = readJsonValue(text, tree, (lexeme, n) => {
      seen.push(lexeme)
      return { lexeme, n }
    })
    expect(seen).toEqual(['1', '22.0e-2', '1', '2'])
    expect(value).toEqual(
      JSON.parse(
        '{"items":[{"id":{"lexeme":"22.0e-2","n":0.22},"nested":{"":{"lexeme":"2","n":2}}}],"other":{"k":null},"__proto__":"fiction"}',
      ),
    )
    expect(repeatedJsonKeys(tree)).toEqual(['items.0.id', 'items.0.nested.', 'other.k'])
    expect(repeatedJsonKeys(tree, group)).toEqual(['other.k'])
    expect(jsonEntries(tree).map(({ key }) => key)).toEqual(['items', 'other', '__proto__'])
    expect(jsonEntries(group).map((e) => [e.key, e.element === e.node])).toEqual([[undefined, true]])
  })
  const data = (text: string) => readJsonValue(text, readJsonTree(text, 'input'), (_lexeme, n) => n)
  function edit(text: string, fn: (rows: RecordItem[]) => void, keyed = false): string {
    const tree = readJsonTree(text, 'input'),
      records = findNodeAtLocation(tree, ['rows'])!
    const original = jsonEntries(records).map((e) => ({
      raw: data(text.slice(e.node.offset, e.node.offset + e.node.length)),
      key: e.key,
    }))
    const rows = original.map(({ raw, key }, orig) => ({ raw: structuredClone(raw), key, orig }))
    fn(rows)
    return editJsonRecords(text, ['rows'], rows, original, keyed, [], isDeepStrictEqual)
  }
  it.each([
    ['{"rows":[{ "id": 1 },  { "id": 2 }]}', 1, '{"rows":[{ "id": 1 }]}'],
    ['{"rows":[{ "id": 1 },  { "id": 2 }]}', 0, '{"rows":[{ "id": 2 }]}'],
    ['{"rows":[{"id":1},]}', 0, '{"rows":[]}'],
    ['{"rows":[{"id":1} /*keep*/, {"id":2}]}', 0, '{"rows":[ /*keep*/ {"id":2}]}'],
    ['{"rows":[{"id":1} /*keep*/, {"id":2}]}', 1, '{"rows":[{"id":1} /*keep*/ ]}'],
    ['{"rows":[/*before*/ {"id":1} /*after*/,]}', 0, '{"rows":[/*before*/  /*after*/]}'],
  ] as const)(
    'removes a single element at its token offsets with untouched comments and separators',
    (source, index, expected) => {
      expect(edit(source, (rows) => rows.splice(index, 1))).toBe(expected)
    },
  )
  it('updates the requested duplicate keyed record without rewriting its siblings or vendor tokens', () => {
    const source = '{ "rows": { "same": {"x":1.00}, "same": {"x":2}, "third": {"x":3}}}'
    const output = edit(
      source,
      (rows) => {
        rows[1].key = 'new'
        rows[1].raw = { x: 5 }
      },
      true,
    )
    expect(output).toBe(source.replace('"same": {"x":2}', '"new": {"x":5}'))
  })
  it('removes and appends nested properties and replaces scalars inside arrays', () => {
    const source =
      '{\r\n\t"rows" : [\r\n\t\t{"id":0,"options":{"tags":[ "a", "b" ],"obsolete":3},"opaque":1.500}\r\n\t]\r\n}'
    for (const tags of [[], ['x'], ['a', 'b', 'c']]) {
      const result = edit(source, (rows) => {
        rows[0].raw = { id: 0, options: { tags, brandNew: 'added' }, opaque: 1.5 }
      })
      expect(data(result)).toEqual({ rows: [{ id: 0, options: { tags, brandNew: 'added' }, opaque: 1.5 }] })
      expect(result).toContain('"opaque":1.500')
      expect(result).not.toContain('obsolete')
      expect(result.replace(/\r\n/g, '')).not.toContain('\n')
    }
  })
  it.each([
    ['{"rows":[]}', '{"rows":[{"id":"new"}]}'],
    ['{"rows": [{"id":"old"}]}', '{"rows": [{"id":"old"}, {"id":"new"}]}'],
    ['{"rows":[{"id":"a"},   {"id":"b"}]}','{"rows":[{"id":"a"},   {"id":"b"},   {"id":"new"}]}'],
    ['{"rows":[{"id":"a"},\t\t{"id":"b"}]}','{"rows":[{"id":"a"},\t\t{"id":"b"},\t\t{"id":"new"}]}'],
    ['{"rows":[{"id":"a"},{"id":"b"}]}','{"rows":[{"id":"a"},{"id":"b"},{"id":"new"}]}'],
  ] as const)('appending preserves the producer’s exact single-line separators', (source,expected) => {
    expect(edit(source, rows => rows.push({orig:-1,raw:{id:'new'}}))).toBe(expected)
  })
  it.each([
    ['{ "id" : 1, "v" : false }', [1, 2], '{ "id" : 1, "v" : [1,2] }'],
    ['{ "id" : 1, "v" : [4, 5] }', { key: true }, '{ "id" : 1, "v" : {"key":true} }'],
    ['{ "id" : 1, "v" : {"keep":1} }', null, '{ "id" : 1, "v" : null }'],
    ['{ "id" : 1, "v" : {"keep":1} }', [false], '{ "id" : 1, "v" : [false] }'],
  ] as const)('preserves adjacent byte spans when the value changes between scalar, array, and mapping', (original,value,expected) => {
    expect(edit('{"rows":['+original+']}', rows => { rows[0].raw={id:1,v:value} })).toBe('{"rows":['+expected+']}')
  })
  it.each([
    ['{"rows":[  {"id":1} \t,  ]}', '{"rows":[]}'],
    ['{"rows":[  {"id":1} \t  ]}', '{"rows":[]}'],
    ['{"rows":[/* intro */ {"id":1}  ]}', '{"rows":[/* intro */   ]}'],
    ['{"rows":[{"id":1} /* end */ ]}', '{"rows":[ /* end */ ]}'],
    ['{"rows":[{"id":1} /* ",fake" */,  {"id":2}]}', '{"rows":[ /* ",fake" */  {"id":2}]}'],
  ] as const)('keeps surrounding comments and removes a trailing separator from an otherwise empty container', (input,output) => {
    expect(edit(input, rows=>rows.splice(0,1))).toBe(output)
  })
  it('detects JSON Lines despite whitespace-only separators, but reports a malformed record as JSON',()=>{
    expect(()=>readJsonTree('  {"x":1}\n \t \n{"b":1}  ','Entries')).toThrow(englishT('engines:shared.jsonLines', { file: 'Entries' }))
    expect(()=>readJsonTree('  {"x":1}\n \t \n{"bad":}','Entries')).toThrow(englishT('engines:records.invalidJson', { file: 'Entries', line: 0, column: 0 }).split(' (')[0])
    expect(()=>editJsonRecords('{',[],[],[],false,[],isDeepStrictEqual)).toThrow(englishT('engines:records.invalidJson', { file: englishT('engines:records.theSource'), line: 1, column: 2 }))
  })
  it('uses the shortest indent, colon spacing, and the chosen array’s own separator',()=>{
    const text='{\n        "nested": {"x":  1,"y":3},\n  "rows": [{"a":1},   {"b":2}]\n}'
    const output=edit(text,rows=>rows.push({orig:-1,raw:{c:3}}))
    expect(output).toContain('{"b":2},   {\n    "c": 3\n  }')
    const spaced='{"rows" :   {"a":1}}'
    expect(edit(spaced,rows=>rows.push({orig:-1,key:'b',raw:2}),true)).toBe('{"rows" :   {"a":1, "b" :   2}}')
    const keyed='{"rows": {"a" :  {"v":2}}}'
    expect(edit(keyed,rows=>rows.push({orig:-1,key:'b',raw:{v:3}}),true)).toBe('{"rows": {"a" :  {"v":2}, "b": {"v":3}}}')
  })
  it('retains a middle comment after the comma and preserves a keyed name’s original escaping',()=>{
    const text='{"rows":[{"id":1} , /* between */ {"id":2}, {"id":3}]}'
    expect(edit(text,rows=>rows.splice(1,1))).toBe('{"rows":[{"id":1}  /* between */ , {"id":3}]}')
    const keyed='{"rows":{"a\\u0062":{"n":2.0000}}}'
    expect(edit(keyed,()=>{},true)).toBe(keyed)
  })
  it('writes through an existing three-level file property and synthesizes all missing ancestors',()=>{
    const text='{"rows":[],"meta":{"origin":"app"}}'
    const fileEdits=[{path:['meta','new','deep','day'],value:'Monday'},{path:['other'],value:2}]
    const result=editJsonRecords(text,['rows'],[],[],false,fileEdits,isDeepStrictEqual)
    expect(JSON.parse(result)).toEqual({rows:[],meta:{origin:'app',new:{deep:{day:'Monday'}}},other:2})
  })

  it('chooses default object separators from an empty keyed root and supports an object becoming a scalar',()=>{
    const next=editJsonRecords('{}',[],[{orig:-1,key:'added',raw:{id:'A'}}],[],true,[],isDeepStrictEqual)
    expect(next).toBe('{"added":{"id":"A"}}')
    const text='{"rows":[{"x":{"old":1}}]}'
    expect(edit(text,rows=>{rows[0].raw={x:'done'}})).toBe('{"rows":[{"x":"done"}]}')
    expect(edit('{"rows":[{"id":1} \t,  {"id":2}]}',rows=>rows.pop())).toBe('{"rows":[{"id":1}]}')
  })

  it('removing a sole commented item never consumes the enclosing object separator',()=>{
    expect(edit('{"rows":[/* keep */ {"n":1} ],"other":2}',rows=>rows.pop())).toBe('{"rows":[/* keep */  ],"other":2}')
  })

})

it('rejects a JSON document with an illegal whitespace-only line as invalid JSON',()=>{
  expect(()=>readJsonTree('{"id":"a"}\n\u00a0','input')).toThrow(englishT('engines:records.invalidJson', { file: 'input', line: 0, column: 0 }).split(' (')[0])
})
