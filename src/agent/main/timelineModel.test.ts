// Test Plan: agent-ui-redesign §5.2
import { expect, vi, test } from 'vitest'
import { timelineReason } from '../../main/chatTimeline'
import { askTimeline } from './timelineModel'
import type { Runtime } from '../../main/runtime/types'

const record = vi.hoisted(()=>vi.fn())
vi.mock('../../main/workspaceFileRuntime',()=>({}))
vi.mock('../../main/actorStore',()=>({actorStore:{}}))
const create = vi.fn()
vi.mock('../../main/agents/costs',()=>({costs:{recordAuxiliary:record}}))
vi.mock('./authManager',()=>({authManager:{connectionType:async()=> 'api_key'}}))
vi.mock('./piRpcClient',()=>({PiRpcClient:class {constructor(...args:unknown[]){ return create(...args) }}}))
const options={actorId:'actor',runtime:{} as Runtime,cwd:'/project',agentDir:'/profile',model:{provider:'p',model:'m'}}

test('T-I-26.1.19 tool-less one shot meters auxiliary usage even for a fast response',async()=>{
  let emit!: (event:unknown)=>void
  const stop=vi.fn(async()=>{})
  create.mockReturnValue({
    onEvent:(callback:typeof emit)=>{emit=callback;return ()=>{}},
    onExit:()=>()=>{},start:async()=>{},stop,
    getState:async()=>({model:{provider:'p',id:'m'}}),getAvailableModels:async()=>[{provider:'p',id:'m'}],
    prompt:async()=>emit({type:'agent_end',messages:[{role:'assistant',content:[{type:'text',text:'result'}]}]}),
    getSessionStats:async()=>({tokens:{input:4,output:2,total:6},cost:0.01}),
  })
  vi.stubEnv('CATE_E2E_TIMELINE','["bad"]')
  vi.stubEnv('CATE_E2E','0')
  try { await expect(askTimeline(options,'prompt')).resolves.toBe('result') } finally { vi.unstubAllEnvs() }
  expect(create.mock.calls[0][1]).toMatchObject({provider:'p',model:'m',args:expect.arrayContaining(['--no-tools','--no-session','--no-extensions','--no-skills'])})
  expect(record).toHaveBeenCalledWith('actor',{input:4,output:2,total:6,cost:0.01})
  expect(stop).toHaveBeenCalled()
})

test('scripts E2E answers only in test mode and repeats the last', async()=>{
  vi.stubEnv('CATE_E2E','1')
  vi.stubEnv('CATE_E2E_TIMELINE','["one","fail"]')
  try {
    for(const answer of ['one','fail','fail']) await expect(askTimeline(options,'prompt')).resolves.toBe(answer)
  } finally { vi.unstubAllEnvs() }
})

test.each([['No API key','no-key'],['Unknown model','model-gone'],['ECONNREFUSED','unreachable'],['timeout','no-answer'],['bad JSON','no-answer']])('T-U-26.1.90 reduces %s to a bounded code',(message,reason)=>{
  expect(timelineReason(new Error(message+' secret'))).toBe(reason)
})

test('rejects a removed model even when the CLI synthesized a matching state',async()=>{
  const prompt=vi.fn(async()=>{throw new Error()})
  create.mockReturnValue({
    onEvent:()=>()=>{},onExit:()=>()=>{},start:async()=>{},stop:async()=>{},prompt,
    getState:async()=>({model:{provider:'p',id:'m'}}),getAvailableModels:async()=>[],
    setModel:async()=>{throw new Error()},
  })
  await expect(askTimeline(options,'prompt')).rejects.toMatchObject({code:'modelGone'})
  expect(prompt).not.toHaveBeenCalled()
})
