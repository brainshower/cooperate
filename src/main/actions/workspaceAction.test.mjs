// Test Plan: extension-sources §4.1.2, extension-sources §4.1.6, extension-sources §4.4.4, extension-sources §4.5.1, extension-sources §4.7.3, extension-sources §4.11.2
import { existsSync, chmodSync, realpathSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { workspaceAction } from './workspaceAction'
import { sourceText } from '../sources/fileSafety'

// The action messages, read from the English resources.
const say = (key, params) => sourceText({ key: 'sources:' + key, params })
import * as moduleHost from './actionModule'

let root, file, base, bind
const original = 'Id,Name\r\none,First\r\n'
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'source-action-')))
  file = join(root, 'contacts.csv')
  writeFileSync(file, original)
  writeFileSync(join(root, 'contract.json'), JSON.stringify({ format: 'csv', identifier: 'id',
    fields: { id: { column: 'Id', type: 'text' }, name: { column: 'Name', type: 'text', required: true } } }))
  writeFileSync(join(root, 'actions.mjs'), `import {ActionError} from 'cooperate'
    export default { async rename({name}, {people}, ctx) {
      if (!name) throw new ActionError('bad-name','Name required.')
      const [person] = await people.read()
      return {plan: {people: [{op:'set', id:person.id, fields:{name}}]}, result: ctx.today}
    }}`)
  bind = {entryId:'people1', path:file, access:'read-write', tested:true}
  base = { schema: {id:'crm', sources:{people:{title:'Contacts',formats:['csv'],kind:'spreadsheet',access:'read-write',contract:'contract.json'}},
    actions:{rename:{uses:['people'],access:'write',inputs:{name:{type:'text'}}}}}, workspace:{workspaceRoot:root,
    itemId:'item',itemFolder:join(root,'item'),by:{kind:'user',through:'crm'},bindings:{people:bind}},
    codeFolder:root, name:'rename',input:{name:'New'}, ctx:{today:'2024-01-01',now:'2024-01-01T00:00:00Z'} }
})
afterEach(() => rmSync(root,{force:true,recursive:true}))

test('executes installed code on read facades, writes through the runner, then undoes after reconnect', async () => {
  const outcome = await workspaceAction(base)
  expect(outcome).toMatchObject({ok:true,changed:['people:one'],result: '2024-01-01'})
  expect(readFileSync(file,'utf8')).toContain('one,New')
  await workspaceAction({...base,name:'undo',input:{change:outcome.change}})
  expect(readFileSync(file,'utf8')).toBe(original)
})

test('T-U-092 checks the dry-run copy and returns its plan, discards it on success and failure', async () => {
  const originalFiles = readdirSync(root)
  const dry = await workspaceAction({...base, dryRun:true})
  expect(dry.plan.people[0]).toMatchObject({op:'set',fields:{name:'New'}})
  expect(readdirSync(root)).toStrictEqual(originalFiles)
  writeFileSync(join(root,'actions.mjs'), "export default {rename:()=>({plan:{people:[{op:'add',fields:{id:'two'}}]}})}")
  await expect(workspaceAction({...base, dryRun:true})).rejects.toMatchObject({code:'contract'})
  expect(readdirSync(root)).toStrictEqual(originalFiles)
  expect(readFileSync(file,'utf8')).toBe(original)
})

test('describes and refuses an untested source before loading code', async () => {
  rmSync(join(root,'actions.mjs'))
  bind.tested=false
  expect((await workspaceAction({...base,describe:true})).result.rename).toMatchObject({available:false, code:'connector-untested'})
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'connector-untested'})
})

test('T-U-006 read-write chosen: the write action is available; read-only chosen: unavailable with read-only and the Data sources… reason, in describe and the runner', async () => {
  expect((await workspaceAction({...base,describe:true})).result.rename).toMatchObject({available:true})
  await expect(workspaceAction(base)).resolves.toMatchObject({ok:true,changed:['people:one']})
  writeFileSync(file,original)
  bind.access='read'
  const reason=say('item.connectedReadOnly',{title:'Contacts'})
  expect(reason).toBe('Contacts is connected read-only. Change it in Data sources…')
  expect((await workspaceAction({...base,describe:true})).result.rename).toMatchObject({available:false,code:'read-only',reason})
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'read-only',message:reason})
  expect(readFileSync(file,'utf8')).toBe(original)
})

