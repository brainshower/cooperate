import { afterEach, beforeEach, expect, it } from 'vitest'
import {sourceText} from '../../fileSafety'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { markdownFolder, type MarkdownContract } from './markdownFolder'
import { desktopTrashOperations } from './trash'
import { englishT } from '../../../../shared/i18n'

const contract: MarkdownContract = {
  identifier: 'id',
  fields: {
    id: { type: 'text', key: 'title', required: true },
    tag: { type: 'choice', allowed: ['A', 'B'] },
  },
  body: true,
}
let scratch: string, folder: string, bin: string
const text = '---\ntitle: Tea\ntag: A\n---\nBuy a pot\n'
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'notes-validation-'))
  folder = join(scratch, 'folder')
  bin = join(scratch, 'recovery')
  mkdirSync(folder)
  mkdirSync(bin)
  writeFileSync(join(folder, 'first.md'), text)
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))
const engine = (c = contract) =>
  markdownFolder(
    folder,
    c,
    desktopTrashOperations(() => ({ files: bin })),
  )

it.each([
  [null, englishT('engines:markdown.planList')],
  [[null], englishT('engines:markdown.stepOp')],
  [[{ op: 'create' }], englishT('engines:markdown.stepOp')],
  [[{ op: 'set', id: 'Tea', fields: [] }], englishT('engines:markdown.stepFields')],
  [
    [{ op: 'add', fields: { id: 'b' }, row: 'first.md' }],
    englishT('engines:markdown.oneTarget'),
  ],
  [[{ op: 'remove' }], englishT('engines:markdown.oneTarget')],
  [
    [{ op: 'remove', id: 'Tea', row: 'first.md' }],
    englishT('engines:markdown.oneTarget'),
  ],
  [[{ op: 'add', fields: { id: '  ' } }], englishT('engines:markdown.newNeedsId')],
  [
    [{ op: 'remove', row: 'first.md' }],
    englishT('engines:markdown.flaggedRowOnly'),
  ],
  [[{ op: 'set', id: 'Tea', fields: { colour: 'red' } }], englishT('engines:markdown.unknownField', { field: 'colour' })],
  [[{ op: 'set', id: 'Tea', fields: { id: '  ' } }], englishT('engines:markdown.idCleared')],
  [[{ op: 'set', id: 'Tea', fields: { body: 1 } }], englishT('engines:markdown.bodyText')],
] as const)(
  'invalid Markdown plan %# is diagnosed and leaves the folder byte-identical',
  async (plan, message) => {
    await expect(engine().prepare(plan)).rejects.toMatchObject({ code: 'invalid-plan', message })
    expect(readFileSync(join(folder, 'first.md'), 'utf8')).toBe(text)
    expect(readdirSync(folder)).toEqual(['first.md'])
  },
)

it('discovers mappings and verifies normalized rows with duplicate names and preserves records with newlines in their body', async () => {
  const c = engine()
  expect(c.spec()).toMatchObject({ kind: 'markdown-folder', file: 'folder' })
  expect(c.allowed()).toEqual({ tag: ['A', 'B'] })
  expect(c.discover()).toEqual({
    count: 1, columns:['title','tag'],types:{title:'text',tag:'text'},samples:{title:['Tea'],tag:['A']},
    files: ['first.md'],
    fields: { id: 'title', tag: 'tag', body: 'body' },
  })
  const fields = { id: 'Tea', tag: 'A', body: 'Buy a pot\n' }
  expect(c.snapshot()).toEqual({ Tea: JSON.stringify(fields) })
  const p = await c.prepare([{ op: 'set', id: ' tea ', fields: { body: null, tag: 'B' } }], {
    verify(snapshot, changed, { rows }) {
      const updated = { ...fields, tag: 'B', body: '' }
      expect(changed).toEqual(['Tea'])
      expect(snapshot).toEqual({ Tea: JSON.stringify(updated) })
      expect(rows).toEqual([{ id: 'Tea', row: 'first.md', fields: updated }])
    },
  })
  const done = p.commit()
  expect(readFileSync(join(folder, 'first.md'), 'utf8')).toBe('---\ntitle: Tea\ntag: B\n---\n')
  expect(() => p.commit()).toThrow(englishT('engines:markdown.preparedUsed'))
  done.restore()
  expect(readFileSync(join(folder, 'first.md'), 'utf8')).toBe(text)
})

