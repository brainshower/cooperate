import fs from 'node:fs'
import { afterEach, expect, vi, test } from 'vitest'
import {createActorStore} from '../../main/actorStore'
import {createCosts} from '../../main/agents/costs'
import {encodePromptedText} from '../../shared/contextCapture'
import {startAutomaticNaming} from './agentNaming'
import type {Runtime} from '../../main/runtime/types'
import { makeTestTemp } from '../../test/testTempFolder'
const dirs:string[]=[]
afterEach(()=>{vi.useRealTimers();for(const dir of dirs.splice(0)) fs.rmSync(dir,{recursive:true,force:true})})
function fixture() {
  const dir=makeTestTemp('naming-');dirs.push(dir)
  const registry=createActorStore({dir});registry.initializeProcess('Matt')
  const actor=registry.registerPi('ws','cate-direct:a',undefined,{naming:{source:'default',status:'ready'}})
  let event:(value:Record<string,unknown>)=>void=()=>{}
  const offEvent=vi.fn(),offExit=vi.fn()
  const client={start:vi.fn(async()=>{}),stop:vi.fn(async()=>{}),prompt:vi.fn(async(_message:string)=>{}),getSessionStats:vi.fn(async()=>({tokens:{input:10,output:2,total:12},cost:0.02})),
    onEvent:vi.fn((listener:typeof event)=>{event=listener;return offEvent}),onExit:vi.fn(()=>offExit)}
  const meter=createCosts(),createClient=vi.fn(()=>client)
  const input={actorId:actor.id,runtime:{id:'local'} as Runtime,cwd:'/repo',agentDir:'/repo/.cooperate/agent',model:{provider:'faux',model:'chosen'},message:'Investigate Cate sidebar'}
  const deps={registry,meter,createClient,connectionType:vi.fn(async()=> 'api_key' as const)}
  const reply=(text='Cate Investigation')=>event({type:'agent_end',messages:[{role:'assistant',content:[{type:'text',text}]}]})
  return {registry,actor,client,meter,input,deps,reply,offEvent,offExit}
}
test('runs a separate ephemeral request with the selected model and records its usage',async()=>{
  const h=fixture(),task=startAutomaticNaming(h.input,h.deps)!
  await vi.waitFor(()=>expect(h.client.prompt).toHaveBeenCalledOnce())
  expect(h.deps.createClient).toHaveBeenCalledWith(h.input.runtime,expect.objectContaining({provider:'faux',model:'chosen',env:{PI_CODING_AGENT_DIR:h.input.agentDir},args:expect.arrayContaining(['--no-tools','--no-extensions','--no-session','--no-context-files'])}))
  h.reply();await task.done
  expect(h.registry.getActor(h.actor.id)).toMatchObject({displayName:'Cate Investigation',naming:{source:'generated',status:'complete',usage:{input:10,output:2,total:12,cost:0.02}}})
  expect(h.meter.sum([h.registry.getActor(h.actor.id)!]).total).toBe(12)
  expect(h.registry.listActors().filter(actor => actor.kind === 'agent')).toHaveLength(1)
  expect(h.client.stop).toHaveBeenCalled();expect(h.offEvent).toHaveBeenCalledOnce();expect(h.offExit).toHaveBeenCalledOnce()
  expect(startAutomaticNaming(h.input,h.deps)).toBeUndefined()
})
test('does not overwrite a manual rename or pass injected context to the naming request',async()=>{
  const h=fixture();h.input.message=encodePromptedText('Investigate Cate sidebar',[{capturedAt:'2026-10-06T12:00:00Z',path:[{kind:'workspace',id:'ws',label:'SECRET CONTEXT'}],rendering:{windowId:1,panel:null,location:null}}])
  const task=startAutomaticNaming(h.input,h.deps)!
  await vi.waitFor(()=>expect(h.client.prompt).toHaveBeenCalledOnce())
  expect(h.client.prompt.mock.calls[0][0]).not.toContain('SECRET CONTEXT')
  h.registry.renameAsHuman('human:process',h.actor.id,'My Investigator')
  h.reply();await task.done
  expect(h.registry.getActor(h.actor.id)?.displayName).toBe('My Investigator')
  expect(h.meter.sum([h.registry.getActor(h.actor.id)!]).total).toBe(12)
})
test('times out after 30 seconds, cleans up and never retries',async()=>{
  vi.useFakeTimers();const h=fixture(),task=startAutomaticNaming(h.input,h.deps)!
  await vi.advanceTimersByTimeAsync(30_000);await task.done
  expect(h.registry.getActor(h.actor.id)).toMatchObject({displayName:h.actor.displayName,naming:{status:'failed'}})
  expect(h.client.stop).toHaveBeenCalled()
  expect(startAutomaticNaming(h.input,h.deps)).toBeUndefined()
  h.reply('Late result');expect(h.registry.getActor(h.actor.id)?.displayName).toBe(h.actor.displayName)
})
test('retains the temporary identity for invalid output and on cancellation',async()=>{
  for(const mode of ['invalid','cancel']) {
    const h=fixture(),task=startAutomaticNaming(h.input,h.deps)!
    await vi.waitFor(()=>expect(h.client.prompt).toHaveBeenCalledOnce())
    if(mode==='invalid') h.reply('Here is a name:\nCate Investigation')
    else task.cancel()
    await task.done
    expect(h.registry.getActor(h.actor.id)).toMatchObject({displayName:h.actor.displayName,naming:{status:'failed'}})
    expect(h.client.stop).toHaveBeenCalled()
  }
})

test('attributes OAuth tokens without displaying API-key dollar estimates', async () => {
  const h = fixture()
  h.deps.connectionType.mockResolvedValue('oauth' as never)
  const task = startAutomaticNaming(h.input, h.deps)!
  await vi.waitFor(() => expect(h.client.prompt).toHaveBeenCalledOnce())
  h.reply(); await task.done
  expect(h.registry.getActor(h.actor.id)?.naming?.usage).toStrictEqual({ input: 10, output: 2, total: 12 })
  expect(h.meter.stats(h.registry.getActor(h.actor.id)!)).not.toHaveProperty('cost')
})

test('retains the temporary name and releases subscriptions when transport startup fails', async () => {
  const h = fixture()
  h.client.start.mockRejectedValueOnce(new Error('Provider unavailable'))
  const task = startAutomaticNaming(h.input, h.deps)!
  await task.done
  expect(h.registry.getActor(h.actor.id)).toMatchObject({ displayName: h.actor.displayName, naming: { status: 'failed' } })
  expect(h.client.prompt).not.toHaveBeenCalled()
  expect(h.client.stop).toHaveBeenCalled()
  expect(h.offEvent).toHaveBeenCalledOnce()
  expect(h.offExit).toHaveBeenCalledOnce()
})