test('T-U-017 an action on a missing source fails source-missing with the Locate message, without asking for a file', async () => {
  rmSync(join(root,'actions.mjs'))
  rmSync(file)
  expect(say('item.cantFind',{extension:'CRM',file:'contacts.csv'})).toBe("CRM can't find contacts.csv. Locate it in CRM.")
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'source-missing',message:say('item.cantFind',{extension:'crm',file:'contacts.csv'})})
  await expect(workspaceAction({...base,schema:{...base.schema,name:'CRM'}})).rejects.toMatchObject({code:'source-missing',message:say('item.cantFind',{extension:'CRM',file:'contacts.csv'})})
  expect((await workspaceAction({...base,describe:true})).result.rename).toMatchObject({available:false,code:'source-missing'})
})

test('T-U-129 a source that starts as a new file fails its actions with no-file until the file exists', async () => {
  rmSync(join(root,'actions.mjs'))
  rmSync(file)
  base.schema.sources.people.starts='new-file'
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'no-file',message:say('item.notCreated',{file:'contacts.csv'})})
  delete base.workspace.bindings.people
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'no-file',message:say('item.notCreated',{file:'Contacts'})})
})

test('refresh reads the current bytes; extension code cannot import host filesystem modules', async () => {
  writeFileSync(file,original.replace('First','External'))
  expect((await workspaceAction({...base,name:'refresh'})).result.people.rows[0].fields.name).toBe('External')
  writeFileSync(join(root,'actions.mjs'), "import 'node:fs'; export default {}")
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'unexpected'})
  expect(readFileSync(file,'utf8')).toContain('External')
})

test('reports a changed layout and distinguishes physical write blockers from read access in describe', async () => {
  base.schema.actions.list = {uses:['people'],access:'read'}
  writeFileSync(file,original.replace('Name','Former name'))
  const describe = async()=> (await workspaceAction({...base,describe:true})).result
  await expect(describe()).resolves.toMatchObject({rename:{available:false,code:'contract',reason:expect.stringContaining('Name')}, list:{available:false,code:'contract'}})
  writeFileSync(file,original)
  const lock=join(root,'~$contacts.csv')
  writeFileSync(lock,'Office')
  await expect(describe()).resolves.toMatchObject({rename:{available:false,code:'open-elsewhere'},list:{available:true}})
  expect((await workspaceAction({...base,name:'refresh'})).result.people.rows[0].id).toBe('one')
  rmSync(lock)
  chmodSync(file,0o444)
  await expect(describe()).resolves.toMatchObject({rename:{available:false,code:'read-only-file'},list:{available:true}})
  chmodSync(file,0o644)
  await expect(describe()).resolves.toMatchObject({rename:{available:true},list:{available:true}})
})


test('replans using the row saved in Excel between the worker read and plan, without dropping either change', async () => {
  writeFileSync(join(root,'actions.mjs'), `export default {async rename(_, {people}) {
    const count=(await people.read()).length
    return {plan:{people:[{op:'add',fields:{id:'after'+count,name:'From the panel'}}]},result:count}
  }}`)
  const realWorker = moduleHost.executeActionModule
  const worker = vi.spyOn(moduleHost,'executeActionModule').mockImplementationOnce((folder,payload) => {
    // The dispatcher has already read the source into this worker's JSON inputs.
    expect(payload.sources.people.read).toHaveLength(1)
    writeFileSync(file, original+'two,From Excel\r\n')
    return realWorker(folder,payload)
  })
  try {
    const result = await workspaceAction(base)
    expect(result.result).toBe(2)
    expect(worker).toHaveBeenCalledTimes(2)
    expect(readFileSync(file,'utf8')).toBe(original+'two,From Excel\r\nafter2,From the panel\r\n')
  } finally { worker.mockRestore() }
})

