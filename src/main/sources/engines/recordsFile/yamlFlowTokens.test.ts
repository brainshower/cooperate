import { expect, it } from 'vitest'
import { Alias, Pair, Scalar, YAMLMap, YAMLSeq, parseDocument } from 'yaml'
import type { Node } from 'yaml'
import { flowMemberText, renderFlow, renderFlowDocument } from './yamlFlow'
import { englishT } from '../../../../shared/i18n'

const unsafe = {
  code: 'cant-move',
  message: englishT('engines:records.flowMoves'),
}

it('uses only the actual physical key-to-value region for a stored pair, and rejects nodes without source locations', () => {
  const text = '{"owned key" : 0007, other: 2}\n'
  const pair = (parseDocument(text).contents as YAMLMap<Node, Node>).items[0]
  expect(flowMemberText(text, pair)).toBe('"owned key" : 0007')
  expect(flowMemberText(text, new Pair(pair.key, null))).toBe('"owned key"')
  for (const invalid of [
    null,
    new Scalar('no token'),
    new Pair(pair.key, new Scalar(3)),
    new Pair(new Scalar('unpositioned'), pair.value),
  ]) {
    expect(() => flowMemberText(text, invalid)).toThrow(expect.objectContaining(unsafe))
  }
})

it.each([
  [[0, 2, 1], '[one,\tthree,  two]'],
  [[2, 0, 1], '[three,  one,  two]'],
  [[2, 1, 0], '[three,  two,  one]'],
] as const)(
  'uses the original separator of each retained element, including elements moved from index zero',
  (order, expected) => {
    const text = '[one,  two,\tthree]'
    const doc = parseDocument(text),
      edited = doc.clone()
    const seq = edited.contents as YAMLSeq<Node>
    seq.items = order.map((i) => seq.items[i])
    const formatted = edited.toString(),
      emitted = parseDocument(formatted)
    expect(renderFlow(text, formatted, doc.contents, seq, emitted.contents)).toBe(expected)
  },
)

it.each([
  '[one, # keep with this exact position\n two, three]',
  '[one # a different producer places it before the comma\n ,two,three]',
])(
  'a same-length reorder with one unchanged index cannot move a comment between two existing tokens',
  (text) => {
    const doc = parseDocument(text),
      edited = doc.clone()
    const seq = edited.contents as YAMLSeq<Node>
    seq.items = [seq.items[0], seq.items[2], seq.items[1]]
    const formatted = edited.toString()
    expect(() => renderFlow(text, formatted, doc.contents, seq, parseDocument(formatted).contents)).toThrow(
      expect.objectContaining(unsafe),
    )
  },
)

it.each(['\n', '\r\n'])(
  'emits new multiline tokens using the source line ending even when the formatter returns LF',
  (eol) => {
    const original = '42' + eol,
      formatted = '|-\n  first\n  next\n'
    const old = parseDocument(original).contents,
      generated = parseDocument(formatted).contents
    expect(renderFlow(original, formatted, old, new Scalar('first\nnext'), generated)).toBe(
      formatted.replace(/\n/g, eol),
    )
  },
)

it('replaces a changed alias token and retains an unmodified physical alias when the emitted token has different bytes', () => {
  const old = parseDocument('*old').contents
  const formatted = '*new'
  expect(renderFlow('*old', formatted, old, new Alias('new'), parseDocument(formatted).contents)).toBe('*new')
  expect(renderFlow('*old', formatted, old, new Alias('old'), parseDocument(formatted).contents)).toBe('*old')
})

it('writes full emitted tokens when a changed map key gains or loses an implicit value or a collection changes kind', () => {
  const implicit = '{ name }',
    explicit = '{ name: changed }'
  const parsePair = (text: string) => (parseDocument(text).contents as YAMLMap<Node, Node | null>).items[0]
  expect(renderFlow(implicit, explicit, parsePair(implicit), parsePair(explicit), parsePair(explicit))).toBe(
    'name: changed',
  )
  expect(renderFlow(explicit, implicit, parsePair(explicit), parsePair(implicit), parsePair(implicit))).toBe(
    'name',
  )
  const sequence = parseDocument('[different]').contents
  const mapping = parseDocument('{ first: 2, second: 3 }').contents
  expect(renderFlow('[different]', '{ first: 2, second: 3 }', sequence, mapping, mapping)).toBe(
    '{ first: 2, second: 3 }',
  )
})

it('refuses to apply absent metadata paths where a non-map producer value or missing generated key prevents an unambiguous edit', () => {
  const source = 'root: literal\n',
    formatted = 'root: literal\nvalue: 3\n'
  const doc = parseDocument(source),
    next = parseDocument(formatted)
  for (const path of [['root', 'date'], ['missing']])
    expect(() => renderFlowDocument(source, formatted, doc, next, next, [path])).toThrow(
      expect.objectContaining(unsafe),
    )
})

it('retains horizontal whitespace before a separator while deleting a later element',()=>{
  const text='[one  , two , three]', doc=parseDocument(text), edited=doc.clone()
  const seq=edited.contents as YAMLSeq<Node>
  seq.items=seq.items.slice(0,2)
  const emitted=edited.toString()
  expect(renderFlow(text,emitted,doc.contents,seq,parseDocument(emitted).contents)).toBe('[one  , two]')
})

it('requires an existing located parent to add metadata even if the emitter supplied a fresh nested mapping',()=>{
  const source='meta: scalar\n', formatted='meta: { date: 2020-04-10 }\n'
  const old=parseDocument(source),next=parseDocument(formatted)
  expect(()=>renderFlowDocument(source,formatted,old,next,next,[['meta','date']])).toThrow(expect.objectContaining(unsafe))
  const unlocated=parseDocument('meta: {}')
  ;(unlocated.get('meta',true) as YAMLMap).range=undefined
  expect(()=>renderFlowDocument(source,formatted,unlocated,next,next,[['meta','date']])).toThrow(expect.objectContaining(unsafe))
})

it('rejects inserting a block key whose line prefix contains other YAML syntax',()=>{
  const source='meta: &m\n  old: 1\n', nextText='meta:\n  old: 1\n  date: two\n'
  const before=parseDocument(source), next=parseDocument(nextText)
  // A document can be probed against a changed producer buffer before it is published.
  const changed=source.replace('  old:','x old:')
  expect(()=>renderFlowDocument(changed,nextText,before,next,next,[['meta','date']])).toThrow(expect.objectContaining(unsafe))
})

it('aligns every inserted line with the producer indentation when the emitter gives the new parent a different margin',()=>{
  const source='outer:\n     one: 1\n',nextText='outer:\n  one: 1\n  nested:\n    date: "2027-02-03"\n'
  const old=parseDocument(source),next=parseDocument(nextText)
  expect(renderFlowDocument(source,nextText,old,next,next,[['outer','nested','date']])).toBe('outer:\n     one: 1\n     nested:\n       date: "2027-02-03"\n')
})

it('replaces an alias with a literal that has the same source spelling as the anchor name',()=>{
  const old=parseDocument('*same').contents, emitted=parseDocument('same').contents
  expect(renderFlow('*same','same',old,emitted,emitted)).toBe('same')
})
