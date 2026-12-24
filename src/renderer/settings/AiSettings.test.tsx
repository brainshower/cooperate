// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { t } from '../../shared/i18n'
import { AiSettings } from './AiSettings'
import { SettingsSearchContext } from './SettingsSearchContext'
import { SettingsWorkspaceContext } from './SettingsWorkspaceContext'
import { globalAi } from './registry/global-ai'
import { SEARCH_PROVIDER_IDS } from '../../shared/search/providers'
import { emptySkillsConfig } from '../../shared/skillsResolve'
import type { AuthProviderStatus, CodingModelDescriptor } from '../../shared/types'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root,models:CodingModelDescriptor[],statuses:AuthProviderStatus[],keys:Record<string,boolean>
const initial=useSettingsStore.getState()
const changed=new Set<()=>void>()
const subscribe=(callback:()=>void)=>{changed.add(callback);return()=>{changed.delete(callback)}}
const model=(provider:string,method:CodingModelDescriptor['method']='api_key',endpointName?:string):CodingModelDescriptor=>({provider,method,endpointName,id:`${provider}-model`,label:`${provider} model`,contextWindow:1000,reasoning:false})
beforeEach(()=>{
 models=[];statuses=[];keys={};changed.clear()
 useSettingsStore.setState({agentDefaultModel:null,agentCollapseFinishedWork:false,searchProvider:SEARCH_PROVIDER_IDS[0]})
 const api={agentListModels:vi.fn(async()=>models),authStatus:vi.fn(async()=>statuses),onAuthChanged:subscribe,searchKeyStatus:vi.fn(async(providerId:string)=>({providerId,stored:!!keys[providerId]})),settingsSet:vi.fn(async()=>{}),skillsScopeCheck:vi.fn(async()=>({ok:true,value:{config:emptySkillsConfig(),home:'/home/test',agents:[],result:{ok:true,skills:[],missingFolders:[]}}})),skillsListSources:vi.fn(async()=>[])}
 Object.assign(window,{electronAPI:new Proxy(api,{get:(target,key)=>key in target?target[key as keyof typeof api]:String(key).startsWith('on')?()=>()=>{}:vi.fn(async()=>[])})})
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
})
afterEach(()=>{act(()=>root.unmount());host.remove();useSettingsStore.setState(initial);vi.restoreAllMocks()})
const render=(workspace?:{id:string;name:string})=>act(async()=>root.render(<SettingsSearchContext.Provider value={{query:'',entries:globalAi}}><SettingsWorkspaceContext.Provider value={workspace}><AiSettings/></SettingsWorkspaceContext.Provider></SettingsSearchContext.Provider>))
const button=(scope:ParentNode,label:string)=>[...scope.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent?.trim()===label)!
const trigger=()=>host.querySelector<HTMLButtonElement>('[data-anchor="default-model"] button')!
test('phase17 T-I-031 First available is the selected top entry for a null default and explains its behavior',async()=>{
 models=[model('groq')];statuses=[{id:'groq',connected:true,method:'api_key'}]
 await render();expect(trigger().textContent).toBe('First available')
 act(()=>trigger().click())
 expect(document.querySelector('[data-model-picker-portal]')?.parentElement).toBe(document.body)
 const first=button(document,'First availableUses the first model from your connections.')
 expect(first).toBeTruthy();expect(first.querySelector('svg')).toBeTruthy()
 expect([...first.parentElement!.querySelectorAll('button')][0]).toBe(first)
 act(()=>first.click())
 expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('agentDefaultModel',null)
})
test.each([false,true])('phase17 T-I-032 no models with connected=%s: Connect a model without a connection, disabled First available with one, and the recovery notice',async connected=>{
 if(connected)statuses=[{id:'groq',connected:true,method:'api_key'}]
 useSettingsStore.setState({agentDefaultModel:{provider:'groq',model:'stale-model'}})
 const open=vi.spyOn(useUIStore.getState(),'openSettings')
 await render()
 if(connected){
  expect(trigger().disabled).toBe(true);expect(trigger().textContent).toBe('First available')
  expect([...host.querySelectorAll(':disabled')]).toStrictEqual([trigger()])
 }else{
  expect(trigger().disabled).toBe(false);expect(trigger().textContent).toBe('Connect a model')
  expect([...host.querySelectorAll(':disabled')]).toStrictEqual([])
  act(()=>trigger().click())
  const menu=document.querySelector('[data-model-picker-portal]')!
  expect([...menu.querySelectorAll('button')].map(b=>b.textContent)).toStrictEqual(['Connect a provider…'])
  act(()=>trigger().click())
 }
 expect(host.textContent).toContain(connected?'No models available.':'The AI chat needs a subscription or an API key.')
 if(!connected){act(()=>button(host,'Set up in Connections').click());expect(open).toHaveBeenCalledWith({screen:'global',section:'connections',anchor:'ai-models'})}
 else expect(button(host,'Set up in Connections')).toBeUndefined()
 const collapse=host.querySelector<HTMLButtonElement>('[role="switch"]')!
 act(()=>collapse.click());expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('agentCollapseFinishedWork',true)
})
test.each(['none','first','second','both'])('phase17 T-I-149 17b omits the web-search no-key notice with %s stored search keys',async state=>{
 keys=Object.fromEntries(SEARCH_PROVIDER_IDS.map((id,index)=>[id,state==='both'||state==='first'&&index===0||state==='second'&&index===1]))
 await render()
 const search=host.querySelector('[data-anchor="web-search"]')!
 expect(search.querySelector('.settings-notice')).toBeNull()
 expect(search.textContent).not.toMatch(/no key|add.*key|Manage web search keys/i)
 expect(search.querySelectorAll('[role="radio"]')).toHaveLength(2)
})
test('phase17 T-I-034 Global skills has its built-in folder and contextual workspace link without tabs or a workspace picker',async()=>{
 const open=vi.spyOn(useUIStore.getState(),'openSettings')
 await render({id:'project',name:'Project'})
 const skills=host.querySelector('[data-anchor="global-skills"]')!
 expect(skills.textContent).toContain('~/.agents/skills/')
 expect(skills.querySelector('[role="tablist"],select[aria-label*="workspace" i]')).toBeNull()
 const link=[...skills.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent?.includes('Workspace Configuration (Project)'))!
 expect(link).toBeTruthy();act(()=>link.click())
 expect(open).toHaveBeenCalledWith({screen:'workspace',workspaceId:'project',section:'skills',anchor:undefined})
 await render()
 expect(host.querySelector('[data-anchor="global-skills"]')?.textContent).not.toContain('Workspace Configuration (')
})
test('phase17 T-I-155 default model choices and the selected label say how each model is paid for',async()=>{
 models=[model('anthropic','oauth'),model('openai-codex','oauth'),model('github-copilot','oauth'),model('groq'),model('endpoint','custom','Local server')]
 statuses=[{id:'anthropic',connected:true,method:'oauth'}]
 await render()
 for(const [provider,payment] of [['anthropic','Claude subscription'],['openai-codex','ChatGPT subscription'],['github-copilot','GitHub Copilot'],['groq','API key'],['endpoint','Local server']]){
  act(()=>trigger().click())
  const search=document.querySelector<HTMLInputElement>('[data-model-picker-portal] input')!
  act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'model');search.dispatchEvent(new Event('input',{bubbles:true}))})
  const label=`${provider} model · ${payment}`
  expect(button(document,label),label).toBeTruthy()
  act(()=>button(document,label).click())
  expect(trigger().textContent).toBe(label)
  expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith('agentDefaultModel',{provider,model:`${provider}-model`})
 }
})

