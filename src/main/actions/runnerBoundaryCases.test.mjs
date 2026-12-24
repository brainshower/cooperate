import { Buffer } from 'node:buffer'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { runAction, withDefaults, ActionError } from './runner'
import { interruptedSourceChanges, SourceChange } from '../sources/snapshots'
import { fingerprintOf, sourceText } from '../sources/fileSafety'
import { checkText } from '../../shared/extensionCheckText'

// The runner's messages, read from the English resources.
const say = (key, params) => sourceText({ key: 'sources:' + key, params })
import { withSourceHolds } from '../sources/hold'

const engine = (overrides={})=>({spec:()=>({}),read:()=>[],check:()=>[],snapshot:()=>({}),...overrides})
const extension=(code, declaration={})=>({schema:{id:'crm',actions:{go:{access:'write',uses:['people'],...declaration}}},code:{go:code}})
const go=(ext,src={},input={},opts={})=>runAction(ext,'go',input,src,opts)
let dir,file,workspace
beforeEach(()=>{
  dir=realpathSync(mkdtempSync(join(tmpdir(),'runner-boundaries-')))
  file=join(dir,'people.csv')
  writeFileSync(file,'old')
  workspace={workspaceRoot:dir,itemId:'item',itemFolder:join(dir,'item'),by:{kind:'user',through:'crm'},bindings:{people:{entryId:'entry',path:file,access:'read-write'}}}
})
afterEach(()=>{rmSync(dir,{recursive:true,force:true});vi.restoreAllMocks()})

it('rejects missing, different and read-only workspace bindings before code and permits a read-only binding for reads',async()=>{
  const code=vi.fn()
  const ext=extension(code)
  const src={people:engine({spec:()=>({target:file})})}
  const other=join(dir,'other.csv')
  writeFileSync(other,'')
  for(const [sources,binding] of [[{},workspace.bindings.people],[src,undefined],[src,{path:other}]]){
    await expect(go(ext,sources,{}, {workspace:{...workspace,bindings:{people:binding}}})).rejects.toMatchObject({code:'source-missing',message:say('actions.sourceGone',{source:'people'})})
  }
  const readonly={...workspace,bindings:{people:{...workspace.bindings.people,access:'read'}}}
  await expect(go(ext,src,{}, {workspace:readonly})).rejects.toMatchObject({code:'read-only',message:say('actions.connectedReadOnly',{source:'people'})})
  chmodSync(file,0o444)
  await expect(go(ext,src,{}, {workspace})).rejects.toMatchObject({code:'read-only-file'})
  expect(code).not.toHaveBeenCalled()
  const out=await go(extension(code,{access:'read'}),src,{}, {workspace:readonly})
  expect(out).toEqual({ok:true,action:'go',changed:[],result:undefined})
  await expect(runAction(ext,'absent',{},src,{workspace})).rejects.toMatchObject({code:'not-found',message:say('actions.noAction',{extension:'crm',name:'absent'})})
})

it('passes caller wait timeout and notification to the source hold',async()=>{
  let release
  const held=withSourceHolds([file],()=>new Promise(resolve=>{release=resolve}))
  await Promise.resolve()
  const waiting=vi.fn()
  try{
    await expect(go(extension(()=>{}),{people:engine({spec:()=>({target:file})})},{},{workspace,waitMs:-1,waiting})).rejects.toMatchObject({code:'busy'})
    expect(waiting).toHaveBeenCalledOnce()
  } finally{release();await held}
})

it('keeps explicit, optional and constant defaults alongside clock defaults',()=>{
  const inputs={x:{type:'text',default:'today'},n:{type:'number',default:3},absent:{type:'text'},date:{type:'date',default:'now'},day:{type:'date',default:'today'},literal:{type:'date',default:'2000-01-01'}}
  expect(withDefaults({inputs},{n:0},{today:'day',now:'instant'})).toStrictEqual({n:0,x:'today',date:'instant',day:'day',literal:'2000-01-01'})
})

it('validates every listed record with case and surrounding whitespace ignored and includes all usage mistakes',async()=>{
  const inputs={names:{type:'list',of:'record',in:'people'},free:{type:'list',of:'text'},n:{type:'number'},color:{type:'choice',allowed:['red']}}
  const code=vi.fn()
  const ext=extension(code,{inputs})
  const people=engine({read:()=>[{id:' a'},{id:' b  '}]})
  await go(ext,{people},{names:[' A',' B '],free:['z'],n:3,color:'red'})
  await expect(go(ext,{people},{names:['a','C']})).rejects.toMatchObject({code:'not-found',message:say('actions.notInSource',{value:'C',source:'people'})})
  await expect(go(ext,{people},{x:1,n:'x',color:'blue'})).rejects.toMatchObject({code:'invalid-input',message:`x: ${checkText('schema.notAnInput')}; n: ${checkText('schema.finiteNumber')}; color: ${checkText('schema.allowedChoice')}`})
  expect(code).toHaveBeenCalledTimes(1)
})