test('returns the sources that kept changing when every isolated retry observes another outside save', async () => {
  const realWorker = moduleHost.executeActionModule
  let writes = 0
  const worker = vi.spyOn(moduleHost,'executeActionModule').mockImplementation((folder,payload) => {
    writeFileSync(file, original+'outside,Edit '+(++writes)+'\r\n')
    return realWorker(folder,payload)
  })
  try {
    await expect(workspaceAction(base)).rejects.toMatchObject({code:'changed-since',
      message:say('actions.changedWhileReading'),details:{sources:['people']}})
    expect(writes).toBe(4)
    expect(readFileSync(file,'utf8')).toBe(original+'outside,Edit 4\r\n')
  } finally { worker.mockRestore() }
})

test('T-U-079 restores a mixed file and two record kinds with one change ID, refusing all undo after a hand edit',async()=>{
  base.schema.data={recordKinds:{call:{fields:{summary:{type:'text',required:true}}},note:{fields:{title:{type:'text',required:true}}}}}
  base.schema.actions.rename.uses=['people','call','note']
  writeFileSync(join(root,'actions.mjs'),`export default {rename(){return {plan:{people:[{op:'set',id:'one',fields:{name:'Mixed'}}],call:[{op:'add',id:'call_abcdef',fields:{summary:'Spoke'}}],note:[{op:'add',id:'note_abcdef',fields:{title:'Follow up'}}]},result:'logged'}}}`)
  const reply=await workspaceAction({...base,input:{name:'Mixed'}})
  const path=join(base.workspace.itemFolder,'records','call_abcdef.md'),note=join(base.workspace.itemFolder,'records','note_abcdef.md')
  expect(readFileSync(note,'utf8')).toContain('Follow up')
  const bytes=readFileSync(path)
  writeFileSync(path,'hand edit')
  await expect(workspaceAction({...base,name:'undo',input:{change:reply.change}})).rejects.toMatchObject({code:'changed-since'})
  expect(readFileSync(file,'utf8')).toContain('one,Mixed')
  writeFileSync(path,bytes)
  await workspaceAction({...base,name:'undo',input:{change:reply.change}})
  expect(readFileSync(file,'utf8')).toBe(original)
  expect(readdirSync(join(base.workspace.itemFolder,'records'))).toStrictEqual([])
})

test('stops a batch at its first bad line, publishes earlier rows once and restores them with one change',async()=>{
  const later=Array.from({length:22},(_,i)=>({name:'Row '+(i+1)}))
  let error
  try{await workspaceAction({...base,inputs:[...later,null,{name:'Never'}]})}catch(e){error=e}
  expect(error).toMatchObject({code:'invalid-input',details:{failedLine:23,linesWritten:later.map((_,i)=>i+1),change:expect.stringMatching(/^ch_/)}})
  expect(readFileSync(file,'utf8')).toContain('one,Row 22')
  expect(readdirSync(join(root,'.cooperate','sources','changes'))).toHaveLength(1)
  await workspaceAction({...base,name:'undo',input:{change:error.details.change}})
  expect(readFileSync(file,'utf8')).toBe(original)
})

test.each([false,true])('T-U-075 calls the server after the physical swap and restores the exact file on failure (batch %s)',async batch=>{
  const calls=[]
  base.schema.sources.remote={kind:'mcp',title:'Remote',access:'read-write',tools:{read:['list'],write:['add']}}
  base.schema.actions.rename.uses=['people','remote']
  base.workspace.mcpSources={remote:{async read(name,args){calls.push([name,args]);return {label:'Remote result'}},async write(){
    expect(readFileSync(file,'utf8')).toContain('Remote result')
    await expect(workspaceAction({...base,waitMs:0,dryRun:true})).rejects.toMatchObject({code:'busy'})
    throw Object.assign(Error('Sign in again.'),{code:'unreachable'})
  }}}
  writeFileSync(join(root,'actions.mjs'),`export default {async rename({},s){const remote=await s.remote.call('list',{query:'A'});return {plan:{people:[{op:'set',id:'one',fields:{name:remote.label}}],remote:[{op:'call',tool:'add',args:{id:1}}]}}}}`)
  let error
  try{await workspaceAction({...base,...(batch&&{inputs:[base.input]})})}catch(e){error=e}
  expect(calls).toStrictEqual([['list',{query:'A'}]])
  expect(error).toMatchObject({code:'unreachable',message:'Sign in again. '+say('server.restored',{sources:'people'}),details:{putBack:['people'],notPutBack:[],changed:[],serverChanges:[]}})
  expect(error.details).not.toHaveProperty('change')
  if(batch)expect(error.details.linesWritten).toStrictEqual([])
  expect(readFileSync(file,'utf8')).toBe(original)
})