it('includes producer fields outside the contract during Markdown discovery', () => {
  writeFileSync(join(folder, 'first.md'), text.replace('tag: A', 'tag: A\nvendors: [one, two]'))
  const c = engine()
  expect(c.discover()).toMatchObject({
    columns: ['title', 'tag', 'vendors'],
    types: { vendors: 'list' },
    samples: { vendors: [['one', 'two']] },
  })
  expect(c.read()[0].fields).toEqual({ id: 'Tea', tag: 'A', body: 'Buy a pot\n' })
})

it('if the second journal write fails, the first source is restored and new files and temporary copies are removed', async () => {
  const c = engine()
  const p = await c.prepare([
    { op: 'set', id: 'Tea', fields: { tag: 'B' } },
    { op: 'add', fields: { id: 'Other' } },
  ])
  const recorded: string[] = []
  expect(() =>
    p.commit(undefined, (path) => {
      recorded.push(basename(path))
      if (recorded.length === 2) throw Error('journal unavailable')
    }),
  ).toThrow('journal unavailable')
  expect(recorded).toEqual(['first.md', 'other.md'])
  expect(readdirSync(folder)).toEqual(['first.md'])
  expect(readFileSync(join(folder, 'first.md'), 'utf8')).toBe(text)
})

it('refuses tampered copies, duplicate inserts and writes that introduce invalid values', async () => {
  const c = engine()
  await expect(
    c.prepare([{ op: 'set', id: 'Tea', fields: { tag: 'B' } }], {
      tamper: (tmp) => writeFileSync(tmp, 'different'),
    }),
  ).rejects.toMatchObject({
    code: 'check-failed',
    message: englishT('engines:markdown.copyChanged'),
  })
  await expect(c.prepare([{ op: 'add', fields: { id: 'tea' } }])).rejects.toMatchObject({
    code: 'duplicate',
    message: englishT('engines:markdown.idPresent'),
  })
  await expect(c.prepare([{ op: 'set', id: 'Tea', fields: { tag: 'C' } }])).rejects.toMatchObject({
    code: 'contract',
    details: [{ id: 'Tea', row: 'first.md', field: 'tag', problem: englishT('engines:shared.notOneOf', { allowed: 'A, B' }) }],
  })
  const held = await c.prepare([{ op: 'remove', id: 'Tea' }])
  held.discard()
  expect(() => held.commit()).toThrow(englishT('engines:markdown.preparedUsed'))
  expect(readdirSync(folder)).toEqual(['first.md'])
  expect(readFileSync(join(folder, 'first.md'), 'utf8')).toBe(text)
})

it('checks empty identifiers once, including an optional identifier, and retains each missing row in the snapshot',async()=>{
  put('first.md','---\ntag: C\n---\n');put('second.md','---\ntag: A\n---\n')
  function put(name:string,body:string){writeFileSync(join(folder,name),body)}
  for(const required of [true,false]){
    const c=engine({...contract,fields:{id:{type:'text',key:'title',required},tag:{type:'choice',allowed:['A','B']}}})
    const issues=c.check()
    expect(issues).toHaveLength(3)
    expect(issues.filter(p=>p.field==='id')).toEqual(['first.md','second.md'].map(row=>({row,field:'id',id:null,problem:'required'})))
    const fs=[{id:null,tag:'C',body:''},{id:null,tag:'A',body:''}]
    expect(c.snapshot()).toEqual({'':JSON.stringify(fs)})
    const cmd=await c.prepare([{op:'remove',row:'second.md'}])
    expect(cmd.changed).toEqual([''])
    const written=cmd.commit();expect(written.changed).toEqual(['']);written.restore()
  }
})

