// Test Plan: extension-sources §4.10.3
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, expect, vi, test } from 'vitest'
import { englishT } from '../../shared/i18n'
import { checkSkillTrials, skillTrialFixture, type TrialSession } from './skillTrials'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import { checkExtensionSkills } from '../../shared/extensionSkills'

let root=''
const content='---\nname: follow-ups\ndescription: When logging a call.\n---\nChange data only through the extension’s actions.'
const spec={folder:'skills/follow-ups',for:['log-call'],trials:[{request:'Log the first call',expect:['log-call']},{request:'Log another call',expect:['log-call']}]}
const action={title:'Log call',access:'write' as const,description:'Log one call',uses:['call'],inputs:{name:{type:'text' as const,meaning:'Who',required:true}},returns:{type:'nothing' as const,meaning:'Logged'}}
async function prepare(){
  root=await mkdtemp(path.join(os.tmpdir(),'skill-trials-test-'));await mkdir(path.join(root,spec.folder),{recursive:true})
  await writeFile(path.join(root,spec.folder,'SKILL.md'),content)
  const problems:string[]=[]
  const skills=checkExtensionSkills([spec],'crm',{'log-call':action},[],{fileExists:()=>true,dirExists:()=>true,readText:()=>content},(_p,m)=>problems.push(m))
  expect(problems).toStrictEqual([])
  return {id:'crm',name:'CRM',whenToUse:'Log calls',panels:[],cateApi:[],reads:[],changes:[],data:{formatVersion:1,newItemsIn:'workspace',itemKinds:{},recordKinds:{},settings:{}},skills,actions:{'log-call':action}} satisfies ExtensionDeclaration
}
afterEach(async()=>{if(root)await rm(root,{recursive:true,force:true});root=''})
test('T-U-123 starts a fresh trial for every request and validates observed calls before previewing them',async()=>{
  const schema=await prepare()
  const run=vi.fn<TrialSession>(async(request,skill,text,call)=>{
    expect(skill.name).toBe('follow-ups');expect(text).toContain('only through')
    await call('log-call',{name:'June'});return 'Preview for '+request
  })
  const preview=vi.fn(async()=>({ok:true,plan:{}}))
  const results=await checkSkillTrials(schema,root,run,preview)
  expect(run).toHaveBeenCalledTimes(2)
  expect(preview).toHaveBeenCalledTimes(2)
  expect(results.map(r=>r.request)).toStrictEqual(spec.trials.map(t=>t.request))
  expect(results[0]).toMatchObject({sample:'Preview for Log the first call',calls:[{action:'log-call',input:{name:'June'}}]})
  await checkSkillTrials(schema,root,run,preview)
  expect(run).toHaveBeenCalledTimes(4)
})
test('T-U-124 identifies a wrong action or input, even if the agent declares the trial successful',async()=>{
  const schema=await prepare()
  for(const [name,input,reason] of [['log-call',{},'required'],['delete-call',{},'Unknown action']] as const){
    const preview=vi.fn()
    await expect(checkSkillTrials(schema,root,async(_r,_s,_t,call)=>{await call(name,input);return 'Success'},preview)).rejects.toThrow(reason)
    expect(preview).not.toHaveBeenCalled()
  }
  const problems:string[]=[]
  const old=content+'\nUse `cooperate crm removed-action --wrong-input x` on source `absent`.'
  checkExtensionSkills([{...spec,for:['removed-action'],trials:[{request:'Do it',expect:['removed-action']}]}],'crm',{'log-call':action},[],{fileExists:()=>true,dirExists:()=>true,readText:()=>old},(_p,m)=>problems.push(m))
  for(const token of ['removed-action','wrong-input','absent'])expect(problems.join(' ')).toContain(token)
})

test('T-U-123 accepts an ancillary read and three writes for a three-note request, but refuses missing or unexpected writes',async()=>{
  const schema = await prepare()
  const declaration: ExtensionDeclaration = {...schema, actions:{
    'list-notes':{...action,access:'read',inputs:{}},
    'add-note':action,
    'delete-note':action
  },skills:[{...schema.skills![0],for:['add-note'],trials:[{request:'Add three notes in different colors',expect:['add-note']}]}]}
  const trial = (actions:string[]) => checkSkillTrials(declaration,root,async(_request,_skill,_text,call)=>{
    for (const name of actions) await call(name,name === 'list-notes' ? {} : {name:'Note'})
    return 'Previewed.'
  }, async()=>({ok:true}))
  await expect(trial(['list-notes','add-note','add-note','add-note'])).resolves.toHaveLength(1)
  await expect(trial(['list-notes'])).rejects.toThrow(englishT('extensions:skillTrials.expected', { expected: 'add-note', actual: 'list-notes' }))
  await expect(trial(['add-note','delete-note'])).rejects.toThrow('delete-note')
})

test('T-U-123 selects named fixtures and accepts JSONC, YML and Markdown folders',async()=>{
  await prepare()
  for(const name of ['authors.jsonc','books.jsonc','reading.yml']) await writeFile(path.join(root,name),'')
  await mkdir(path.join(root,'notes'))
  const source={title:'Reading',meaning:'Library records',contract:'contract.json',access:'read-write' as const}
  const records={...source,kind:'records-file' as const,formats:['json','yaml'] as Array<'json'|'yaml'>}
  await expect(skillTrialFixture(root,'authors',records)).resolves.toBe(path.join(root,'authors.jsonc'))
  await expect(skillTrialFixture(root,'reading',records)).resolves.toBe(path.join(root,'reading.yml'))
  await expect(skillTrialFixture(root,'unknown',records)).resolves.toBeUndefined()
  await expect(skillTrialFixture(root,'notes',{...source,kind:'markdown-folder'})).resolves.toBe(path.join(root,'notes'))
})