it('keeps explicitly thrown errors and maps an engine error to its declaration with all original diagnostic fields',async()=>{
  const code=vi.fn()
  const a=new ActionError('contract','engine wording',{field:'a'})
  code.mockImplementationOnce(()=>{throw a})
  await expect(go(extension(code))).rejects.toBe(a)
  const read=engine({read:()=>{throw a}})
  const ext=extension(code,{inputs:{p:{type:'record',in:'people'}},errors:{contract:'Fix your contact.'}})
  a.fromAction=false
  await expect(go(ext,{people:read},{p:'A'})).rejects.toMatchObject({code:'contract',message:'Fix your contact.',details:{field:'a',engine:'engine wording'}})
})

it('consults fallback choice contracts only for source-bound choices, including a missing source, field or field map',async()=>{
  const ext=extension(()=>{}, {inputs:{x:{type:'choice',from:'people.x'}}})
  for(const src of [{},{people:engine({contract:{}})},{people:engine({contract:{fields:{}}})}]){
    await expect(go(ext,src,{x:'x'})).rejects.toMatchObject({code:'invalid-input',message:say('actions.noValueList',{input:'x',from:'people.x'})})
  }
})

const steps=(op='add',id='x')=>[{op,id}]
const plans=(plan)=>extension(()=>({plan}))
it.each([
  [{a:'1',b:'2'},['x','y'],{unplanned:'a, b',missing:'x, y'}],
  [{x:'1',a:'2'},['x'],{unplanned:'a',missing:'-'}],
  [{},['x'],{unplanned:'-',missing:'x'}],
])('reports precise missing and unplanned IDs during copy verification %#',async(after,ids,message)=>{
  const people=engine({prepare:async(_,o)=>o.verify(after,ids)})
  await expect(go(plans({people:steps()}),{people})).rejects.toMatchObject({code:'check-failed',message:say('actions.unplannedChange',{source:'people',...message})})
})

it('allows no-op positional sets and infers record kinds only when absent',async()=>{
  const people=engine({spec:()=>({kind:'records'}),prepare:async(s,{verify})=>{
    expect(s.map(step=>step.kind)).toEqual(['people','given'])
    verify({},['anonymous'])
    return {commit:()=>({}),discard(){}}
  }})
  expect((await go(plans({people:[{op:'set',row:3},{op:'add',kind:'given'}]}),{people})).changed).toEqual([])
})

it('supports a write-only connector and rejects a skipped working snapshot',async()=>{
  const write=vi.fn((_,{verify})=>{verify({},[]);return {changed:[]}})
  const people=engine({spec:()=>({target:file}),write})
  const ext=plans({people:steps('set')})
  expect((await go(ext,{people})).changed).toEqual([])
  expect(write.mock.instances[0]).toBe(people)
  await expect(go(ext,{people},{},{workspace})).rejects.toMatchObject({code:'check-failed',message:say('actions.skippedSnapshot',{source:'people'})+' '+say('actions.couldNotRestore',{sources:'people'}),details:{putBack:[],notPutBack:['people']}})
})

it('T-U-035 after the swap, the same problem with another value is a new problem; with the same value, or with no one value to compare, it is not',async()=>{
  const problem={id:'x',field:'n',problem:'not a number'}
  const run=async(before,after,problemsAfter=[problem],problems=[problem])=>{
    let landed=false
    const prepare=async(_,{verify})=>{verify(after,['x']);return {commit(){landed=true;return {}},discard(){}}}
    return go(plans({people:steps('set')}),{people:engine({snapshot:()=>landed?after:before,prepare,check:()=>landed?problemsAfter:problems})}).then(()=>'written',e=>e.code)
  }
  const row=fields=>({x:JSON.stringify(fields)})
  expect(await run(row({n:'abc'}),row({n:'xyz'}))).toBe('contract')
  expect(await run(row({n:['a']}),row({n:['b']}))).toBe('contract')
  expect(await run(row({n:'abc',m:1}),row({n:'abc',m:2}))).toBe('written')
  expect(await run(row({m:1}),row({m:2}))).toBe('written')
  // A snapshot that isn't the record's fields, and rows that shared the id before, hold no one value.
  expect(await run({x:'text abc'},{x:'text xyz'})).toBe('written')
  expect(await run({x:'"abc"'},{x:'null'})).toBe('written')
  expect(await run({x:JSON.stringify([{n:'abc'},{n:1}])},row({n:'abc'}))).toBe('written')
  expect(await run(row({n:'abc'}),{x:JSON.stringify([{n:'abc'},{n:1}])})).toBe('contract')
  const length={...problem,field:'length'}
  expect(await run({x:JSON.stringify([{length:'a'},{}])},row({length:'a'}),[length],[length])).toBe('written')
  const whole={id:'x',problem:'two of them'}
  expect(await run(row({n:1}),row({n:2}),[whole],[whole])).toBe('written')
})