it('selects safe Unicode filenames, respects the byte limit, and supports numeric identifiers and an empty slug',async()=>{
  const c=engine()
  for(const [id,name] of [['--a !! b---','a-b.md'],['!!!','note.md'],['猫'.repeat(60),'猫'.repeat(60)+'.md'],['魚'.repeat(64),'魚'.repeat(60)+'.md']] ){
    const staged=await c.prepare([{op:'add',fields:{id}}]);const written=staged.commit()
    expect(readdirSync(folder)).toContain(name);expect(written.changed).toEqual([id]);written.restore()
    expect(readdirSync(folder)).toEqual(['first.md'])
  }
  const numeric=engine({identifier:'id',fields:{id:{type:'number'}}})
  const newNumber=await numeric.prepare([{op:'add',fields:{id:0}}]);const done=newNumber.commit()
  expect(numeric.read().some(r=>r.id==='0'&&r.fields.id===0)).toBe(true);done.restore()
  await expect(c.prepare([{op:'add',fields:{id:{bad:true}}}])).rejects.toMatchObject({code:'invalid-plan',message:englishT('engines:markdown.newNeedsId')})
})
it('names ambiguous and missing identifiers and rejects an edit after the original read',async()=>{
  const c=engine();c.read()
  await expect(c.prepare([{op:'remove',id:'unknown'}])).rejects.toMatchObject({code:'not-found',message:englishT('engines:markdown.noRecordFor', { id: 'unknown' })})
  writeFileSync(join(folder,'second.md'),text)
  await expect(c.prepare([])).rejects.toMatchObject({code:'changed-since',message:englishT('engines:markdown.changedSinceRead')})
  c.read()
  await expect(c.prepare([{op:'remove',id:'Tea'}])).rejects.toMatchObject({code:'duplicate',message:englishT('engines:markdown.idTwice')})
  const fresh=engine();fresh.check();writeFileSync(join(folder,'second.md'),text+'outside')
  await expect(fresh.prepare([{op:'remove',row:'second.md'}])).rejects.toMatchObject({code:'invalid-plan'})
})
it('undo for an added file refuses later content and then restores the original folder once the exact postimage is available',async()=>{
  const c=engine()
  const staged=await c.prepare([{op:'add',fields:{id:'New'}}]);const done=staged.commit()
  const created=join(folder,'new.md'),post=readFileSync(created)
  writeFileSync(created,'outside');expect(()=>done.restore()).toThrow(expect.objectContaining({code:'changed-since'}))
  expect(readFileSync(created,'utf8')).toBe('outside')
  writeFileSync(created,post);done.restore();expect(readdirSync(folder)).toEqual(['first.md'])
})
it('a completed checked copy refuses another save before commit, including when the requested action is empty',async()=>{
  const c=engine()
  const pending=await c.prepare([{op:'remove',id:'Tea'}]),empty=await c.prepare([])
  writeFileSync(join(folder,'first.md'),text+'outside')
  for(const p of [empty,pending])expect(()=>p.commit()).toThrow(expect.objectContaining({code:'changed-since'}))
  expect(readFileSync(join(folder,'first.md'),'utf8')).toBe(text+'outside')
})

