// Fixed agent tools across package installation, editing and removal — Phase 18, stage 3-app-building (REQ-056)
// Test Plan: extensions §4.9.6
// The chat's tool set is fixed: an extension is reached through extension_list / extension_describe
// and data_new / data_list, never as a tool of its own. T-E-050/051 were added after the phase
// from the E2E review (E2E-179); all three trace to REQ-056 (§4.9.6), not REQ-042 (data-new link cards).

import { test, expect } from '@playwright/test'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { NOTES_MANIFEST } from '../src/shared/__fixtures__/declarations'
import { cateJson, extensionList, extensionPanels, installFixture, launchExtensionFixture, newPanel, send, toolResult, type ExtensionFixture } from './fixtures/extensions'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

let f: ExtensionFixture

// This agent has no package id in its script. It chooses by the current description,
// reads the installed schema, then uses its returned extension id to make or list an item.
const TRACKING_AGENT = `(context) => {
  const messages=context.messages
  const textOf=m=>typeof m.content==='string'?m.content:(m.content??[]).map(p=>p.text??'').join('')
  const last=messages.findLastIndex(m=>m.role==='user' && /^(What|Keep track|List the items)/.test(textOf(m)))
  const request=textOf(messages[last])
  const results=messages.slice(last+1).filter(m=>m.role==='toolResult')
  const call=(name,args)=>fauxAssistantMessage([fauxToolCall(name,args,{id:'tool-'+last+'-'+results.length})])
  if (!results.length) return call('extension_list',{})
  const rows=JSON.parse(textOf(results[0])).extensions
  const extension=rows.find(row=>/notes (that|for)/i.test(row.whenToUse))
  const names=getCurrentTools(messages).map(t=>t.name).sort()
  if (!extension) return fauxAssistantMessage('NO MATCH '+JSON.stringify(names)+' END TOOLS')
  if (results.length===1) return call('extension_describe',{extension:extension.id})
  const help=JSON.parse(textOf(results[1]))
  if (request.startsWith('What')) return fauxAssistantMessage('MATCH '+help.name+' :: '+help.whenToUse+' TOOLS '+JSON.stringify(names)+' END TOOLS')
  if (results.length===2) return request.startsWith('List')
    ? call('data_list',{extension:help.id})
    : call('data_new',{extension:help.id,name:'Things to keep track of'})
  return fauxAssistantMessage('done')
}`

type Chat = Awaited<ReturnType<typeof startPiPanel>>
const answers = (chat: Chat, pattern: RegExp) => chat.surface.locator('[data-message-role="assistant"] p').filter({ hasText: pattern })
const installed = 'MATCH Notes Fixture :: '+NOTES_MANIFEST.whenToUse+' TOOLS '
async function toolNames(chat: Chat, response: RegExp) {
  const answer=answers(chat,response).last()
  await expect(answer).toContainText('END TOOLS',{timeout:30_000})
  const text=await answer.innerText()
  return JSON.parse(text.slice(text.indexOf('['),text.lastIndexOf(']')+1)) as string[]
}

async function chatWithNotes() {
  await installFixture(f,'notes-fixture')
  const chat=await startPiPanel(f,{x:60,y:520},'What do you have for keeping track of things?')
  await expect(answers(chat,/^MATCH /)).toContainText(installed,{timeout:30_000})
  return chat
}

test.beforeEach(async () => {
  f=await launchExtensionFixture()
  await installFauxResponder(f,TRACKING_AGENT)
})

test.afterEach(async()=>{await f?.close()})

test('T-E-028 a running chat discovers the notes extension, creates an item and lists it using the fixed tools',async()=>{
  const chat=await startPiPanel(f,{x:60,y:520},'What do you have for keeping track of things?')
  const names=await toolNames(chat,/^NO MATCH/)
  expect(names).toEqual(expect.arrayContaining(['extension_list','extension_describe','data_new','data_list']))
  expect(names).not.toContain('notes_fixture')
  await installFixture(f,'notes-fixture')
  await send(chat.surface,'What can hold our open questions?')
  expect(await toolNames(chat,/^MATCH/)).toEqual(names)
  const before=await extensionPanels(f.page)
  await send(chat.surface,'Keep track of the open questions.')
  await expect(answers(chat,/^done$/)).toHaveCount(1,{timeout:30_000})
  const made=await toolResult(f.page,chat.chatId,'data_new')
  expect(made?.item).toMatchObject({name:'Things to keep track of',extension:{id:'notes-fixture'},kind:'board',inControl:true})
  await newPanel(f.page,before)
  expect(readdirSync(path.join(f.workspace,'.cooperate','extensions','notes-fixture'))).toContain(made!.item.id)
  await send(chat.surface,'List the items that hold our open questions.')
  await expect(answers(chat,/^done$/)).toHaveCount(2,{timeout:30_000})
  expect((await toolResult(f.page,chat.chatId,'data_list'))?.items).toContainEqual(expect.objectContaining({id:made!.item.id,name:'Things to keep track of',kind:'board',records:0,inControl:true}))
})

test('T-E-050 discovery and CLI use the updated wording while the chat keeps its fixed tools',async()=>{
  const chat=await chatWithNotes()
  const initial=await toolNames(chat,/^MATCH/)
  expect(await f.page.evaluate(()=>window.electronAPI.extensionEdit('notes-fixture',{name:'Loose notes',whenToUse:'Notes for ideas only. Never for tasks.'}))).toMatchObject({ok:true})
  await send(chat.surface,'What do you have for keeping track of things now?')
  expect(await toolNames(chat,/^MATCH Loose notes :: Notes for ideas only\. Never for tasks\./)).toEqual(initial)
  await expect(answers(chat,/^MATCH /).first()).toContainText(installed)
  const listed=await cateJson<{extensions:Array<{id:string;whenToUse:string}>}>(f,f.terminal,'extension','list')
  expect(listed.extensions.find(row=>row.id==='notes-fixture')).toMatchObject({name:'Loose notes',whenToUse:'Notes for ideas only. Never for tasks.'})
})

test('T-E-051 removing an extension removes it from discovery and leaves the chat tools intact',async()=>{
  const chat=await chatWithNotes()
  const initial=await toolNames(chat,/^MATCH/)
  expect(await f.page.evaluate(()=>window.electronAPI.extensionRemove('notes-fixture'))).toEqual({ok:true})
  await send(chat.surface,'What do you have for keeping track of things now?')
  expect(await toolNames(chat,/^NO MATCH/)).toEqual(initial)
  expect((await extensionList(f)).map(row=>row.id)).not.toContain('notes-fixture')
})
