import {afterEach, expect, it, vi} from 'vitest'
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {recordsConnector} from './recordsConnector'
import {frontmatterLayout} from './frontmatterText'
import {sourceText} from '../sources/fileSafety'
import * as fieldChecks from './fieldChecks'
import * as metadata from '../sources/fileMetadata'

const {unreadable,listing,afterRead}=vi.hoisted(()=>({unreadable:new Map(),listing:{reverse:false},afterRead:new Map()}))
vi.mock('node:fs',async original=>{
  const fs=await original()
  return {...fs,readdirSync:(path,...args)=>{const rows=fs.readdirSync(path,...args);return listing.reverse?rows.reverse():rows},readFileSync:(path,...args)=>{
    if(unreadable.has(path))throw Object.assign(Error('read refused'),{code:unreadable.get(path)})
    const bytes=fs.readFileSync(path,...args)
    const callback=afterRead.get(path)
    if(callback){afterRead.delete(path);callback()}
    return bytes
  }}
})
vi.mock('node:crypto',async original=>{
  const crypto=await original()
  return {...crypto,randomBytes:vi.fn(crypto.randomBytes)}
})
vi.mock('yaml', async original=>{
  const yaml=await original()
  return {...yaml,default:{...yaml.default,parse:vi.fn(yaml.default.parse)}}
})
const work=[]
function setup(){
  const item=mkdtempSync(join(tmpdir(),'record-io-'))
  work.push(item)
  const dir=join(item,'records')
  mkdirSync(dir)
  const src=recordsConnector(item,{note:{fields:{name:{type:'text'}}}})
  return {item,dir,src}
}
function fixture(id){return '---\nkind: note\nid: '+id+'\nname: data\n---\nbody'}
afterEach(()=>{listing.reverse=false;unreadable.clear();afterRead.clear();vi.restoreAllMocks();while(work.length)rmSync(work.pop(),{recursive:true,force:true})})
it.each(['EACCES','EPERM'])('lists and preserves a record that cannot be opened (%s) through commit and undo',async code=>{
  const {dir,src}=setup(), hidden=join(dir,'hidden.md'), other=join(dir,'readable.md')
  writeFileSync(hidden,fixture('hidden'));writeFileSync(other,fixture('readable'))
  const before=statSync(other,{bigint:true}).mtimeNs
  unreadable.set(hidden,code)
  expect(src.read().map(r=>r.id)).toEqual(['readable'])
  expect(src.check()).toEqual([{id:'hidden.md',problem:sourceText({key:'sources:records.cantOpen'})}])
  expect(src.snapshot()['hidden.md']).toBe('\u0000unreadable')
  const first=await src.write([{op:'add',kind:'note',id:'new',fields:{name:'added'}}])
  first.restore()
  expect(readdirSync(dir).sort()).toEqual(['hidden.md','readable.md'])
  expect(statSync(other,{bigint:true}).mtimeNs).toBe(before)
  unreadable.clear()
  expect(readFileSync(hidden,'utf8')).toBe(fixture('hidden'))
})
it('retries a generated id that collides with a pre-existing record before writing',async()=>{
  const {dir,src}=setup()
  writeFileSync(join(dir,'collision.md'),fixture('note_123456'))
  randomBytes.mockReturnValueOnce(Buffer.from('123456','hex')).mockReturnValueOnce(Buffer.from('fedcba','hex'))
  const result=await src.write([{op:'add',kind:'note',fields:{name:'next'}}])
  expect(result.changed).toEqual(['note_fedcba'])
  expect(readFileSync(join(dir,'collision.md'),'utf8')).toBe(fixture('note_123456'))
})
it('syncs the records directory after committing the record before reporting success',async()=>{
  const {dir,src}=setup()
  const observed=[]
  const native=metadata.syncPath
  vi.spyOn(metadata,'syncPath').mockImplementation(path=>{
    if(path===dir)observed.push(readdirSync(dir).sort())
    native(path)
  })
  await src.write([{op:'add',kind:'note',id:'a',fields:{}}])
  expect(observed).toContainEqual(['a.md'])
})
it('creates new record bytes in an exclusive private working copy',async()=>{
  const fs=await import('node:fs')
  const raw=fs.writeFileSync
  const writes=[]
  const spy=vi.spyOn(fs,'writeFileSync').mockImplementation((p,bytes,opts)=>{writes.push([p,opts]);return raw(p,bytes,opts)})
  const {src}=setup()
  try{await src.write([{op:'add',kind:'note',id:'native',fields:{}}])}finally{spy.mockRestore()}
  expect(writes.some(([,opts])=>opts?.flag==='wx'&&opts.mode===0o600)).toBe(true)
})
it('reserves a new explicitly upper-case ID during a plan, before generating another ID of the same kind',async()=>{
  const {src}=setup()
  randomBytes.mockReturnValueOnce(Buffer.from('123456','hex')).mockReturnValueOnce(Buffer.from('fedcba','hex'))
  const result=await src.write([{op:'add',kind:'note',id:'NOTE_123456',fields:{}},{op:'add',kind:'note',fields:{}}])
  expect(result.changed).toEqual(['NOTE_123456','note_fedcba'])
})
it('caches only the parsed bytes of files still present in the native record directory',async()=>{
  const {src,dir}=setup(), a=join(dir,'a.md')
  const {default:yaml}=await import('yaml')
  const calls=()=>yaml.parse.mock.calls.length
  writeFileSync(a,fixture('a'));writeFileSync(join(dir,'z.md'),fixture('z'))
  const start=calls()
  expect(src.read().map(r=>r.id)).toEqual(['a','z'])
  expect(calls()-start).toBe(2)
  expect(src.check()).toEqual([])
  expect(calls()-start).toBe(2)
  rmSync(a);src.read()
  writeFileSync(a,fixture('a'));src.read()
  expect(calls()-start).toBe(3)
  listing.reverse=true
  expect(Object.keys(src.snapshot())).toEqual(['a','z'])
})

