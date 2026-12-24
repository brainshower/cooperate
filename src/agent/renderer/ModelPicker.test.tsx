import React from 'react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { ChatComposer } from '../../renderer/chat/ChatComposer'
import { useComposerModels } from '../../renderer/chat/useComposerModels'
import { useUIStore } from '../../renderer/stores/uiStore'
import type { CodingModelDescriptor } from '../../shared/types'
import { ModelLabel, ModelPickerDropdown } from './ModelPicker'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mouseClick = (element: HTMLElement): void => {
  act(() => {
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

const Harness: React.FC = () => {
  const [open, setOpen] = React.useState(false)
  return (
    <div>
      <button type="button" onClick={() => setOpen((value) => !value)}>Select model</button>
      {open && (
        <ModelPickerDropdown
          models={[{ provider: 'openai', model: 'gpt-test' }]}
          selected={null}
          onPick={() => setOpen(false)}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

describe(ModelPickerDropdown, () => {
  it('stays closed when its selector button is clicked a second time', () => {
    act(() => root.render(<Harness />))
    const selector = host.querySelector('button') as HTMLButtonElement

    mouseClick(selector)
    expect(host.querySelector('input[placeholder="Search models"]')).toBeTruthy()

    mouseClick(selector)
    expect(host.querySelector('input[placeholder="Search models"]')).toBeNull()
  })
})


const descriptor=(provider:string,label:string,method:CodingModelDescriptor['method'],endpointName?:string):CodingModelDescriptor=>({provider,id:provider==='openai'||provider==='openai-codex'?'gpt-model':`${provider}-model`,label,method,endpointName,contextWindow:1000,reasoning:false})
const findButton=(label:string)=>[...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent===label)!
const searchModels=()=>act(()=>{const input=document.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'model');input.dispatchEvent(new Event('input',{bubbles:true}))})
test('phase17 T-I-152 real composer entries and closed selections show payment methods, distinguish OpenAI methods, and refresh Anthropic without losing models',async()=>{
 let changed!:()=>void
 const descriptors=[descriptor('anthropic','Claude model','oauth'),descriptor('openai-codex','GPT model','oauth'),descriptor('openai','GPT model','api_key'),descriptor('github-copilot','Copilot model','oauth'),descriptor('groq','Llama model','api_key'),descriptor('local','Local model','custom','Local endpoint')]
 const list=vi.fn(async()=>descriptors)
 Object.assign(window,{electronAPI:{agentListModels:list,onAuthChanged:(callback:()=>void)=>{changed=callback;return()=>{}}}})
 const picked=vi.fn()
 function Composer(){
  const {models}=useComposerModels()
  const [selected,setSelected]=React.useState<{provider:string;model:string}|null>(null)
  return <ChatComposer draft="" onChange={()=>{}} onSubmit={()=>{}} onStop={()=>{}} running={false} disabled={false} models={models} selectedModel={selected} onPickModel={model=>{picked(model);setSelected(model)}}/>
 }
 await act(async()=>root.render(<Composer/>))
 for(const [provider,label] of [['openai-codex','GPT model · ChatGPT subscription'],['openai','GPT model · API key'],['github-copilot','Copilot model · GitHub Copilot'],['groq','Llama model · API key'],['local','Local model · Local endpoint'],['anthropic','Claude model · Claude subscription']]){
  const pill=host.querySelector<HTMLButtonElement>('button[data-testid="composer-model"]')!
  mouseClick(pill);searchModels()
  expect(findButton('GPT model · ChatGPT subscription')).toBeTruthy();expect(findButton('GPT model · API key')).toBeTruthy()
  const choice=findButton(label);expect(choice,label).toBeTruthy();mouseClick(choice)
  expect(pill.textContent).toBe(label)
  expect(picked.mock.lastCall?.[0]).toMatchObject({provider,method:descriptors.find(model=>model.provider===provider)!.method})
 }
 descriptors[0]={...descriptors[0],method:'api_key'}
 await act(async()=>changed())
 expect(findButton('Claude model · API key')).toBeTruthy()
 mouseClick(findButton('Claude model · API key'));searchModels()
 for(const label of ['Claude model · API key','GPT model · ChatGPT subscription','GPT model · API key','Copilot model · GitHub Copilot','Llama model · API key','Local model · Local endpoint'])expect(findButton(label),label).toBeTruthy()
})
test('phase17 T-I-153 no providers overrides a stale composer selection and offers exactly one Connect footer to Connections',()=>{
 const open=vi.spyOn(useUIStore.getState(),'openSettings')
 act(()=>root.render(<ChatComposer draft="" onChange={()=>{}} onSubmit={()=>{}} onStop={()=>{}} running={false} disabled={false} models={[]} selectedModel={{provider:'old',model:'old-model'}} onPickModel={()=>{}} onManageModels={()=>{}}/>))
 expect(host.textContent).not.toContain('old-model')
 mouseClick(findButton('Connect a model'))
 const menu=document.querySelector('[data-browser-occluder]')!
 expect([...menu.querySelectorAll('button')].map(button=>button.textContent)).toStrictEqual(['Connect a provider…'])
 mouseClick(findButton('Connect a provider…'))
 expect(open).toHaveBeenCalledWith({screen:'global',section:'connections',anchor:'ai-models'})
 open.mockRestore()
})
// Always-On Server Fixes REQ-006 AC5 replaced phase17 T-I-153's "Pick a model": the chat keeps a
// model no longer listed, and its trigger keeps that model's name until another is picked.
test('phase17 T-I-153 an unavailable selected model with other providers keeps its name in the trigger; with none chosen it reads Pick a model',()=>{
 const models=[{provider:'available',model:'new',label:'New model · API key'}]
 act(()=>root.render(<ChatComposer draft="" onChange={()=>{}} onSubmit={()=>{}} onStop={()=>{}} running={false} disabled={false} models={models} selectedModel={{provider:'old',model:'old-model'}} onPickModel={()=>{}}/>))
 expect(findButton('old-model')).toBeTruthy();expect(findButton('Pick a model')).toBeUndefined()
 act(()=>root.render(<ChatComposer draft="" onChange={()=>{}} onSubmit={()=>{}} onStop={()=>{}} running={false} disabled={false} models={models} selectedModel={null} onPickModel={()=>{}}/>))
 expect(findButton('Pick a model')).toBeTruthy()
})
test('phase17 T-I-153 a connected picker retains the single Manage providers footer under approved Q-29',()=>{
 const manage=vi.fn()
 act(()=>root.render(<ModelPickerDropdown models={[{provider:'groq',model:'model'}]} selected={null} onPick={()=>{}} onClose={()=>{}} onManage={manage}/>))
 expect(findButton('Connect a provider…')).toBeUndefined();mouseClick(findButton('Manage providers…'));expect(manage).toHaveBeenCalledOnce()
})

test('phase17 model-menu Escape is consumed before the containing dialog can close',()=>{
 const outer=vi.fn()
 document.addEventListener('keydown',outer)
 function Layered(){const [open,setOpen]=React.useState(true);return <section>{open&&<ModelPickerDropdown models={[]} selected={null} onPick={()=>{}} onClose={()=>setOpen(false)}/>}</section>}
 try{
  act(()=>root.render(<Layered/>))
  act(()=>document.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  expect(document.querySelector('input')).toBeNull();expect(outer).not.toHaveBeenCalled()
  act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  expect(outer).toHaveBeenCalledOnce()
 }finally{document.removeEventListener('keydown',outer)}
})

test('phase17 C-45 mutes every payment suffix, not only API key', () => {
  for (const [label, suffix] of [
    ['Claude model · Claude subscription', ' · Claude subscription'],
    ['GPT model · ChatGPT subscription', ' · ChatGPT subscription'],
    ['Copilot model · GitHub Copilot', ' · GitHub Copilot'],
    ['Local model · Local endpoint', ' · Local endpoint'],
    ['Llama model · API key', ' · API key'],
  ]) {
    act(() => root.render(<ModelLabel model={{ provider: 'other', model: 'm', label }} fallback="m" />))
    const muted = host.querySelector('.text-muted')
    expect(muted?.textContent, label).toBe(suffix)
    expect(host.textContent).toBe(label)
  }
  act(() => root.render(<ModelLabel fallback="Connect a model" />))
  expect(host.querySelector('.text-muted')).toBeNull()
})
