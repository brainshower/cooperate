import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { CodingChatView } from './CodingChatView'
import { useCodingStore } from './codingStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { agentErrorText } from '../../shared/agentErrorMessage'
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useProvidersLoaded: () => true }))
vi.mock('../../renderer/lib/perf/perfClient', async original => ({ ...await original<typeof import('../../renderer/lib/perf/perfClient')>(), useRenderCount: () => {} }))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
const key='phase17-resend'
const originalModel={provider:'openai',model:'first',method:'api_key' as const}
const models=[{...originalModel,label:'First · API key'}, {provider:'anthropic',model:'second',method:'api_key' as const,label:'Second · API key'}]
let host:HTMLDivElement,root:Root
const noop=()=>{}
function View(){
 const [open,setOpen]=useState(false)
 return <CodingChatView agentKey={key} workspaceId="ws" rootPath="/repo" sessionReady readyTick={0} onSessionFile={noop} commands={[]} onSlashOpen={noop} modelPickerOpen={open} onModelPickerOpenChange={setOpen}
 composerExtras={{availableModels:models,refreshModels:noop,openProviderSettings:noop,worktrees:[],selectedWorktreeId:null,onPickWorktree:noop,onCreateWorktree:async()=>null,onCheckoutPr:async()=>null}}/>
}
beforeEach(()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}})
 vi.stubGlobal('IntersectionObserver',class{observe(){} disconnect(){}})
 useChatsStore.setState({chatsByRoot:{},loadedRoots:{}})
 useInterruptStore.setState({pending:[],resolvedIds:[]})
 useCodingStore.setState({panels:{}})
 useCodingStore.getState().init(key)
 useCodingStore.getState().setSessionReady(key,true)
 useCodingStore.getState().setModel(key,originalModel)
 useCodingStore.getState().loadMessages(key,[{type:'user',id:'earlier',text:'Do not resend this earlier message'}, {type:'assistant',id:'answer',text:'Earlier answer',streaming:false}, {type:'user',id:'failed-user',text:'Repeat this exact failed message'}, {type:'system',id:'failure',kind:'error',failureCode:'planLimit',text:agentErrorText('planLimit'),failingModel:originalModel}])
 Object.assign(window.electronAPI,{agentSetModel:vi.fn(async()=>{}),agentPrompt:vi.fn(async()=>{}),agentGetState:vi.fn(async()=>({})),agentListModels:vi.fn(async()=>models.map(m=>({...m,id:m.model,label:m.label.split(' · ')[0]}))),agentGetSessionStats:vi.fn(async()=>null),agentGetSlashCommands:vi.fn(async()=>[])})
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
})
afterEach(()=>{act(()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.restoreAllMocks()})
const button=(name:string)=>{const buttons=[...document.querySelectorAll('button')];const match=buttons.find(n=>n.textContent?.trim()===name);if(!match)throw new Error(name+' missing from '+JSON.stringify(buttons.map(n=>n.textContent)));return match}
async function open(){await act(async()=>root.render(<View/>));await act(async()=>button('Switch model').click());expect(document.querySelector('[data-browser-occluder] input')).not.toBeNull()}
test('phase17 T-I-157 Switch model opens the real picker and resends only the failed user message after setting the chosen model',async()=>{
 await open()
 expect(window.electronAPI.agentPrompt).not.toHaveBeenCalled()
 act(()=>button('anthropic1').click())
 await act(async()=>button('Second · API key').click())
 expect(window.electronAPI.agentSetModel).toHaveBeenCalledExactlyOnceWith(key,{provider:'anthropic',model:'second',method:'api_key',endpointName:undefined})
 expect(window.electronAPI.agentPrompt).toHaveBeenCalledExactlyOnceWith(key,'Repeat this exact failed message',undefined)
 expect(vi.mocked(window.electronAPI.agentSetModel).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(window.electronAPI.agentPrompt).mock.invocationCallOrder[0])
})
test('phase17 T-I-157 Escape without a pick preserves the model and does not resend, including a later ordinary model pick',async()=>{
 await open()
 act(()=>document.defaultView!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(document.querySelector('[data-browser-occluder] input')).toBeNull()
 expect(useCodingStore.getState().panels[key].model).toStrictEqual(originalModel)
 expect(window.electronAPI.agentSetModel).not.toHaveBeenCalled()
 expect(window.electronAPI.agentPrompt).not.toHaveBeenCalled()
 // A cancelled retry must not leak into a later, ordinary model change.
 await act(async()=>button('First · API key').click())
 act(()=>button('anthropic1').click())
 await act(async()=>button('Second · API key').click())
 expect(window.electronAPI.agentSetModel).toHaveBeenCalledOnce()
 expect(window.electronAPI.agentPrompt).not.toHaveBeenCalled()
})