test.each([false,true])('T-U-075 keeps only own records under the change ID when the final server write fails (batch %s)',async batch=>{
  base.schema.data={recordKinds:{note:{fields:{title:{type:'text',required:true}}}}}
  base.schema.sources.remote={kind:'mcp',title:'Remote',access:'read-write',tools:{read:[],write:['send']}}
  base.schema.actions.rename.uses=['people','note','remote']
  const note=join(base.workspace.itemFolder,'records','note_abcdef.md')
  base.workspace.mcpSources={remote:{read:async()=>[],write:async()=>{
    expect(readFileSync(note,'utf8')).toContain('Remember')
    expect(readFileSync(file,'utf8')).toContain('Changed')
    throw Object.assign(Error('Offline'),{code:'unreachable'})
  }}}
  writeFileSync(join(root,'actions.mjs'),"export default {rename(){return {plan:{people:[{op:'set',id:'one',fields:{name:'Changed'}}],note:[{op:'add',id:'note_abcdef',fields:{title:'Remember'}}],remote:[{op:'call',tool:'send',args:{}}]}}}}")
  let error
  try{await workspaceAction({...base,...(batch&&{inputs:[base.input]})})}catch(e){error=e}
  expect(error).toMatchObject({code:'unreachable',details:{putBack:['people'],changed:['note:note_abcdef'],change:expect.stringMatching(/^ch_/)}})
  expect(readFileSync(file,'utf8')).toBe(original)
  expect(existsSync(note)).toBe(true)
  await workspaceAction({...base,name:'undo',input:{change:error.details.change}})
  expect(existsSync(note)).toBe(false)
  expect(readFileSync(file,'utf8')).toBe(original)
})

