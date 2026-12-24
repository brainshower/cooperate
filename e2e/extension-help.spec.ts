// Phase 22, REQ-041/042. A real terminal and chat use the installed extension index.
// Test Plan: extension-sources §4.10 (T-E-018, T-E-019).
import { expect } from '@playwright/test'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { test } from './fixtures/extensionSources'
import { cateRun, send } from './fixtures/extensions'
import { connectWriteCrm, installWriteCrm, writeContacts } from './fixtures/sourceWrites'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

const probe = `(context) => {
  const messages = JSON.stringify(context.messages)
  const tools=(context.tools ?? []).map(t=>t.name).sort()
  const results=context.messages.filter(m=>m.role==='toolResult')
  const described=results.some(m=>m.toolName==='extension_describe' && JSON.stringify(m).includes('Shows contacts and their problems.'))
  const called=results.some(m=>m.toolName==='extension_call' && JSON.stringify(m).includes('Newly discovered contact'))
  if (messages.includes('CHECK CHANGES') && !results.some(m=>m.toolName==='extension_describe')) {
    return fauxAssistantMessage([fauxToolCall('extension_describe',{extension:'source-crm',action:'list'},{id:'describe-new'})])
  }
  if (messages.includes('CHECK CHANGES') && !results.some(m=>m.toolName==='extension_call')) {
    return fauxAssistantMessage([fauxToolCall('extension_call',{extension:'source-crm',action:'list',item:'Suppliers',input:{}},{id:'call-new'})])
  }
  return fauxAssistantMessage('OBSERVED '+JSON.stringify({tools, first:messages.includes('source-crm') && messages.includes('Extensions:'),note:messages.includes('was installed.'),described,called,history:messages.includes('CRM was removed. CRM was installed.'),prompt:context.systemPrompt})+' END OBSERVATION')
}`
function observation(surface:import('@playwright/test').Locator,turn:number) {
  return surface.locator('[data-message-role="assistant"]').filter({hasText:'OBSERVED'}).nth(turn)
}
async function observed(surface:import('@playwright/test').Locator,userData:string,turn=0) {
  const bubble=observation(surface,turn)
  await expect(bubble).toContainText('END OBSERVATION',{timeout:30_000})
  const value=await bubble.innerText()
  const seen = JSON.parse(value.slice(value.indexOf('OBSERVED ')+9,value.lastIndexOf('}')+1))
  const capture = JSON.parse(await readFile(path.join(userData,'.header-provider','faux-model-context.json'),'utf8')) as {tools:Array<{name:string}>;systemPrompt:string}
  return {...seen,tools:capture.tools.map(t=>t.name).sort(),prompt:capture.systemPrompt} as {tools:string[];first:boolean;note:boolean;described:boolean;called:boolean;history:boolean;prompt:string}
}

test('T-E-018 terminal help and first chat context expose the installed CRM schema',async ({sourceApp:f})=>{
  await installWriteCrm(f)
  const index=await cateRun(f,f.terminal,'--help')
  expect(index.code,index.output).toBe(0)
  expect(index.output).toMatch(/Extensions:[\s\S]*source-crm/)
  const summary=await cateRun(f,f.terminal,'source-crm','--help')
  expect(summary.output).toContain('add-contact --name <text>')
  expect(summary.output).toContain('More: cooperate source-crm <action> --help')
  const action=await cateRun(f,f.terminal,'source-crm','add-contact','--help','--json')
  expect(JSON.parse(action.output)).toMatchObject({inputs:[{name:'name',required:true,type:'text'}],returns:{type:'record'},examples:[expect.objectContaining({command:expect.stringContaining('cooperate source-crm add-contact')})]})
  await installFauxResponder(f,probe)
  const chat=await startPiPanel(f,{x:180,y:150},'CHECK INDEX')
  const result=await observed(chat.surface,f.userData)
  expect(result.first).toBe(true)
  expect(result.prompt).not.toContain('source-crm')
})

test('T-E-019 installing during a chat sends a note and the fixed tool can look up the new action',async ({sourceApp:f})=>{
  await installFauxResponder(f,probe)
  const chat=await startPiPanel(f,{x:180,y:150},'CHECK INDEX')
  const before=await observed(chat.surface,f.userData)
  expect(before.tools).toContain('extension_describe')
  await installWriteCrm(f)
  const file=path.join(f.workspace,'new-contacts.xlsx')
  await writeContacts(file,[['Newly discovered contact']])
  await connectWriteCrm(f,file)
  await send(chat.surface,'CHECK CHANGES')
  const after=await observed(chat.surface,f.userData,1)
  expect(after.called).toBe(true)
  expect(after.described).toBe(true)
  expect(after.tools).toEqual(before.tools)
  expect(after.prompt).toEqual(before.prompt)
  expect(after.note).toBe(true)
  expect(await f.page.evaluate(()=>window.electronAPI.extensionRemove('source-crm'))).toMatchObject({ok:true})
  await installWriteCrm(f)
  await send(chat.surface,'CHECK HISTORY')
  expect((await observed(chat.surface,f.userData,2)).history).toBe(true)
})