it('measures mismatches after commit, keeps exact previous contract problems and reports only newly introduced ones',async()=>{
  const restore=vi.fn()
  let landed=false
  const prepare=async(_,{verify})=>{ verify({x:'yes'},['x']);return {commit(){landed=true;return {restore}},discard(){}}}
  const people=engine({snapshot:()=>landed?{a:'unexpected',b:'unexpected'}:{},prepare})
  await expect(go(plans({people:steps()}),{people})).rejects.toMatchObject({code:'check-failed',message:say('actions.writtenDiffers',{source:'people',records:'a, b, x'})+' '+say('actions.putBack')})
  landed=false
  const old={id:'x',field:'name',problem:'empty'}
  const fresh=['id','field','problem'].map(k=>({...old,[k]:'changed'}))
  const check=vi.fn(options=>{expect(options).toEqual({remember:false});return landed?[old,...fresh]:[old]})
  const src=engine({snapshot:()=>landed?{x:'yes'}:{},prepare,check})
  const problem=await go(plans({people:steps()}),{people:src}).catch(e=>e)
  expect(problem).toMatchObject({code:'contract',message:say('actions.breaksContract',{source:'people'})+' '+say('actions.putBack'),details:{0:fresh[0],1:fresh[1],2:fresh[2],putBack:['people']}})
  expect(problem.details[3]).toBeUndefined()
})

it('probes before preparing, prunes only after success, and calls discard when no swaps landed',async()=>{
  const probe=vi.spyOn(SourceChange.prototype,'probe')
  const prune=vi.spyOn(SourceChange.prototype,'prune')
  const discard=vi.spyOn(SourceChange.prototype,'discard')
  const people=engine({spec:()=>({target:file}),prepare:async()=>{expect(probe).toHaveBeenCalledOnce();throw new ActionError('contract','refused')}})
  await expect(go(plans({people:steps()}),{people},{},{workspace})).rejects.toMatchObject({code:'contract',message:'refused',details:undefined})
  expect(discard).toHaveBeenCalledOnce()
  expect(prune).not.toHaveBeenCalled()
})

it('uses each connector’s physical file identity when deciding prepare vs commit order',async()=>{
  const exercise=async(specs,expected)=>{
    const events=[]
    const src=Object.fromEntries(Object.entries(specs).map(([id,spec])=>[id,engine({spec:()=>spec,prepare:async(steps,{verify})=>{
      events.push('prepare '+id); verify({},[])
      return {discard:()=>events.push('discard '+id),commit:()=>{events.push('commit '+id);return {changed:['n'],restore:()=>events.push('restore '+id)}}}
    }})]))
    const plan=Object.fromEntries(Object.keys(src).map(id=>[id,id==='empty'?[]:steps('set','n')]))
    const ext=extension(()=>({plan,result:42}),{uses:Object.keys(src)})
    const preview=await go(ext,src,{}, {dryRun:true})
    expect(preview).toStrictEqual({ok:true,action:'go',changed:[],result:42,plan})
    expect(events).toEqual(['prepare a','prepare b','discard a','discard b'])
    events.length=0
    const written=await go(ext,src)
    expect(written.changed).toEqual(['a:n','b:n'])
    expect(events).toEqual(expected)
    await written.undo()
    expect(events.slice(-2)).toEqual(['restore b','restore a'])
  }
  const shared=['prepare a','commit a','prepare b','commit b']
  const different=['prepare a','prepare b','commit a','commit b']
  await exercise({a:{target:'/a',path:'/c'},b:{target:'/b',path:'/c'},empty:{}},different)
  await exercise({a:{path:'/c'},b:{path:'/c'},empty:{}},shared)
  await exercise({a:{kind:'r',file:'same'},b:{kind:'r',file:'same'},empty:{}},shared)
  await exercise({a:{kind:'r'},b:{kind:'r'},empty:{}},different)
})