it('retains old problems on unchanged rows, while refusing new ones on a different row or field',async()=>{
  const strict=engine({identifier:'id',fields:{id:{key:'title',type:'text'},tag:{type:'choice',allowed:['A','B']},color:{type:'choice',allowed:['A','B']}}})
  writeFileSync(join(folder,'old.md'),'---\ntitle: Other\ntag: wrong\n---\n')
  const current=strict.read()
  expect(current.map(r=>r.id)).toEqual(['Tea','Other'])
  await expect(strict.prepare([{op:'set',id:'Tea',fields:{tag:'wrong'}}])).rejects.toMatchObject({code:'contract',message:englishT('engines:markdown.breaksRules'),details:[{id:'Tea',row:'first.md',field:'tag',problem:englishT('engines:shared.notOneOf', { allowed: 'A, B' })}]})
  await expect(strict.prepare([{op:'set',id:'Other',fields:{color:'wrong'}}])).rejects.toMatchObject({code:'contract',details:[{id:'Other',row:'old.md',field:'color',problem:englishT('engines:shared.notOneOf', { allowed: 'A, B' })}]})
  const p=await strict.prepare([{op:'set',id:'Tea',fields:{tag:'B'}}]);p.discard()
})

it('the new-file guard notices an occupied destination between child switches and preserves the independent replacement',async()=>{
  const c=engine(),p=await c.prepare([{op:'set',id:'Tea',fields:{tag:'B'}},{op:'add',fields:{id:'Other'}}])
  expect(()=>p.commit(undefined,path=>{
    if(basename(path)==='first.md')writeFileSync(join(folder,'other.md'),'independent note')
  })).toThrow(expect.objectContaining({code:'changed-since'}))
  expect(readFileSync(join(folder,'other.md'),'utf8')).toBe('independent note')
  expect(readFileSync(join(folder,'first.md'),'utf8')).toBe(text)
})
it('never publishes corrupt temporary content for a new file',async()=>{
  const c=engine(),p=await c.prepare([{op:'add',fields:{id:'Other'}}])
  const temporary=readdirSync(folder).find(x=>x!=='first.md')!
  writeFileSync(join(folder,temporary),'changed after verification')
  expect(()=>p.commit()).toThrow(expect.objectContaining({code:'changed-since'}))
  expect(readdirSync(folder)).toEqual(['first.md'])
})
it('surfaces the original later change when a previous child can no longer be rolled back',async()=>{
  const c=engine(),p=await c.prepare([{op:'set',id:'Tea',fields:{tag:'B'}},{op:'add',fields:{id:'Other'}}])
  expect(()=>p.commit(undefined,path=>{
    if(basename(path)==='other.md'){
      writeFileSync(join(folder,'first.md'),'after the first child')
      throw Error('interrupted')
    }
  })).toThrow(expect.objectContaining({code:'write-failed',message:englishT('engines:markdown.rollbackFailed'),details:{cause:expect.any(String)}}))
  expect(readFileSync(join(folder,'first.md'),'utf8')).toBe('after the first child')
  expect(readdirSync(folder)).toEqual(['first.md'])
})
it('rechecks a note immediately before Trash even when a sibling has just been written',async()=>{
  const c=engine();writeFileSync(join(folder,'other.md'),text.replace('Tea','Another'))
  const p=await c.prepare([{op:'set',id:'Tea',fields:{tag:'B'}},{op:'remove',id:'Another'}])
  const journaled: string[] = []
  expect(()=>p.commit(undefined,path=>{
    journaled.push(basename(path))
    if(basename(path)==='first.md')writeFileSync(join(folder,'other.md'),'edited before removal')
  })).toThrow(expect.objectContaining({code:'changed-since'}))
  expect(journaled).toEqual(['first.md'])
  expect(readFileSync(join(folder,'first.md'),'utf8')).toBe(text)
  expect(readFileSync(join(folder,'other.md'),'utf8')).toBe('edited before removal')
  expect(readdirSync(bin)).toEqual([])
})
it('returns the same checked change list for add followed by remove, and refuses selector ambiguity and blank identifiers',async()=>{
  const c=engine()
  for(const selector of ['', '  '])await expect(c.prepare([{op:'remove',id:selector}])).rejects.toMatchObject({code:'invalid-plan',message:englishT('engines:markdown.blankId')})
  await expect(c.prepare([{op:'add',id:'selector',fields:{id:'New'}}])).rejects.toMatchObject({code:'invalid-plan'})
  const p=await c.prepare([{op:'add',fields:{id:'New'}},{op:'remove',id:'new'}])
  expect(p.changed).toEqual(['New']);const done=p.commit();expect(done.changed).toEqual(['New'])
  expect(readdirSync(folder)).toEqual(['first.md']);expect(readdirSync(bin)).toEqual([])
})