it('preserves a newly added record changed between the whole-item undo check and removal',async()=>{
  const {src,dir}=setup(), path=join(dir,'a.md')
  const edit=await src.write([{op:'add',kind:'note',id:'a',fields:{name:'Initial'}}])
  const outside=fixture('a')+' edited elsewhere'
  afterRead.set(path,()=>writeFileSync(path,outside))
  expect(()=>edit.restore()).toThrow(expect.objectContaining({code:'changed-since',message:sourceText({key:'sources:records.createdChangedBeforeUndo'})}))
  expect(readFileSync(path,'utf8')).toBe(outside)
})

it('preserves an edited record changed between the whole-item undo check and its put-back, and puts the others back',async()=>{
  const {src,dir}=setup(), path=join(dir,'a.md'), other=join(dir,'b.md')
  writeFileSync(path,fixture('a'));writeFileSync(other,fixture('b'))
  const edit=await src.write(['a','b'].map(id=>({op:'set',id,fields:{name:'Edited'}})))
  const outside=fixture('a')+' edited elsewhere'
  afterRead.set(path,()=>writeFileSync(path,outside))
  expect(()=>edit.restore()).toThrow(expect.objectContaining({code:'changed-since',message:sourceText({key:'sources:records.changedAfterWrite'})}))
  expect(readFileSync(path,'utf8')).toBe(outside)
  expect(readFileSync(other,'utf8')).toBe(fixture('b'))
})

it('refuses whole-item undo after an unrelated existing record was edited outside',async()=>{
  const {src,dir}=setup(), touched=join(dir,'touched.md'), peer=join(dir,'peer.md')
  writeFileSync(touched,fixture('touched'))
  writeFileSync(peer,fixture('peer'))
  const edit=await src.write([{op:'set',kind:'note',id:'touched',fields:{name:'Saved by action'}}])
  const after=readFileSync(touched)
  const external=fixture('peer')+' additional prose'
  writeFileSync(peer,external)
  expect(()=>edit.restore()).toThrow(expect.objectContaining({code:'changed-since',message:sourceText({key:'sources:records.changedAfterWrite'})}))
  expect(readFileSync(touched)).toEqual(after)
  expect(readFileSync(peer,'utf8')).toBe(external)
})

it.each(['x\u00a0','one\n\n','\n\n','one\n','  x  ','x\u3000'])('keeps the end of text that is last in the frontmatter (%j)',async name=>{
  const {dir,src}=setup()
  writeFileSync(join(dir,'a.md'),'---\nkind: note\nid: a\n---\nbody')
  await src.write([{op:'set',id:'a',fields:{name}}])
  // Set again, the field is the last key of the frontmatter.
  const again=readFileSync(join(dir,'a.md'),'utf8')
  expect(again).toMatch(/\n---\nbody$/)
  await src.write([{op:'set',id:'a',fields:{name:null}}])
  await src.write([{op:'set',id:'a',fields:{name}}])
  expect(src.read()[0].fields).toEqual({name})
  const other=recordsConnector(join(dir,'..'),{note:{fields:{name:{type:'text'}}}})
  expect(other.read()[0].fields).toEqual({name})
})
it.each([[{name:'a\ud800'},undefined,'name'],[{tags:['fine','\udc00b']},undefined,'tags'],[{},'half \ud83d','body']])('refuses half of a character (%j, %j) before anything is written',async(fields,body,field)=>{
  const item=mkdtempSync(join(tmpdir(),'record-io-'));work.push(item)
  mkdirSync(join(item,'records'))
  const src=recordsConnector(item,{note:{fields:{name:{type:'text'},tags:{type:'list'}}}})
  const path=join(item,'records','a.md');writeFileSync(path,fixture('a'))
  for(const step of [{op:'set',id:'a',fields,body},{op:'add',kind:'note',id:'b',fields,body}])
    await expect(src.write([step])).rejects.toMatchObject({code:'invalid-value',message:sourceText({key:'sources:records.halfCharacter',params:{id:step.id,field}}),details:[{id:step.id,field}]})
  expect(readFileSync(path,'utf8')).toBe(fixture('a'))
  expect(readdirSync(join(item,'records'))).toEqual(['a.md'])
  await src.write([{op:'set',id:'a',fields:{name:'whole 🪑'},body:'body 🪑'}])
  expect(src.read()[0]).toMatchObject({fields:{name:'whole 🪑'},body:'body 🪑'})
})