it('puts every landed source back in reverse order, continues after restore failure, and discards unlanded copies',async()=>{
  const events=[]
  const names=['a','b','c','d']
  const src=Object.fromEntries(names.map(id=>[id,engine({spec:()=>({path:id}),prepare:async(_,{verify})=>{
    verify({},[])
    return {discard:()=>events.push('discard '+id),commit:()=>{
      if(id==='d') throw new ActionError('contract','refused',{field:'key'})
      return {changed:[],restore:()=>{events.push('restore '+id);if(id==='b')throw Error('busy')}}
    }}
  }})]))
  const ext=extension(()=>({plan:Object.fromEntries(names.map(id=>[id,steps()]))}),{uses:names})
  await expect(go(ext,src)).rejects.toMatchObject({code:'contract',message:'refused '+say('actions.couldNotRestore',{sources:'b'}),details:{field:'key',putBack:['c','a'],notPutBack:['b']}})
  expect(events).toEqual(['discard d','restore c','restore b','restore a'])
})

it('detects changes between distinct snapshot failures, including an engine changing its error code',async()=>{
  let pass=false
  const people=engine({snapshot:()=>{throw pass?Object.assign(Error('same'),{code:'different'}):Error('same')}})
  const other=engine({snapshot:()=>({id:pass?'b':'a'})})
  const read=extension(()=>{pass=true},{access:'read'})
  await expect(go(read,{people,other})).rejects.toMatchObject({code:'changed-outside',message:say('actions.changedItself',{name:'go',sources:'people, other'}),details:{sources:['people','other']}})
})

it('accepts an empty plan from a read and rejects a read intending changes',async()=>{
  const idle=extension(()=>({plan:{people:[]}}),{access:'read'})
  expect((await go(idle)).changed).toEqual([])
  await expect(go(extension(()=>({plan:{people:steps()}}),{access:'read'}))).rejects.toMatchObject({code:'read-only',message:say('actions.readPlannedWrites',{name:'go'})})
})

it('finishes and prunes a journaled write, shares the hold while undoing and rejects a missing change',async()=>{
  const {csvConnector}=await import('../sources/engines/csv/csvConnector')
  writeFileSync(file,'Id,Name\r\na,Ann\r\n')
  const contract={format:'csv',headerRow:1,identifier:'id',fields:{id:{column:'Id',type:'text'},name:{column:'Name',type:'text'}}}
  const ext=plans({people:[{op:'set',id:'a',fields:{name:'Anna'}}]})
  const prune=vi.spyOn(SourceChange.prototype,'prune')
  const result=await go(ext,{people:csvConnector(file,contract)},{},{workspace})
  expect(prune).toHaveBeenCalledOnce()
  expect(result).toStrictEqual({ok:true,action:'go',result:undefined,changed:['people:a'],change:expect.stringMatching(/^ch_/)})
  let release
  const held=withSourceHolds([file],()=>new Promise(resolve=>{release=resolve}))
  await Promise.resolve()
  const waiting=vi.fn()
  try{
    await expect(runAction(ext,'undo',{change:result.change},{},{workspace,waitMs:-10,waiting})).rejects.toMatchObject({code:'busy'})
    expect(waiting).toHaveBeenCalledOnce()
  } finally {release();await held}
  await expect(runAction(ext,'undo',{}, {},{workspace})).rejects.toMatchObject({code:'expired',message:say('undo.expired')})
})

it('preserves a non-engine exception and the identity of a connector ActionError',async()=>{
  const thrown=new ActionError('contract','bad data')
  const read=extension(()=>{},{inputs:{person:{type:'record',in:'people'}}})
  for(const error of [thrown,null,Error('disk went away')]){
    const people=engine({read(){throw error}})
    await expect(go(read,{people},{person:'x'})).rejects.toBe(error)
  }
})

it('keeps the unchanged row exception restricted to positional sets',async()=>{
  const run=(steps)=>go(plans({people:steps}),{people:engine({prepare:(_,{verify})=>{verify({},['x']);return {commit:()=>({changed:[]}),discard(){}}}})})
  await expect(run([{op:'remove',row:3}])).rejects.toMatchObject({code:'check-failed',message:say('actions.unplannedChange',{source:'people',unplanned:'-',missing:'x'})})
  await expect(run([{op:'add',id:'x'}])).rejects.toMatchObject({code:'check-failed'})
  await expect(run([{op:'set',id:'X'}])).resolves.toHaveProperty('ok',true)
  await expect(run([{op:'set',id:'elsewhere'}])).rejects.toMatchObject({code:'check-failed'})
})