it('reports only declared choice lists and refuses a by-position selection for a healthy identifier with another field error',async()=>{
  writeFileSync(join(folder,'first.md'),text.replace('tag: A','tag: other'))
  const c=engine()
  expect(Object.keys(c.allowed())).toEqual(['tag'])
  expect(c.check()).toEqual([{id:'Tea',field:'tag',row:'first.md',problem:englishT('engines:shared.notOneOf', { allowed: 'A, B' })}])
  await expect(c.prepare([{op:'remove',row:'first.md'}])).rejects.toMatchObject({code:'invalid-plan'})
})
it('permits correcting a duplicate by position without changing its identifier if the edit introduces no new problem',async()=>{
  writeFileSync(join(folder,'second.md'),text)
  const c=engine()
  expect(c.check()).toHaveLength(2)
  const p=await c.prepare([{op:'set',row:'second.md',fields:{tag:'B'}}])
  p.commit()
  expect(readFileSync(join(folder,'first.md'),'utf8')).toBe(text)
  expect(readFileSync(join(folder,'second.md'),'utf8')).toBe(text.replace('tag: A','tag: B'))
})
it('requires an object of fields and rejects a null identifier before altering the note',async()=>{
  const c=engine()
  for(const invalid of [true,1,'not an object']) {
    await expect(c.prepare([{op:'set',id:'Tea',fields:invalid}])).rejects.toMatchObject({code:'invalid-plan',message:englishT('engines:markdown.stepFields')})
  }
  await expect(c.prepare([{op:'set',id:'Tea',fields:{id:null}}])).rejects.toMatchObject({code:'invalid-plan',message:englishT('engines:markdown.idCleared')})
  expect(readFileSync(join(folder,'first.md'),'utf8')).toBe(text)
})
it('a user can repair an identifier field choice by ID, but the nonduplicate ID is ineligible for positional deletion',async()=>{
  const c=engine({identifier:'id',fields:{id:{type:'choice',key:'title',allowed:['Other','Only']}}})
  expect(c.check()).toEqual([{row:'first.md',id:'Tea',field:'id',problem:englishT('engines:shared.notOneOf', { allowed: 'Other, Only' })}])
  await expect(c.prepare([{op:'remove',row:'first.md'}])).rejects.toMatchObject({code:'invalid-plan'})
  const p=await c.prepare([{op:'set',id:'Tea',fields:{id:'Other'}}])
  p.commit()
  expect(c.read()[0].id).toBe('Other')
})
it('an unreadable linked note has no implied metadata or body fields and keeps its physical row in the problem report',async()=>{
  const {symlinkSync}=await import('node:fs')
  symlinkSync(join(folder,'first.md'),join(folder,'link.md'))
  const c=engine()
  expect(c.read()).toEqual([{id:'Tea',fields:{id:'Tea',tag:'A',body:'Buy a pot\n'}},{id:null,fields:{}}])
  expect(c.check()).toEqual([{id:null,row:'link.md',problem:sourceText({key:'sources:folder.linkEntry'})}])
})

it.each(['commit','discard'] as const)('leaves a later occupant of a staging path alone after %s', async finish => {
  const prepared = await engine().prepare([{ op: 'set', id: 'Tea', fields: { tag: 'B' } }])
  const temporary = join(folder, readdirSync(folder).find(name => name.endsWith('.tmp'))!)
  prepared[finish]()
  writeFileSync(temporary, 'new occupant', { flag: 'wx' })
  prepared.discard()
  expect(readFileSync(temporary, 'utf8')).toBe('new occupant')
})
