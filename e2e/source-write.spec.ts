// Writing a connected workbook from the CRM — Phase 22, Extension Sources (REQ-011, REQ-012, REQ-028).
// Test Plan: extension-sources §§4.2.2, 4.2.3 and 4.4.5 (T-E-006/007/008/011).
// A real installed CRM reads, modifies and rechecks a workbook. Only native picker answers are supplied.
// What a write keeps (T-E-009/015/016) is in source-write-safety.spec.ts, in the engine lane.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from '@playwright/test'
import { test } from './fixtures/extensionSources'
import { englishT } from '../src/shared/i18n'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { cateJson, cateRun, pressInPanel, send } from './fixtures/extensions'
import { connectWriteCrm, installWriteCrm, namesIn, writeContacts } from './fixtures/sourceWrites'

test('T-E-007 shows the source and missing column above a usable CRM, and marks just the bad date row', async ({sourceApp:f}) => {
  const file=path.join(f.workspace,'contacts.xlsx')
  await writeContacts(file,[['Ada','n/a'],['Grace']])
  await installWriteCrm(f)
  const {panel,frame,text}=await connectWriteCrm(f,file)
  await expect.poll(()=>text('#people')).toMatch(/Ada.*due.*date/i)
  await expect.poll(()=>text('#people')).toContain('Grace')
  await writeContacts(file,[['Ada','n/a'],['Grace']],['Name','Former due date'])
  const band=frame.locator('[data-extension-band=contract]')
  await expect(band).toContainText('Contacts sheet no longer matches its contract.')
  await expect(band).toContainText(/missing.*Due/i)
  await expect(frame.locator('webview')).toHaveCount(1)
  await expect.poll(()=>text('#people')).toContain('Grace')
  await writeContacts(file,[['Ada','n/a'],['Grace']])
  await expect(band).toHaveCount(0)
  await pressInPanel(f,panel,'#add')
  await expect.poll(()=>namesIn(file)).toContain('Panel contact')
})

test('T-E-011 shows the Excel lock until released, keeps reads available and refuses Add contact with the same reason', async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx'),lock=path.join(f.workspace,'~$contacts.xlsx')
  await writeContacts(file,[['Original']])
  await installWriteCrm(f)
  const {panel,frame,text}=await connectWriteCrm(f,file)
  const message=englishT('sources:files.openElsewhere',{file:'contacts.xlsx'})
  writeFileSync(lock,'Excel')
  await expect(frame.locator('[data-extension-band=open-elsewhere]')).toHaveText(message)
  await pressInPanel(f,panel,'#reload')
  await expect.poll(()=>text('#people')).toContain('Original')
  await pressInPanel(f,panel,'#add')
  await expect.poll(()=>text('#last')).toBe(message)
  expect(await namesIn(file)).toEqual(['Original'])
  rmSync(lock)
  await expect(frame.locator('[data-extension-band=open-elsewhere]')).toHaveCount(0)
  await pressInPanel(f,panel,'#add')
  await expect.poll(()=>namesIn(file)).toContain('Panel contact')
})



test('T-E-008 the clicked validation row sends its current problem and contract to the agent',async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx')
  await writeContacts(file,[['Ada','n/a'],['Grace']])
  await installWriteCrm(f)
  const {panel,text}=await connectWriteCrm(f,file)
  await expect.poll(()=>text('#people')).toContain('Ask the agent to fix')
  await installFauxResponder(f,'(context)=>fauxAssistantMessage("Received fix request "+JSON.stringify(context.messages.filter(m=>m.role==="user").map(m=>m.content)))')
  await pressInPanel(f,panel,'[data-fix-row="Ada"]')
  const answer=f.page.locator('[data-message-role="assistant"]').filter({hasText:'Received fix request'}).last()
  await expect(answer).toContainText('Ada')
  await expect(answer).toContainText(/due.{0,80}date/i)
  await expect(answer).toContainText('identifier')
  await expect(answer).toContainText('Contacts')
  expect(await namesIn(file)).toEqual(['Ada','Grace'])
})


test('T-E-006 a missing contact field prompts once and a new chat reuses the saved decision',async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx')
  await writeContacts(file,[['Ada']])
  const before=readFileSync(file)
  const folder=await installWriteCrm(f)
  await connectWriteCrm(f,file)
  const decision='sales-extension/sources/contacts.side-fields.json'
  const definition={identifier:'name',fields:{note:{type:'text',meaning:'Private contact note'}}}
  const question='Add a column, or keep it in the extension’s own file?'
  // The model consults the package each time. A new conversation has no memory of the answer.
  await installFauxResponder(f,`context=>{
    const last=context.messages.at(-1)
    if(last.role==='toolResult'){
      if(last.toolName==='write')return fauxAssistantMessage('Recorded your answer.')
      return fauxAssistantMessage(JSON.stringify(last.content).includes('Private contact note')?'Reuse the item-owned note field.':${JSON.stringify(question)})
    }
    const reply=JSON.stringify(last.content)
    if(reply.includes('Keep it in its own file'))return fauxAssistantMessage([fauxToolCall('write',{path:${JSON.stringify(decision)},content:${JSON.stringify(JSON.stringify(definition))}},{id:'save-field-choice'})])
    return fauxAssistantMessage([fauxToolCall('read',{path:${JSON.stringify(decision)}},{id:'look-for-field-choice'})])
  }`)
  const ask=()=>startPiPanel(f,{x:260,y:160},'Save a private note about Ada.')
  const first=await ask()
  await expect(first.surface.locator('[data-message-role="assistant"]').last()).toContainText(question)
  expect(readFileSync(file)).toEqual(before)
  await send(first.surface,'Keep it in its own file.')
  await expect(first.surface.locator('[data-message-role="assistant"]').last()).toContainText('Recorded your answer.')
  expect(JSON.parse(readFileSync(path.join(folder,'sources','contacts.side-fields.json'),'utf8'))).toEqual(definition)
  await installWriteCrm(f,false,true)
  const second=await ask()
  await expect(second.surface.locator('[data-message-role="assistant"]').last()).toContainText('Reuse the item-owned note field.')
  await expect(second.surface.getByText(question)).toHaveCount(0)
  const saved=await cateRun(f,f.terminal,'source-crm','save-note','--item','Suppliers','--id','Ada','--note','Review on Tuesday','--json')
  expect(saved.code,saved.output).toBe(0)
  const shown=await cateJson<{result:Array<{fields:{note:string}}> }>(f,f.terminal,'source-crm','list','--item','Suppliers','--json')
  expect(shown.result[0].fields.note).toBe('Review on Tuesday')
  expect(readFileSync(file)).toEqual(before)
})
