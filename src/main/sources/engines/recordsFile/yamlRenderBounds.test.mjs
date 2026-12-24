import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Document } from 'yaml'
import { jsonConnector } from './recordsFile'
import { englishT } from '../../../../shared/i18n'
let dir,file
const fields={id:{type:'text',required:true},word:{type:'text'},tags:{type:'list'}}
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'yaml-boundary-'));file=join(dir,'input.yml')})
afterEach(()=>rmSync(dir,{force:true,recursive:true}))
function connector(text,extra={}){
  writeFileSync(file,text)
  return jsonConnector(file,{format:'yaml',records:'items',identifier:'id',fields,...extra})
}
it('quotes a new date in a boolean-looking text column and follows the producer for an edited boolean word',async()=>{
  const engine=connector('items:\n  - id: first\n    word: yes\n  - id: second\n')
  await engine.write([{op:'set',id:'second',fields:{word:'no'}},{op:'add',fields:{id:'third',word:'2026-11-27'}}])
  // "no" stays plain, as the file writes "yes"; the date is quoted, or it would read as a date.
  expect(readFileSync(file,'utf8')).toBe('items:\n  - id: first\n    word: yes\n  - id: second\n    word: no\n  - id: third\n    word: "2026-11-27"\n')
})
it('preserves an unmodified anchored collection on an empty plan',async()=>{
  const text='items: &books\n  - id: a\ncopy: *books\n'
  const engine=connector(text)
  await engine.write([])
  expect(readFileSync(file,'utf8')).toBe(text)
})
it('rejects altered whitespace outside a flow collection even if its parsed values still match',async()=>{
  const engine=connector('items: [{id: first, word: yes}]\nextra: 10\n')
  await expect(engine.prepare([{op:'set',id:'first',fields:{word:'ok'}}],{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('extra: 10','extra:  10'))})).rejects.toMatchObject({code:'check-failed',details:[englishT('engines:records.differs.outsideText')]})
})
it.each([
  ['aligned','items:\n- id: a\n  tags:\n  - old\n','items','items:\n- id: a\n  tags:\n  - new\n  - next\n'],
  ['root','- id: a\n  tags:\n    - old\n','','- id: a\n  tags:\n    - new\n    - next\n'],
])('preserves the list indentation for %s records when writing nested arrays',async(_name,text,records,expected)=>{
  const engine=connector(text,{records})
  await engine.write([{op:'set',id:'a',fields:{tags:['new','next']}}])
  expect(readFileSync(file,'utf8')).toBe(expected)
})
it('carries a final newline into the last untouched record when trailing rows are removed',async()=>{
  const text='items:\n  - id: a\n  - id: b\n'
  const engine=connector(text)
  await engine.write([{op:'remove',id:'b'}])
  expect(readFileSync(file,'utf8')).toBe('items:\n  - id: a\n')
})

it('preserves an externally aliased records list when a temporary addition and removal cancel out',async()=>{
  const text='items: &books\n  - id: a\ncopy: *books\n'
  const engine=connector(text)
  await engine.write([{op:'add',fields:{id:'temporary'}},{op:'remove',id:'temporary'}])
  expect(readFileSync(file,'utf8')).toBe(text)
})
it('refuses a renamed key whose serialized form cannot be spliced as a simple YAML row',async()=>{
  const fileText='items:\n  a: {word: hi}\n'
  const engine=connector(fileText,{keyedBy:'id'})
  // Refused on purpose: YAML allows a plain "key:" of at most 1024 characters, so this key can only
  // be written as an explicit "? key" pair, a layout the record's other keys don't use.
  await expect(engine.prepare([{op:'set',id:'a',fields:{id:'x'.repeat(1200)}}])).rejects.toMatchObject({code:'cant-move',message:'This YAML layout cannot be edited without changing nearby text. Change it in the original file.'})
  expect(readFileSync(file,'utf8')).toBe(fileText)
})

it('does not modify an anchored collection by removing its last member',async()=>{
  const text='items: &books\n  - id: a\n  - id: b\ncopy: *books\n'
  // Refused on purpose: "copy: *books" is the same list, not a copy of it, so removing b from the
  // records would remove it from "copy" too, a change the plan never asked for.
  await expect(connector(text).prepare([{op:'remove',id:'b'}])).rejects.toMatchObject({code:'cant-move',details:{anchor:'books'},
    message:'The records holds values that other parts of input.yml share (the anchor &books), so it can\'t be changed or removed here without changing them too. Change it in the file itself.'})
  expect(readFileSync(file,'utf8')).toBe(text)
})
it('retains a leading blank line without acquiring a final newline when the last row changes',async()=>{
  const engine=connector('\nitems:\n  - id: a\n    word: before')
  await engine.write([{op:'set',id:'a',fields:{word:'after'}}])
  expect(readFileSync(file,'utf8')).toBe('\nitems:\n  - id: a\n    word: after')
})
it('restores the producer line ending if the YAML formatter omits its own final terminator',async()=>{
  const engine=connector('items:\r\n  - id: a\r\n    word: before\r\n')
  const stringify=Document.prototype.toString
  const shorter=vi.spyOn(Document.prototype,'toString').mockImplementation(function(options){return stringify.call(this,options).trimEnd()})
  try {
    await engine.write([{op:'set',id:'a',fields:{word:'after'}}])
    expect(readFileSync(file,'utf8')).toBe('items:\r\n  - id: a\r\n    word: after\r\n')
  } finally {shorter.mockRestore()}
})
it('refuses a formatter output whose inner comment cannot move with the row indentation',async()=>{
  const source='outer:\n    items:\n     - id: a\n       word: before\n'
  const engine=connector(source,{records:'outer.items'})
  const stringify=Document.prototype.toString
  const shifted=vi.spyOn(Document.prototype,'toString').mockImplementation(function(options){
    return stringify.call(this,options).replace(/( +word: after)/,'# unindented inner comment\n$1')
  })
  try {
    // Refused on purpose: a new record's text comes from the formatter, and this comment sits left
    // of the record's indent, so shifting the record into place would leave the comment outside
    // it, or break the list. Nothing in the file says where the comment belongs.
    await expect(engine.prepare([{op:'add',fields:{id:'b',word:'after'}}])).rejects.toMatchObject({code:'cant-move',message:englishT('engines:records.yamlLayout')})
    expect(readFileSync(file,'utf8')).toBe(source)
    // A changed record takes only its changed value from the formatter, so the comment stays out.
    await engine.write([{op:'set',id:'a',fields:{word:'after'}}])
    expect(readFileSync(file,'utf8')).toBe(source.replace('before','after'))
  } finally {shifted.mockRestore()}
})
