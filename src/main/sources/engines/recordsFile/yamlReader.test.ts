import {expect,it} from 'vitest'
import {Alias,parseDocument,Scalar,YAMLMap} from 'yaml'
import {Exact} from './recordValues'
import {isMergeKey,yamlReader} from './yamlReader'
import { englishT } from '../../../../shared/i18n'

it('resolves aliases against the preceding declaration and preserves object identity on repeated access',()=>{
  const doc=parseDocument('first: &a {x: 1}\none: *a\nsecond: &a {x: 2}\ntwo: *a\n')
  const r=yamlReader(doc,'books.yaml')
  const first=doc.get('first',true)!
  expect(r.aliased).toEqual(new Set(['a']))
  expect(r.resolve(doc.get('one',true) as Alias)).toBe(first)
  expect(r.resolve(doc.get('two',true) as Alias)).toBe(doc.get('second',true))
  expect(r.js(first)).toBe(r.js(doc.get('one',true)))
  expect(r.js(doc.contents)).toEqual({first:{x:1},one:{x:1},second:{x:2},two:{x:2}})
  expect(()=>r.resolve(new Alias('after'))).toThrow(expect.objectContaining({code:'contract',message:englishT('engines:records.aliasNoAnchor', { file: 'books.yaml', alias: 'after' })}))
})
it('handles implicit keys, semantic tags, typed time and exact numeric lexemes without rounding complex keys',()=>{
  const r=yamlReader(parseDocument(''),'records')
  expect(r.keyText(null)).toBe('')
  expect(r.keyText(undefined)).toBe('')
  expect(r.keyText(new Scalar(null))).toBe('')
  const exactScalar=(token:string)=>{const x=new Scalar(Number(token.replaceAll('_','')));x.source=token;return x}
  expect(r.js(exactScalar('0.123_456_789_012_345_678_91'))).toEqual(new Exact('0.12345678901234567891'))
  const unit=new Scalar(5)
  const quoted = new Scalar('0.12345678901234567891')
  quoted.source = '0.12345678901234567891'
  expect(r.js(quoted)).toBe('0.12345678901234567891')
  const collections=[null,undefined,unit,new Scalar(3n),new Scalar(9007199254740993n),new Scalar(true),new Scalar('00'),new Scalar(Symbol()),new Scalar(Symbol('<<')),new Scalar(new Date('bad')),new Scalar(new Date('2001-01-02T00:00:00Z')),new Scalar(new Date('2001-01-02T15:45:30Z'))]
  expect(collections.map(n=>r.js(n))).toEqual([null,null,5,3,new Exact('9007199254740993'),true,'00','','<<','Invalid Date','2001-01-02','2001-01-02T15:45:30.000Z'])
  expect(r.keyText(new Scalar(9007199254740993n))).toBe('9007199254740993')
  const doc=parseDocument('[100000000000000000001, yes]',{intAsBigInt:true})
  expect(r.keyText(doc.contents)).toBe('[100000000000000000001,"yes"]')
})
it('distinguishes literal << keys from YAML merges and identifies nested duplicate paths without traversing aliases',()=>{
  for(const [source,expected] of [['"<<": x',false],["'<<': x",false],['<<: x',true],['other: x',false]] as const){
    const doc=parseDocument(source)
    expect(isMergeKey((doc.contents as YAMLMap).items[0].key)).toBe(expected)
  }
  expect(isMergeKey(new Scalar('<<'))).toBe(true)
  expect(isMergeKey(new Scalar(Symbol('<<')))).toBe(true)
  const doc=parseDocument('base: &base {id: a, name: A}\nitems: [{<<: *base, <<: *base, copies: [{id: A, id: B}]}]\nother: {x: 1, x: 2}\n',{uniqueKeys:false})
  const reader=yamlReader(doc,'notes')
  expect(reader.dups(doc.contents)).toEqual(['items.0.copies.0.id','other.x'])
  expect(reader.dups(doc.contents,[],doc.get('items',true))).toEqual(['other.x'])
})

it('retains the signed zero of a parsed YAML integer and defaults a generated integer to positive zero',()=>{
  const doc=parseDocument('plus: 0\nminus: -0\n',{intAsBigInt:true})
  const reader=yamlReader(doc,'records.yaml')
  expect(Object.is(reader.js(doc.get('plus',true)),0)).toBe(true)
  expect(Object.is(reader.js(doc.get('minus',true)),-0)).toBe(true)
  expect(Object.is(reader.js(new Scalar(0n)),0)).toBe(true)
})
it('keeps quoted numeric-looking non-finite tokens as strings',()=>{
  const doc=parseDocument('value: "NaN"\n')
  expect(yamlReader(doc,'records.yaml').js(doc.contents)).toEqual({value:'NaN'})
})