test('T-U-075 preserves the server acknowledgement when local receipt persistence fails',async()=>{
  base.schema.sources.remote={kind:'mcp',title:'Remote',access:'read-write',tools:{read:['list'],write:['send']}}
  base.schema.actions.rename.uses=['people','remote']
  base.schema.actions.rename.errors={'write-failed':'Could not save the local receipt.'}
  const path=join(root,'.cooperate','sources','changes')
  let sent=0
  base.workspace.mcpSources={remote:{read:async()=>[],write:async()=>{
    expect(readFileSync(file,'utf8')).toContain('Changed')
    sent++
    chmodSync(path,0o500)
  }}}
  writeFileSync(join(root,'actions.mjs'),"export default {rename(){return {plan:{people:[{op:'set',id:'one',fields:{name:'Changed'}}],remote:[{op:'call',tool:'send',args:{}}]}}}}")
  try{
    await expect(workspaceAction(base)).rejects.toMatchObject({code:'write-failed',message:expect.stringMatching(new RegExp('^Could not save the local receipt\\. .*'+say('server.changesRemain').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$')),details:{serverChanges:['remote:send'],putBack:['people'],changed:[]}})
    expect(sent).toBe(1)
    expect(readFileSync(file,'utf8')).toBe(original)
  }finally{chmodSync(path,0o700)}
})

test('T-U-075 refuses to overwrite a later external edit while rolling back the other swapped files',async()=>{
  const other=join(root,'other.csv')
  writeFileSync(other,original)
  base.workspace.bindings.other={...bind,path:other,entryId:'otherfile'}
  base.schema.sources.other=base.schema.sources.people
  base.schema.sources.remote={kind:'mcp',title:'Remote',access:'read-write',tools:{read:[],write:['send']}}
  base.schema.actions.rename.uses=['people','other','remote']
  base.workspace.mcpSources={remote:{read:async()=>[],write:async()=>{
    writeFileSync(other,'External edit')
    throw Object.assign(Error('Unavailable'),{code:'unreachable'})
  }}}
  writeFileSync(join(root,'actions.mjs'),"export default {rename(){const edit=[{op:'set',id:'one',fields:{name:'Changed'}}];return {plan:{people:edit,other:edit,remote:[{op:'call',tool:'send',args:{}}]}}}}")
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'unreachable',details:{putBack:['people'],notPutBack:['other'],changed:['other:one']}})
  expect(readFileSync(file,'utf8')).toBe(original)
  expect(readFileSync(other,'utf8')).toBe('External edit')
})

test('shows the planned remote call during a dry run without sending it',async()=>{
  base.schema.sources.remote={kind:'mcp',title:'Remote',access:'read-write',tools:{read:['list'],write:['send']}}
  base.schema.actions.rename.uses=['remote']
  const sent=vi.fn()
  base.workspace.mcpSources={remote:{read:async()=>[],write:sent}}
  writeFileSync(join(root,'actions.mjs'),"export default {rename(){return {plan:{remote:[{op:'call',tool:'send',args:{name:'one'}}]}}}}")
  const result=await workspaceAction({...base,dryRun:true})
  expect(result.plan).toStrictEqual({remote:[{op:'call',tool:'send',args:{name:'one'}}]})
  expect(sent).not.toHaveBeenCalled()
})

test('keeps a batch independent of unused source files and identifies an invalid dry-run line without applying it',async()=>{
  base.schema.sources.unused={...base.schema.sources.people}
  base.workspace.bindings.unused={...bind,path:join(root,'deleted.csv'),entryId:'unused'}
  let error
  try{await workspaceAction({...base,inputs:[{name:'First'},null],dryRun:true})}catch(e){error=e}
  expect(error).toMatchObject({code:'invalid-input',details:{linesPlanned:[1],linesWritten:[],failedLine:2}})
  expect(readFileSync(file,'utf8')).toBe(original)
})

test('grants only the record kinds held by the item and checks explicit kinds inside plans',async()=>{
  const def={fields:{title:{type:'text'}}}
  base.workspace.itemKind='board'
  base.schema.data={itemKinds:{board:{records:['task']}},recordKinds:{task:def,secret:def}}
  base.schema.actions.rename.uses=['task']
  writeFileSync(join(root,'actions.mjs'),"export default {rename(){return {plan:{task:[{op:'add',kind:'secret',id:'secret_a',fields:{title:'Hidden'}}]}}}}")
  await expect(workspaceAction(base)).rejects.toMatchObject({code:'invalid-plan',message:say('item.otherRecordKind',{kind:'task'})})
  expect(readdirSync(join(base.workspace.itemFolder,'records'))).toStrictEqual([])
  expect((await workspaceAction({...base,name:'refresh'})).result).not.toHaveProperty('secret')
})

test('T-U-079 an undo of a change made only on an MCP server is refused not-undoable, and nothing is restored', async () => {
  await expect(workspaceAction({...base,name:'undo',input:{change:'server_0123456789abcdef'}})).rejects.toMatchObject({code:'not-undoable',message:say('server.notUndoableChange')})
  expect(readFileSync(file,'utf8')).toBe(original)
})

test('T-U-079 persists the acknowledged MCP write with a mixed change and reports what remains after local undo',async()=>{
  base.schema.sources.remote={kind:'mcp',title:'Remote',access:'read-write',tools:{read:['list'],write:['send']}}
  base.schema.actions.rename.uses=['people','remote']
  let server=0
  base.workspace.mcpSources={remote:{read:async()=>[],write:async()=>{server++}}}
  writeFileSync(join(root,'actions.mjs'),"export default {rename(){return {plan:{people:[{op:'set',id:'one',fields:{name:'Changed'}}],remote:[{op:'call',tool:'send',args:{}}]}}}}")
  const write=await workspaceAction(base)
  expect(write).toMatchObject({undoable:true,serverChanges:['remote:send']})
  expect(server).toBe(1)
  expect(readFileSync(file,'utf8')).toContain('one,Changed')
  const undo=await workspaceAction({...base,name:'undo',input:{change:write.change},workspace:{...base.workspace,mcpSources:{}}})
  expect(undo).toMatchObject({ok:true,message:say('undo.serverChangesRemain'),serverChanges:['remote:send']})
  expect(server).toBe(1)
  expect(readFileSync(file,'utf8')).toBe(original)
})

test('describes the health of a custom file, records file and installed document separately from unaffected actions',async()=>{
  const json=join(root,'list.json'),doc=join(root,'outline.md'),custom=join(root,'custom.json')
  writeFileSync(json,'not JSON');writeFileSync(doc,'bad');writeFileSync(custom,'unreadable by my hook')
  writeFileSync(join(root,'rows.json'),JSON.stringify({format:'json',records:'rows',identifier:'id',fields:{id:{type:'text',meaning:'Row ID'}}}))
  writeFileSync(join(root,'doc.mjs'),"export const contract={format:'md',summarize:x=>x};export function parse(bytes){if(new TextDecoder().decode(bytes)==='bad')throw Error('Bad outline');return {valid:true}}")
  writeFileSync(join(root,'custom.mjs'),"export function read(){throw Error('Custom bytes invalid')}export function write(bytes){return bytes}")
  for(const [id,path,source] of [
    ['list',json,{kind:'records-file',formats:['json'],contract:'rows.json'}],
    ['outline',doc,{kind:'document',formats:['md'],contract:'doc.mjs'}],
    ['custom',custom,{kind:'records-file',formats:['json'],contract:'rows.json',connector:'custom.mjs'}]
  ]){
    base.schema.sources[id]={title:id,meaning:id,access:'read',...source}
    base.workspace.bindings[id]={entryId:id,path,tested:true,access:'read'}
    base.schema.actions[id]={uses:[id],access:'read',inputs:{}}
  }
  const check=async()=>(await workspaceAction({...base,describe:true})).result
  const first=await check()
  expect(first.rename.available).toBe(true)
  expect(first.list).toMatchObject({available:false,code:'contract'})
  expect(first.outline).toMatchObject({available:false,code:'contract',reason:expect.stringContaining('Bad outline')})
  expect(first.custom).toMatchObject({available:false,code:'contract',reason:expect.stringContaining('Custom bytes invalid')})
  writeFileSync(doc,'valid')
  expect((await check()).outline.available).toBe(true)
})

test('keeps putting sources back after one put-back fails in a batch, and names which were and were not put back',async()=>{
  const calls=join(root,'calls.csv'),callsBefore='Id,Name\r\none,Call\r\n'
  writeFileSync(calls,callsBefore)
  base.schema.sources.calls={...base.schema.sources.people,title:'Calls'}
  base.schema.actions.rename.uses=['people','calls']
  base.workspace.bindings.calls={entryId:'calls1',path:calls,access:'read-write',tested:true}
  writeFileSync(join(root,'actions.mjs'),`export default {async rename({name}){return {plan:{people:[{op:'set',id:'one',fields:{name}}],calls:[{op:'set',id:'one',fields:{name}}]}}}}`)
  const { SourceChange } = await import('../sources/snapshots')
  const realFinish=SourceChange.prototype.finish
  const finish=vi.spyOn(SourceChange.prototype,'finish').mockImplementation(async function(){
    // The lines run on copies first; only the change to the real files fails.
    if(this.workspace.workspaceRoot!==root)return realFinish.call(this)
    // Both files are swapped in; then the history can't be written and, in that moment,
    // another app saves the calls file, so it can't be put back.
    writeFileSync(calls,'Id,Name\r\none,Saved elsewhere\r\n')
    throw Object.assign(new Error('The history could not be written.'),{code:'write-failed'})
  })
  let error
  try{await workspaceAction({...base,inputs:[base.input]})}catch(e){error=e}finally{finish.mockRestore()}
  expect(error).toMatchObject({code:'write-failed',details:{putBack:['people'],notPutBack:['calls']}})
  expect(error.message).toContain(say('actions.couldNotRestore',{sources:'calls'}))
  expect(readFileSync(file,'utf8')).toBe(original)
  expect(readFileSync(calls,'utf8')).toBe('Id,Name\r\none,Saved elsewhere\r\n')
  // The journal is kept so the next start can resolve what is left.
  expect(readdirSync(join(root,'.cooperate','sources','changes'))).toHaveLength(1)
})
