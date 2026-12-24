import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import process from 'node:process'
import {parse} from 'yaml'
import {recordsConnector} from '../../../extensionData/recordsConnector'
import {KeyedLock} from '../../../keyedLock'
import {interruptedSourceChanges,recoverInterruptedChange,SourceChange,type SourceActionWorkspace} from '../../snapshots'
import {recordSequences} from './recordSequences'
import type {CaseResult,CorpusEntry} from './shared.corpus'

const kinds={note:{fields:{name:{type:'text' as const,required:true,meaning:'Note name'}}}}
// The item's own records, as an action's change journal names them (snapshots.ts).
const workspace=(scratch:string):SourceActionWorkspace=>({workspaceRoot:scratch,itemId:'itm_5e1f2a',itemFolder:scratch,by:{kind:'agent',id:'agent_stress',name:'Stress agent'},
  bindings:{note:{entryId:'records_itm_5e1f2a',path:join(scratch,'records'),folder:true,tested:true}}})
function fixture(id:string,name:string){return '---\nkind: note\nid: '+id+'\nname: '+JSON.stringify(name)+'\n---\n'}
function independent(dir:string) {
  const rows=new Map<string,string>()
  for(const name of readdirSync(dir).filter(f=>f.endsWith('.md'))){
    const text=readFileSync(join(dir,name),'utf8')
    const record=parse(text.split(/^---$/m)[1])
    assert.equal(name,record.id+'.md');rows.set(record.id,record.name)
  }
  return rows
}
async function run({scratch,entry}:{scratch:string;entry:CorpusEntry}):Promise<CaseResult>{
  const dir=join(scratch,'records')
  mkdirSync(dir,{recursive:true})
  const engine=recordsConnector(scratch,kinds)
  if(entry.generated==='random'){
    const state=await recordSequences({write:steps=>engine.write(steps.map(step => {
      if (step.op === 'add') {
        const {id,...fields}=step.fields
        return {op:'add',kind:'note',id:String(id),fields}
      }
      return {...step,kind:'note'}
    }))},()=>independent(dir),20261126)
    return {status:'working',...state}
  }
  if(entry.generated==='crash'){
    const a=fixture('a','old A'),b=fixture('b','old B')
    writeFileSync(join(dir,'a.md'),a);writeFileSync(join(dir,'b.md'),b)
    const child=spawnSync(process.execPath,[process.argv[1],'--interrupt',scratch],{timeout:10_000,encoding:'utf8'})
    assert.equal(child.signal,'SIGKILL',child.stderr)
    // The next start settles the change the kill cut off, from its journal, as for a connected file.
    const pending=interruptedSourceChanges(scratch)
    assert.equal(pending.length,1)
    const settled=await recoverInterruptedChange(workspace(scratch),pending[0].change)
    assert.deepEqual(settled?.leftChanged,[])
    assert.equal(recordsConnector(scratch,kinds).read().length,2)
    assert.equal(readFileSync(join(dir,'a.md'),'utf8'),a)
    assert.equal(readFileSync(join(dir,'b.md'),'utf8'),b)
    return {status:'working'}
  }
  const count=100_000
  for(let n=0;n<count;n++)writeFileSync(join(dir,'n'+n+'.md'),fixture('n'+n,'Note '+n))
  const lock=new KeyedLock(), order:number[]=[]
  await Promise.all(Array.from({length:8},(_,n)=>lock.run('item',async()=>{
    const r=await engine.write([{op:'set',id:'n'+n,fields:{name:'Writer '+n}}]);assert.deepEqual(r.changed,['n'+n]);order.push(n)
  })))
  assert.deepEqual(order,[0,1,2,3,4,5,6,7])
  assert.equal(readdirSync(dir).length,count)
  for(let n=0;n<count;n++){
    const text=readFileSync(join(dir,'n'+n+'.md'),'utf8')
    if(n<8)assert.equal(parse(text.split(/^---$/m)[1]).name,'Writer '+n)
    else assert.equal(text,fixture('n'+n,'Note '+n))
  }
  return {status:'working',steps:8}
}
async function interrupt(scratch:string){
  const change=new SourceChange(workspace(scratch))
  await change.probe()
  const prepared=await recordsConnector(scratch,kinds).prepare([{op:'set',id:'a',fields:{name:'New A'}},{op:'set',id:'b',fields:{name:'New B'}}])
  let n=0
  // Killed as the second record goes into the journal: the first is already written.
  prepared.commit(undefined,(path,before,after)=>{change.beforeChild('note')(path,before,after);if(++n===2){
    assert.notEqual(readFileSync(join(scratch,'records','a.md'),'utf8'),fixture('a','old A'))
    process.kill(process.pid,'SIGKILL')
  }})
}
const result=process.argv[2]==='--interrupt'?interrupt(process.argv[3]):run(JSON.parse(readFileSync(0,'utf8')))
result.then(r=>process.stdout.write(JSON.stringify(r)??'')).catch(e=>{process.stderr.write(String(e));process.exitCode=1})
