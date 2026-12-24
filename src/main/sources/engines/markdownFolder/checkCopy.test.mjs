import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { chmodSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename,join } from 'node:path'
import { markdownFolder } from './markdownFolder'
import { desktopTrashOperations } from './trash'
import { englishT } from '../../../../shared/i18n'
const fault=vi.hoisted(()=>({encode:undefined,writes:[]}))
vi.mock('./markdownText',async(load)=>{
  const actual=await load()
  return {...actual,updateMarkdown(...args){
    const text=actual.updateMarkdown(...args)
    return fault.encode?fault.encode(text):text
  }}
})
vi.mock('node:fs',async(load)=>{
  const actual=await load()
  return {...actual,openSync(path,flag,mode){
    if(flag==='wx')fault.writes.push({path,opts:{flag,mode}})
    return actual.openSync(path,flag,mode)
  }}
})
let root,folder,bin
const base={identifier:'id',fields:{id:{type:'text',required:true},name:{type:'text'},quantity:{type:'number'}}}
const source='---\nid: one\nname: First\nquantity: 2\n---\nbody'
const step=[{op:'set',id:'one',fields:{name:'Other'}}]
const current=()=>readFileSync(join(folder,'a.md'),'utf8')
beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),'note-verify-'));folder=join(root,'notes');bin=join(root,'bin')
  mkdirSync(folder);mkdirSync(bin)
  writeFileSync(join(folder,'a.md'),source);fault.encode=undefined;fault.writes=[]
})
afterEach(()=>rmSync(root,{recursive:true,force:true}))
const open=()=>markdownFolder(folder,base,desktopTrashOperations(()=>({files:bin})))
it.each([
  [s=>s.replace('Other','wrong'),'check-failed',englishT('engines:markdown.fieldMismatch', { field: 'name' })],
  [s=>s.replace('quantity: 2','quantity: 3'),'check-failed',englishT('engines:markdown.fieldMismatch', { field: 'quantity' })],
  [s=>s.replace('id: one','id: ""'),'contract',englishT('engines:markdown.newRecordNeedsId')],
  // The YAML library's own diagnostic follows; only the engine's words before it are checked.
  [()=>'---\nx: [\n---\n','contract',englishT('engines:markdown.frontmatter.unreadable',{detail:''}).trimEnd(),'prefix'],
])('rejects encoder corruption before writing any source (%#)',async(change,code,message,prefix)=>{
  fault.encode=change
  await expect(open().prepare(step)).rejects.toMatchObject({code,message:prefix?expect.stringMatching(new RegExp('^'+message.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+' ')):message})
  expect(current()).toBe(source);expect(fault.writes).toEqual([])
})
it('uses owner-private, exclusive copies and refuses read-only changes before a copy is prepared',async()=>{
  const c=open(),staged=await c.prepare(step)
  expect(fault.writes).toHaveLength(1)
  const {path,opts}=fault.writes[0]
  expect(opts).toEqual({flag:'wx',mode:0o600});expect(statSync(path).mode&0o777).toBe(0o600)
  staged.discard();staged.discard();expect(readdirSync(folder)).toEqual(['a.md'])
  chmodSync(join(folder,'a.md'),0o444)
  fault.writes=[]
  await expect(c.prepare(step)).rejects.toMatchObject({code:'read-only-file'})
  expect(fault.writes).toEqual([]);expect(current()).toBe(source)
})
it('publishes child journaling in commit order and restores in the reverse physical order',async()=>{
  writeFileSync(join(folder,'b.md'),source.replace('one','two'))
  let phase='apply'
  const order=[]
  const actualTrash=desktopTrashOperations(()=>({files:bin}))
  const trash={...actualTrash,returnToTrash(receipt,path,fp){order.push(phase+':'+basename(path));actualTrash.returnToTrash(receipt,path,fp)},restoreTrash(receipt,path,fp){order.push(phase+':'+basename(path));actualTrash.restoreTrash(receipt,path,fp)}}
  const c=markdownFolder(folder,base,trash),p=await c.prepare([{op:'remove',id:'one'},{op:'remove',id:'two'}])
  const done=p.commit();phase='undo';done.restore()
  expect(order).toEqual(['apply:a.md','apply:b.md','undo:b.md','undo:a.md'])
})