const INDENTED='  An indented first line that is quite long and goes on past eighty characters, as a pasted paragraph would do.\nSecond line.'
it.each([INDENTED,'\t'+'word '.repeat(30)+'\nnext','para one\n\n    code '+'word '.repeat(30)+'\n\nend',' \n','  \n\n',' \t\n',' \n\t\n','\n \n'+'x'.repeat(90),'x'.repeat(90)+'\n \n','# not a comment\n  - not a list'])('keeps every character of %j, given to a field or a list, or already there when another field is set',async text=>{
  const item=mkdtempSync(join(tmpdir(),'record-io-'));work.push(item)
  mkdirSync(join(item,'records'))
  const open=()=>recordsConnector(item,{note:{fields:{name:{type:'text'},tags:{type:'list'},other:{type:'text'}}}})
  await open().write([{op:'add',kind:'note',id:'a',fields:{name:text,tags:['x',text]}}])
  expect(open().read()[0].fields).toEqual({name:text,tags:['x',text]})
  // Quoted by hand in the file, and another field set.
  writeFileSync(join(item,'records','b.md'),'---\nkind: note\nid: b\nname: '+JSON.stringify(text)+'\ntags: ['+JSON.stringify(text)+']\n---\nbody')
  await open().write([{op:'set',id:'b',fields:{other:'set'}}])
  expect(open().read().find(r=>r.id==='b')).toMatchObject({fields:{name:text,tags:[text],other:'set'},body:'body'})
})
it('never folds a long line of a record',async()=>{
  const {dir,src}=setup(), name='word '.repeat(60).trim()
  await src.write([{op:'add',kind:'note',id:'a',fields:{name}}])
  expect(readFileSync(join(dir,'a.md'),'utf8').split('\n')).toContain('name: '+name)
})
it.each([['add',{op:'add',kind:'note',id:'b'}],['set',{op:'set',id:'a'}]])('refuses a value that would read back as another, naming it, before anything is written (%s)',async(_,step)=>{
  const {dir,src}=setup()
  writeFileSync(join(dir,'a.md'),fixture('a'))
  vi.spyOn(fieldChecks,'checkFieldValue').mockReturnValue({ok:true})
  // A value the frontmatter can't give back: a date becomes text.
  await expect(src.write([{...step,fields:{name:new Date(0)}}])).rejects.toMatchObject({code:'invalid-value',message:sourceText({key:'sources:records.cantHold',params:{id:step.id,field:'name'}}),details:[{id:step.id,field:'name'}]})
  expect(readdirSync(dir)).toEqual(['a.md'])
  expect(readFileSync(join(dir,'a.md'),'utf8')).toBe(fixture('a'))
})
it('a key with no value, at any depth, is no part of what is read back; null, empty and ordinary values are',()=>{
  const front={id:'a',gone:undefined,none:null,no:false,zero:0,by:{kind:'agent',id:undefined},list:[{a:undefined,b:1},[undefined,'x'].slice(1),null]}
  const {text,unheld}=frontmatterLayout(front)
  expect(unheld).toBeUndefined()
  expect(text).toBe('id: a\nnone: null\nno: false\nzero: 0\nby:\n  kind: agent\nlist:\n  - b: 1\n  - - x\n  - null\n')
  expect(frontmatterLayout({id:'a',x:new Date(0),y:new Date(1)}).unheld).toBe('x')
  // Half of a character is kept as its escape, never as the bytes a file would turn it into.
  expect(frontmatterLayout({id:'a',x:'one\ntwo \ud83d'})).toEqual({text:'id: a\nx: "one\\ntwo \\ud83d"\n'})
})
it('a value a later step of the plan takes away again is never refused',async()=>{
  const {dir,src}=setup()
  writeFileSync(join(dir,'a.md'),fixture('a'))
  vi.spyOn(fieldChecks,'checkFieldValue').mockReturnValue({ok:true})
  await src.write([{op:'set',id:'a',fields:{name:new Date(0)}},{op:'remove',id:'a'}])
  expect(readdirSync(dir)).toEqual([])
  await src.write([{op:'add',kind:'note',id:'b',fields:{name:new Date(0)}},{op:'set',id:'b',fields:{name:'x'}}])
  expect(readdirSync(dir)).toEqual(['b.md'])
})