test('phase17 holds the no-connection notice and keeps the saved label until the first status reply',async()=>{
 let answer:(value:CodingModelDescriptor[])=>void=()=>{}
 vi.spyOn(window.electronAPI, 'agentListModels').mockReturnValue(new Promise<CodingModelDescriptor[]>(resolve=>{answer=resolve}))
 await render()
 expect(host.querySelector('.settings-notice')).toBeNull()
 expect(trigger().disabled).toBe(false);expect(trigger().textContent).toBe('First available')
 await act(async()=>answer([]))
 expect(host.textContent).toContain('The AI chat needs a subscription or an API key.')
 expect(trigger().textContent).toBe('Connect a model')
})

test('phase17 labels the search provider control explicitly',async()=>{
 await render()
 expect(host.querySelector('[data-anchor="web-search"]')?.textContent).toContain('Web search provider')
})

const timelineTrigger = () => host.querySelector<HTMLButtonElement>('[data-anchor="timeline-model"] button')!

test('T-U-26.1.07 Chat rows appear in order with visible descriptions and working segments', async () => {
  await render()
  const rows = [...host.querySelectorAll('[data-srow]')]
  const first = rows.findIndex(row => row.textContent?.includes('Collapse finished work'))
  for (const [i, key] of (['collapseWork', 'details', 'width'] as const).entries()) {
    expect(rows[first + i].textContent).toContain(t(`settings:ai.${key}.label`))
    expect(rows[first + i].textContent).toContain(t(`settings:ai.${key}.description`))
  }
  expect(rows[first].textContent).toContain('When details are shown')
  expect(button(host, 'Hidden').getAttribute('aria-checked')).toBe('true')
  expect(button(host, 'Medium').getAttribute('aria-checked')).toBe('true')
  act(() => button(host, 'Shown').click())
  expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('agentDetailsDefault', 'shown')
  act(() => button(host, 'Wide').click())
  expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('agentTextWidth', 'wide')
})