it('skips an explicitly null optional reference and reports distinct engine conditions even with the same error message',async()=>{
  const read=vi.fn()
  await go(extension(()=>{}, {inputs:{p:{type:'record',in:'people'}}}),{people:engine({read})},{p:null})
  expect(read).not.toHaveBeenCalled()
  let code='busy'
  const people=engine({snapshot:()=>{throw Object.assign(Error('unavailable'),{code})}})
  const changed=extension(()=>{code='unreadable'})
  changed.isolated=true
  await expect(go(changed,{people})).rejects.toMatchObject({code:'changed-since',message:say('actions.changedWhileReading'),details:{sources:['people']}})
})

it('applies declared wording to underlying engine errors at the action boundary',async()=>{
  const engineError=Object.assign(Error('physical row 12'),{code:'contract',details:{row:12}})
  const ext=extension(()=>{throw engineError},{errors:{contract:'Check the required contact fields.'}})
  await expect(go(ext)).rejects.toMatchObject({code:'contract',message:'Check the required contact fields.',details:{row:12,engine:'physical row 12'}})
})

it('requires verification even when the connector commits an empty snapshot, and discards only unswapped sources',async()=>{
  for(const landed of [{},{unexpected:'change'}]){
    let swapped=false
    const discard=vi.fn(), restore=vi.fn()
    const people=engine({snapshot:()=>swapped?landed:{},prepare:()=>({commit:()=>{swapped=true;return {restore}},discard})})
    await expect(go(plans({people:steps()}),{people})).rejects.toMatchObject({code:'check-failed',message:say('actions.neverChecked',{source:'people'})+' '+say('actions.putBack')})
    expect(restore).toHaveBeenCalledOnce()
    expect(discard).not.toHaveBeenCalled()
  }
  const people=engine({prepare:(_,{verify})=>{verify({},[]);return {commit:()=>undefined,discard(){}}}})
  expect((await go(plans({people:steps('set')}),{people})).changed).toEqual([])
})

it.each([[true,['a','b']],[false,[]]])('retains the recovery journal when multiple already committed files cannot be restored, and only then (held by another app: %s)',async(held,left)=>{
  const names=['a','b','c']
  const fail=vi.spyOn(SourceChange.prototype,'discard')
  const bindings={}
  const src=Object.fromEntries(names.map(id=>{
    const path=join(dir,id+'.csv')
    writeFileSync(path,id)
    bindings[id]={path,entryId:'entry_'+id}
    // The engine gives no way back: the real snapshot store is what can put its file back.
    const c=engine({spec:()=>({target:path}),prepare:async(_,{verify})=>{
      verify({},[])
      return {discard(){},commit(beforeSwap){
        if(id==='c') {
          if(held)for(const name of ['a','b'])writeFileSync(join(dir,'~$'+name+'.csv'),'')
          throw new ActionError('contract','refused')
        }
        const before=Buffer.from(id),after=Buffer.from(id+'!')
        beforeSwap(path,{bytes:before,fp:fingerprintOf(before)},fingerprintOf(after))
        writeFileSync(path,after)
        return {changed:[]}
      }}
    }})
    return [id,c]
  }))
  const ext=extension(()=>({plan:Object.fromEntries(names.map(id=>[id,steps('set')]))}),{uses:names})
  await expect(go(ext,src,{}, {workspace:{...workspace,bindings}})).rejects.toMatchObject({code:'contract',
    message:'refused '+(held?say('actions.couldNotRestore',{sources:left.join(', ')}):say('actions.putBack')),
    details:{putBack:held?[]:['b','a'],notPutBack:left}})
  expect(names.map(id=>readFileSync(join(dir,id+'.csv'),'utf8'))).toEqual(held?['a!','b!','c']:['a','b','c'])
  expect(fail).toHaveBeenCalledTimes(held?0:1)
  expect(interruptedSourceChanges(dir)).toHaveLength(held?1:0)
})

it('treats a connector without its approved path as disconnected, before opening any file',async()=>{
  const code=vi.fn()
  await expect(go(extension(code),{people:engine()},{},{workspace})).rejects.toMatchObject({
    code:'source-missing',message:say('actions.sourceGone',{source:'people'}),
  })
  expect(code).not.toHaveBeenCalled()
})
