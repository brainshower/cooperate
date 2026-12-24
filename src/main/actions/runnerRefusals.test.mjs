import {expect, it, vi} from 'vitest'
import {ActionError, clock, runAction} from './runner'
import {sourceText} from '../sources/fileSafety'

// The runner's messages, read from the English resources.
const say = (key, params) => sourceText({ key: 'sources:actions.' + key, params })

const schema = {id:'account-list',actions:{show:{access:'read',uses:['people']}}}
const action = (overrides,go) => ({schema:{...schema,actions:{show:{...schema.actions.show,...overrides}}},code:{show:go}})
const source = (overrides={}) => ({
  spec:()=>({kind:'spreadsheet',file:'people.csv'}), read:()=>[{id:' Jane ',fields:{}}], check:()=>[], snapshot:()=>({jane:'before'}), ...overrides,
})
const call = (ext,input={},sources={people:source()},opts={}) => runAction(ext,'show',input,sources,opts)

it('keeps the caller’s local day and an explicit test day while reporting the UTC instant', () => {
  const instant=new Date('2026-12-01T00:30:04.005Z')
  instant.getTimezoneOffset=()=>180
  expect(clock(instant)).toEqual({now:'2026-12-01T00:30:04.005Z',today:'2026-11-30'})
  expect(clock(instant,'2024-01-01').today).toBe('2024-01-01')
})

it('refuses unknown actions, malformed inputs and missing choice fields before running code', async () => {
  const code=vi.fn()
  const ext=action({},code)
  await expect(runAction(ext,'absent',{},{})).rejects.toMatchObject({code:'not-found',message:say('noAction',{extension:'account-list',name:'absent'})})
  for (const raw of [null,42,[],false,'name']) await expect(call(ext,raw)).rejects.toMatchObject({code:'invalid-input',message:say('inputsNotObject')})
  const choices=action({inputs:{color:{type:'choice',from:'people.color'}}},code)
  await expect(call(choices,{color:'blue'})).rejects.toMatchObject({code:'invalid-input',message:say('noValueList',{input:'color',from:'people.color'})})
  await call(choices,{color:'blue'},{people:source({contract:{fields:{color:{allowed:['blue']}}}})})
  expect(code).toHaveBeenCalledTimes(1)
})

it('supports a connector identifier matcher, reports engine read errors and skips absent optional record inputs',async()=>{
  const reads=vi.fn().mockReturnValue([])
  const find=vi.fn(id=>id==='1-23')
  const ext=action({inputs:{book:{type:'record',in:'people'}}},()=>({result:'found'}))
  await call(ext,{}, {people:source({read:reads,find})})
  expect(reads).not.toHaveBeenCalled()
  expect((await call(ext,{book:'1-23'}, {people:source({read:reads,find})})).result).toBe('found')
  await expect(call(ext,{book:'123'},{people:source({read:reads,find})})).rejects.toMatchObject({code:'not-found',message:say('notInSource',{value:'123',source:'people'})})
  await expect(call(ext,{book:'1-23'},{})).rejects.toMatchObject({code:'invalid-input',message:say('unknownSource',{input:'book',source:'people'})})
  const problem=Object.assign(new Error('invalid bytes'),{code:'unreadable',details:{byte:2}})
  await expect(call(ext,{book:'1-23'},{people:source({read:()=>{throw problem}})})).rejects.toMatchObject({code:'unreadable',message:'invalid bytes',details:{byte:2}})
  const records=source({spec:()=>({kind:'records'}), read:()=>{throw Error('a record kind resolves its own ids')}})
  await expect(call(ext,{book:'caption'},{people:records})).resolves.toMatchObject({result:'found'})
})

it('keeps extension wording for its own declared errors and includes source names when a read changes externally', async()=>{
  const message='Jane already has an account.'
  const explicit=action({errors:{duplicate:'engine wording'}},()=>{throw new ActionError('duplicate',message,{field:'name'})})
  await expect(call(explicit)).rejects.toMatchObject({code:'duplicate',message,details:{field:'name'}})
  let available=false
  const unstable=source({snapshot:()=>{if(!available) throw new Error('gone');return {jane:'v2'}}})
  const read=action({},()=>{available=true;return {result:[]}})
  await expect(call(read,{}, {people:unstable})).rejects.toMatchObject({code:'changed-outside',details:{sources:['people']}})
})

it('explains plan-shape mistakes, missing target engines, skipped checks and writes that become a no-op',async()=>{
  const execute=(plan,sources={people:source()},options={})=>call(action({access:'write'},()=>({plan})),{},sources,options)
  for(const plan of [null,5,[]])await expect(execute(plan)).rejects.toMatchObject({code:'invalid-plan',message:say('planNotObject',{name:'show'})})
  await expect(execute({people:{}})).rejects.toMatchObject({code:'invalid-plan',message:say('planNotList',{name:'show',source:'people'})})
  for(const step of [null,{}, {op:'unsupported'}])await expect(execute({people:[step]})).rejects.toMatchObject({code:'invalid-plan',message:say('stepNoOp',{name:'show',source:'people'})})
  const set={op:'set',id:'jane',fields:{}}
  await expect(execute({third:[set]})).rejects.toMatchObject({code:'invalid-plan',message:say('undeclaredWrite',{name:'show',source:'third'})})
  await expect(execute({people:[set]},{})).rejects.toMatchObject({code:'invalid-plan',message:say('unconnectedWrite',{name:'show',source:'people'})})
  await expect(execute({people:[set]})).rejects.toMatchObject({code:'read-only',message:say('sourceReadOnly',{source:'people'})})
  const discard=vi.fn()
  const commit=vi.fn(()=>({changed:['jane']}))
  const skip=source({prepare:async()=>({commit,discard})})
  await expect(execute({people:[set]},{people:skip},{dryRun:true})).rejects.toMatchObject({code:'check-failed',message:say('dryRunUnchecked',{source:'people'})})
  expect(discard).toHaveBeenCalledOnce()
  expect(commit).not.toHaveBeenCalled()
  const noChange=source({prepare:async(steps,{verify})=>{verify({jane:'before'},['jane']);return {commit,discard}}})
  const output=await execute({people:[set]}, {people:noChange})
  expect(output.changed).toEqual(['people:jane'])
  await expect(output.undo()).rejects.toMatchObject({code:'not-undoable',message:say('cantPutBack',{source:'people'})})
})