test('T-U-26.1.70 Timeline follows the default model until a different one is picked', async () => {
  models = [model('groq'), model('local')]
  useSettingsStore.setState({ agentDefaultModel: { provider: 'local', model: 'local-model' } })
  await render()
  expect([...host.querySelectorAll('h4')].map(h => h.textContent).slice(0, 2)).toStrictEqual(['Chat', 'Timeline'])
  expect(host.textContent).toContain(t('settings:ai.timeline.description'))
  expect(host.textContent).toContain(t('settings:ai.timelineModel.description'))
  expect(timelineTrigger().textContent).toBe('Default model (local model)')
  act(() => timelineTrigger().click())
  const picker = document.querySelector('[data-model-picker-portal]')!
  expect(picker.querySelector('button')?.textContent).toBe('Default model (local model)Follows the default model above.')
  act(() => button(picker, 'groq1').click())
  act(() => button(picker, 'groq model · API key').click())
  expect(timelineTrigger().textContent).toContain('groq model')
  expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('agentTimelineModel', { provider: 'groq', model: 'groq-model' })
})

test('T-U-26.1.71 Timeline off dims the model row and prevents opening the picker', async () => {
  models = [model('groq')]
  useSettingsStore.setState({ agentTimeline: false })
  await render()
  expect(timelineTrigger()?.disabled).toBe(true)
  expect(timelineTrigger().classList.contains('disabled:opacity-40')).toBe(true)
  act(() => timelineTrigger().click())
  expect(document.querySelector('[data-model-picker-portal]')).toBeNull()
})

test('T-U-26.1.73 A removed timeline model stays selected and reads as unavailable', async () => {
  models = [model('groq')]
  const saved = { provider: 'local', model: 'removed' }
  useSettingsStore.setState({ agentTimelineModel: saved })
  await render()
  expect(timelineTrigger()?.textContent).toMatch(/removed.*unavailable/i)
  expect(useSettingsStore.getState().agentTimelineModel).toStrictEqual(saved)
  expect(window.electronAPI.settingsSet).not.toHaveBeenCalled()
})
